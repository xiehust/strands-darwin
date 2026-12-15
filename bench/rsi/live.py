"""Optional Harbor runner. All cloud actions are behind an explicit --live."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from components import ROOT, EDITOR, PROMPT, LAYERS, HINTS, artifact, git, require
from evidence import collect
from pack import bundle

HERE = Path(__file__).resolve().parent
HARBOR = "853b93d444e8d06aacbfd6d488f13abe743bc880"
SPLITS = {"dev", "valid", "guard", "report"}


def tool(plan, name):
    return str(Path(plan["harbor"]) / ".venv/bin" / name)


def job(plan, paths, output, label, package):
    return {
        "jobs_dir": str(output), "job_name": label, "n_attempts": 1, "n_concurrent_trials": 1,
        "retry": {"max_retries": 0}, "quiet": True,
        "environment": {"type": plan["backend"], "delete": True},
        "agents": [{
            "import_path": "darwin_rsi:Experiment", "model_name": "bedrock/" + plan["model"],
            "extra_allowed_hosts": [f"bedrock-runtime.{plan['region']}.amazonaws.com"],
            "kwargs": dict(package, component=plan["component"], region=plan["region"], thinking_effort=plan["effort"],
                           max_tokens=plan["tokens"], max_model_calls=plan["calls"], prompt_cache=plan["promptCache"]),
        }],
        "tasks": [{"path": path} for path in paths],
    }


def environment():
    return dict(os.environ, PYTHONPATH=str(HERE), PYTHONDONTWRITEBYTECODE="1",
                LITELLM_LOCAL_MODEL_COST_MAP="True")


def inventory(plan):
    home = Path(plan["harbor"])
    require(git("rev-parse", "HEAD", cwd=home) == HARBOR and
            not git("status", "--porcelain", cwd=home), "use a clean pinned Harbor checkout")
    placeholder = {"bundle": "preflight", "compiled": "a" * 64, "git_ref": "b" * 40}
    specs = {k: job(plan, paths, "/tmp", "inspect", placeholder) for k, paths in plan["paths"].items()}
    return json.loads(subprocess.check_output(
        [tool(plan, "python"), str(HERE / "inventory.py")], cwd=home, env=environment(),
        input=json.dumps(specs).encode(), timeout=120))


def prepare(config):
    plan = json.loads(config.read_text())
    # Older calibration configs always ran with caching disabled.
    require(type(plan.setdefault("promptCache", False)) is bool, "promptCache must be a boolean")
    require(set(plan) == {"harbor", "backend", "region", "model", "effort", "calls", "tokens", "promptCache",
                          "attempts", "maxRounds", "paths"}, "invalid config fields")
    require(plan["backend"] in ("docker", "agentcore") and
            re.fullmatch(r"[a-z]{2}-[a-z]+-\d", plan["region"]) and
            re.fullmatch(r"(?:us|eu|apac|global)\.anthropic\.claude-[a-z0-9.:-]+", plan["model"])
            and plan["effort"] in ("low", "medium", "high"), "invalid backend or profile")
    for key, cap in (("calls", 200), ("tokens", 64000), ("attempts", 5)):
        require(type(plan[key]) is int and 1 <= plan[key] <= cap, "invalid budget")
    rounds = plan['maxRounds']
    require(type(rounds) is int and 0 <= rounds <= 8, 'invalid round budget')
    plan['component'] = EDITOR if rounds else PROMPT
    plan["harbor"] = str((config.parent / plan["harbor"]).resolve(strict=True))
    require(set(plan['paths']) == (SPLITS if rounds else {'dev'}), 'task splits do not match round budget')
    for split, paths in plan["paths"].items():
        require(type(paths) is list and 1 <= len(paths) <= 256, "invalid task list")
        plan["paths"][split] = [str((config.parent / p).resolve(strict=True)) for p in paths]
    # Consume a distinct predeclared validation panel per challenge.
    if rounds:
        valid = plan["paths"].pop("valid")
        require(len(valid) >= rounds and len(valid) % rounds == 0, "validation panels must be equal and nonempty")
        for i in range(rounds):
            plan["paths"][f"valid-{i}"] = valid[i::rounds]
    plan["harborCommit"] = HARBOR
    plan["tasks"] = inventory(plan)
    if plan["backend"] == "agentcore":
        plan["runtime"] = os.environ.get("HARBOR_AGENTCORE_RUNTIME_ARN")
    return plan


def check(plan, running):
    require(plan["harborCommit"] == HARBOR and inventory(plan) == plan["tasks"],
            "Harbor or task inventory changed")
    if running:
        require(os.environ.get("RSI_MODEL_TOKEN"), "missing scoped RSI_MODEL_TOKEN")
        if plan["backend"] == "agentcore":
            require(plan["runtime"] and plan["runtime"] == os.environ.get("HARBOR_AGENTCORE_RUNTIME_ARN"),
                    "initialize with a pinned HARBOR_AGENTCORE_RUNTIME_ARN")
    counts = {key: len(tasks) for key, tasks in plan["tasks"].items()}
    n = plan["attempts"] * 2
    if plan['component'] == PROMPT:
        trials = n * counts['dev']
        return dict(backend=plan['backend'], harbor=HARBOR, tasks=counts, aaTrials=trials,
                    model=plan['model'], effort=plan['effort'], promptCache=plan['promptCache'],
                    trialsPerLayer=trials, layers=list(LAYERS), maxTrials=trials * (1 + len(LAYERS)),
                    promotionPossible=False, runtimePinned=bool(plan.get('runtime')), allocated=False)
    return {"backend": plan["backend"], "harbor": HARBOR, "tasks": counts,
            "aaTrials": n * counts["dev"], "roundTrials": counts["dev"] + n * (counts["valid-0"] + counts["guard"]),
            "reportTrials": n * counts["report"], "proposerCallsPerRound": 1,
            "promotionPossible": 2 ** -counts["valid-0"] <= 0.05 / plan["maxRounds"],
            "runtimePinned": bool(plan.get("runtime")), "allocated": False}


def propose(plan, parent, dev, tried):
    previous = [c["components"][0]["variant"] for c in [parent, *tried]]
    choices = {k: v for k, v in HINTS.items() if k not in previous}
    if not choices or not any(not row["reward"] for row in dev.values()):
        return None, {"hypothesis": "No choices or no development failures."}
    evidence = {"choices": choices, "current": previous[0], "attempted": previous[1:],
                "observations": [{key: row[key] for key in ("editorTrace", "editorFailures", "reward", "calls")}
                                 for row in dev.values()]}
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        archive = subprocess.check_output(["git", "archive", plan["revision"], "src", "package.json"], cwd=ROOT)
        subprocess.run(["tar", "-xf", "-"], cwd=folder, input=archive, check=True)
        (folder / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        (folder / "propose.mjs").write_bytes((HERE / "propose.mjs").read_bytes())
        env = {"PATH": os.environ["PATH"], "HOME": tmp, "AWS_EC2_METADATA_DISABLED": "true",
               "AWS_BEARER_TOKEN_BEDROCK": os.environ["RSI_MODEL_TOKEN"]}
        output = subprocess.check_output(
            ["node", "--import", "tsx", "propose.mjs"], cwd=tmp, env=env, timeout=100,
            input=json.dumps(dict(model=plan["model"], region=plan["region"], evidence=evidence)).encode(),
            stderr=subprocess.DEVNULL)
    result = json.loads(output)
    key = result["key"]
    require(key in choices or key == "none", "invalid proposal")
    proposal = {"hypothesis": choices.get(key), "usage": result.get("usage")}
    return (artifact(plan, key) if key != "none" else None), proposal


def package_for(plan, build, directory):
    folder = directory / build["id"]
    if not folder.exists():
        info = bundle(plan, build, folder)
        (folder / "package.json").write_text(json.dumps(info))
    return json.loads((folder / "package.json").read_text())


def evaluate(plan, build, split, directory, label):
    package = package_for(plan, build, directory)
    cfg = job(plan, plan["paths"][split], directory, label, package)
    path = directory / f"{label}.json"
    path.write_text(json.dumps(cfg))
    with (directory / f"{label}.log").open("xb") as log:
        subprocess.run([tool(plan, "harbor"), "run", "-c", str(path)],
                       env=environment(), cwd=plan["harbor"], check=True,
                       stdout=log, stderr=subprocess.STDOUT, timeout=14400 * len(cfg["tasks"]))
    return collect(directory / label, plan, split, package)


def crosscheck(directory, label, pair):
    raw = subprocess.check_output(["node", str(HERE.parent / "compare.mjs"),
                                   directory / (label + "-parent"), directory / (label + "-candidate")],
                                  timeout=60)
    report = json.loads(raw)
    require(not report["excluded"] and not any(report["artifact_exclusions"].values()) and
            len(report["paired"]) == len(pair["parent"]), "Harbor comparator excluded evidence")
    for row in report["paired"]:
        key = row["task"]
        require(row["base_reward"] == pair["parent"][key]["reward"] and
                row["candidate_reward"] == pair["candidate"][key]["reward"], "reward mismatch")
