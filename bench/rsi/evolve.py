#!/usr/bin/env python3
"""One incumbent, one component and at most one challenger per round."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

sys.dont_write_bytecode = True
from components import GUARD, EDITOR, PROMPT, LAYERS, artifact, digest, git, materialize, patch, require
import gate
import local


def write(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as f:
        json.dump(data, f, sort_keys=True, allow_nan=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def controller_id():
    here = Path(__file__).parent
    return digest({p.name: p.read_text() for p in [*here.glob("*.py"), *here.glob("*.mjs"),
                                                  here.parent / "compare.mjs"]})


def init(root, config):
    plan = {"schema": 1, "revision": git("rev-parse", "HEAD"), "controller": controller_id(),
            "component": GUARD, "attempts": 1, "maxRounds": 4,
            "tasks": {split: [row[0] for row in cases] for split, cases in local.CASES.items()}}
    if config:
        import live
        plan.update(live.prepare(config))
        if plan['component'] == PROMPT:
            for layer in LAYERS:
                artifact(plan, layer)  # Fail on source drift before spending the A/A budget.
    base = artifact(plan, None if config else [])
    materialize(plan, base)
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    write(root / "plan.json", plan)
    write(root / "state.json", {"plan": digest(plan), "lineage": [base], "events": []})
    return {"initial": base, "plan": plan}


class Experiment:
    def __init__(self, root):
        self.root = root
        self.plan = json.loads((root / "plan.json").read_text())
        self.state = json.loads((root / "state.json").read_text())
        require(self.state["plan"] == digest(self.plan), "experiment plan changed")
        self.stack = self.state["lineage"]
        self.events = self.state["events"]
        self.live = self.plan["component"] in (EDITOR, PROMPT)
        for build in self.stack:
            materialize(self.plan, build)

    def status(self):
        return {"current": self.stack[-1], "depth": len(self.stack) - 1,
                "events": [e["decision"] for e in self.events], "pending": self.state.get("pending")}

    def save(self):
        write(self.root / "state.json", self.state)

    def finish(self, event):
        self.events.append(event)
        self.state.pop("pending", None)
        self.save()
        return {k: v for k, v in event.items() if k != "observations"} | {"current": self.stack[-1]["id"]}

    def execute(self, command, authorized, layer=None):
        pending = self.state.get("pending")
        if command == "abandon":
            require(pending, "no interrupted operation")
            return self.finish({**pending, "decision": "hold", "reason": "interrupted"})
        require(not pending, "interrupted operation: inspect its directory and abandon explicitly")
        if command == "rollback":
            require(len(self.stack) > 1, "already at the initial version")
            return self.finish({"kind": command, "decision": "rollback", "parent": self.stack.pop()["id"],
                                "target": self.stack[-1]["id"]})
        require(self.plan["controller"] == controller_id(), "controller changed, start a new experiment")
        require(not any(e["kind"] == "report" for e in self.events), "report split sealed")
        require(self.live == authorized, "live experiments require --live, offline runs forbid it")
        parent = self.stack[-1]
        rounds = [e for e in self.events if e["kind"] == "round"]
        calibration = next((e for e in self.events if e["decision"] == "calibrated"), None)
        diagnostic = self.plan['component'] == PROMPT
        require(layer is None or (diagnostic and command == 'ablate'), 'unexpected prompt layer')
        if diagnostic:
            gate.check_diagnostic(command, layer, self.events)
        elif command == "ablate":
            require(self.live and not rounds and not any(e["kind"] == "ablate" for e in self.events),
                    "ablation is a one-time Harbor calibration before search")
        elif command == "aa":
            require(not calibration and not rounds, "already calibrated")
        else:
            require(calibration, "run aa first")
        if command == "round":
            require(len(rounds) < self.plan["maxRounds"], "round budget exhausted")
        if self.live:
            import live
            live.check(self.plan, running=True)
        run_id = str(uuid.uuid4())
        self.directory = self.root / run_id
        self.directory.mkdir()
        event = {"id": run_id, "kind": command, "parent": parent["id"]}
        if layer:
            event['layer'] = layer
        # Persist before any task or model call. A crash cannot promote or silently
        # retry a paid trial. Report access and started rounds consume their budget.
        self.state["pending"] = event
        self.save()
        try:
            if command == 'ablate' and diagnostic:
                candidate = artifact(self.plan, layer)
                event['candidate'] = candidate
                (self.directory / 'candidate.patch').write_text(patch(self.plan, candidate))
                event['comparison'] = self.paired(event, 'dev', parent, candidate)
                event['decision'] = 'diagnostic'
            elif command == "ablate":
                old = artifact(self.plan, "ablate-srf040")
                event["ablated"] = old
                event["comparison"] = self.paired(event, "dev", old, parent)
                event["decision"] = "diagnostic"
            elif command == "aa":
                event["validation"] = self.paired(event, "dev", parent, parent)
                event["decision"] = "calibrated"
                if diagnostic:
                    rate = gate.baseline_rate(event['validation'])
                    event['baselineRate'] = rate
                    if not 0.40 <= rate <= 0.85:
                        event.update(decision='hold', reason='baseline outside 40–85%; revise development set')
            elif command == "report":
                event["baseline"] = self.stack[0]["id"]
                event["comparison"] = self.paired(event, "report", self.stack[0], parent)
                event["decision"] = "sealed"
            else:
                self.challenge(event, parent, rounds, calibration["validation"])
        except Exception:
            self.finish({**event, "decision": "hold", "reason": "incomplete evidence"})
            raise
        if event["decision"] == "promote":
            self.stack.append(event["candidate"])
        return self.finish(event)

    def challenge(self, event, parent, rounds, noise):
        tried = [r["candidate"] for r in rounds if "candidate" in r]
        dev = self.evaluate(parent, "dev", "discovery")
        event["discovery"] = dev
        if self.live:
            import live
            candidate, proposal = live.propose(self.plan, parent, dev, tried)
        else:
            candidate, proposal = local.propose(self.plan, parent, dev, {c["id"] for c in tried})
        event["proposal"] = proposal
        if candidate is None:
            event["decision"] = "exhausted"
            return
        materialize(self.plan, candidate)
        event["candidate"] = candidate
        self.save()
        (self.directory / "candidate.patch").write_text(patch(self.plan, candidate))
        event["validation"] = self.paired(event, f"valid-{len(rounds)}" if self.live else "valid", parent, candidate)
        event["guard"] = self.paired(event, "guard", parent, candidate)
        event["decision"], event["reason"] = gate.decide(
            parent == candidate, event["validation"], event["guard"], noise,
            self.plan["maxRounds"], self.live)

    def evaluate(self, build, split, label):
        if self.live:
            import live
            return live.evaluate(self.plan, build, split, self.directory, label)
        return local.evaluate(self.plan, build, split)

    def paired(self, event, split, parent, candidate):
        attempts = []
        event.setdefault("observations", {})[split] = attempts
        for n in range(self.plan["attempts"]):
            label = f"{split}-{n}"
            arms = [("parent", parent), ("candidate", candidate)]
            if n % 2:
                arms.reverse()
            pair = {side: self.evaluate(build, split, f"{label}-{side}") for side, build in arms}
            if self.live:
                import live
                live.crosscheck(self.directory, label, pair)
            attempts.append(pair)
        return gate.compare(attempts, self.plan["tasks"][split], self.plan["attempts"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["init", "status", "aa", "ablate", "round", "report", "rollback",
                                            "abandon", "export", "preflight"])
    parser.add_argument("directory", type=Path)
    parser.add_argument("--config", type=Path, help="init only, pinned Harbor experiment JSON")
    parser.add_argument("--live", action="store_true", help="enable paid Harbor jobs for this invocation")
    parser.add_argument('--layer', choices=LAYERS, help='dev-only prompt ablation vs B0')
    parser.add_argument("--rounds", type=int, default=1)
    args = parser.parse_args()
    root, cmd = args.directory.absolute(), args.command
    require(1 <= args.rounds <= 8 and (cmd == "round" or args.rounds == 1), "invalid round count")
    require(cmd == "init" or not args.config, "--config is only valid at init")
    require(cmd == 'ablate' or not args.layer, '--layer requires ablate')
    os.umask(0o077)
    if cmd == "init":
        print(json.dumps(init(root, args.config)))
        return
    require(not root.is_symlink() and root.is_dir(), "expected an existing experiment directory")
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        exp = Experiment(root)
        if cmd == "export":
            sys.stdout.write(patch(exp.plan, exp.stack[-1]))
        elif cmd == "status":
            print(json.dumps(exp.status()))
        elif cmd == "preflight":
            import live
            require(exp.live, "preflight needs a Harbor experiment")
            print(json.dumps(live.check(exp.plan, running=False)))
        else:
            for _ in range(args.rounds):
                result = exp.execute(cmd, args.live, args.layer)
                print(json.dumps(result), flush=True)
                if result["decision"] == "exhausted":
                    break


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, TypeError, subprocess.SubprocessError) as exc:
        print("rsi:", str(exc) if type(exc) is ValueError else type(exc).__name__, file=sys.stderr)
        sys.exit(1)
