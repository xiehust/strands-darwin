"""Offline, CPU-only. Exercise fresh controller processes and the disk evidence boundary."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path("bench/rsi").resolve()))
from components import EDITOR, HINTS, PROMPT, LAYERS, artifact, git, materialize, patch
from dataclasses import replace
from swe import CASES, task, sources
from evidence import collect, receipt
from gate import baseline_rate, check_diagnostic, compare, decide
from live import crosscheck, job

if not __debug__:
    raise RuntimeError("assertions required")


def invoke(cmd, *args, refuse=False):
    r = subprocess.run([sys.executable, "-B", "bench/rsi/evolve.py", cmd, str(root), *args],
                       text=True, capture_output=True, timeout=60)
    if refuse:
        assert r.returncode == 1 and "rsi:" in r.stderr, r
        return
    assert r.returncode == 0, r.stderr
    return r.stdout if cmd == "export" else json.loads(r.stdout)


with TemporaryDirectory() as tmp:
    root = Path(tmp) / "experiment"
    initial = invoke("init")["initial"]["id"]
    invoke("init", refuse=True)
    invoke("round", refuse=True)
    invoke("aa", "--live", refuse=True)
    assert invoke("aa")["decision"] == "calibrated"
    invoke("aa", refuse=True)
    first, second, third = (invoke("round") for _ in range(3))
    assert first["parent"] == initial and first["decision"] == second["decision"] == "promote"
    assert second["parent"] == first["current"] and second["discovery"]["request"]["action"] == "guide"
    assert second["candidate"]["components"][0]["variant"] == ["elapsed", "request"]
    assert third["validation"]["wins"] == 1 and third["guard"]["losses"] == 1
    assert third["decision"] == "reject" and third["current"] == second["current"]
    assert invoke("round")["decision"] == "exhausted"
    invoke("round", refuse=True)
    diff = invoke("export")
    assert "request-id=" in diff and "elapsed=" in diff and "target=" not in diff
    subprocess.run(["git", "apply", "--check", "-"], input=diff, text=True, check=True)
    assert invoke("report")["comparison"]["wins"] == 2
    invoke("report", refuse=True)
    assert invoke("rollback")["current"] == first["current"]
    assert invoke("rollback")["current"] == initial
    invoke("rollback", refuse=True)
    print("PASS RSI A/A, two generations, protected rejection, exhaustion, export, report seal and rollback")
    state_file = root / "state.json"
    state = json.loads(state_file.read_text())
    state["pending"] = {"kind": "round", "id": "interrupted"}
    state_file.write_text(json.dumps(state))
    invoke("round", refuse=True)
    assert invoke("abandon")["decision"] == "hold"
    assert invoke("status")["current"]["id"] == initial
    state["lineage"][0]["components"][0]["sha256"] = "corrupt"
    state_file.write_text(json.dumps(state))
    invoke("status", refuse=True)
    (root / "plan.json").write_text("{}")
    invoke("aa", refuse=True)
    print("PASS RSI interrupted operations, plan and component integrity")


def rejects(fn, *args):
    try:
        fn(*args)
    except (ValueError, KeyError):
        return
    raise AssertionError("invalid evidence accepted")


plan = dict(component=EDITOR, revision=git("rev-parse", "HEAD"), region="us-east-1", calls=8,
            tokens=4096, effort="medium", backend="agentcore", model="global.anthropic.claude-opus-5-5", promptCache=True,
            tasks={"dev": {"example/item": {"checksum": "task-sha"}}})
for key in HINTS:
    build = artifact(plan, key)
    assert HINTS[key] in materialize(plan, build)
    assert patch(plan, build).count("\n+") == 2
rejects(artifact, plan, "arbitrary code")
assert "1,048,576" in materialize(plan, artifact(plan, "ablate-srf040"))
assert "{FILE_EDITOR_EXISTING_FILE_GUIDANCE}" not in materialize(plan, artifact(plan, "ablate-srf040"))


prompt = dict(plan, component=PROMPT)
base = materialize(prompt, artifact(prompt, None))
for layer, (original, replacement) in LAYERS.items():
    variant = materialize(prompt, artifact(prompt, layer))
    assert variant == base.replace(original, replacement) and len(variant) < len(base)
    assert variant.partition('## Permissions')[2] == base.partition('## Permissions')[2]
rejects(artifact, prompt, 'ablate-srf040')
ready = [dict(kind='aa', decision='calibrated')]
check_diagnostic('aa', None, [])
check_diagnostic('ablate', 'B1', ready)
rejects(check_diagnostic, 'aa', None, ready)
rejects(check_diagnostic, 'ablate', 'B1', [])
rejects(check_diagnostic, 'ablate', 'B1', [dict(kind='aa', decision='hold')])
rejects(check_diagnostic, 'ablate', 'B1', [*ready, dict(layer='B1', decision='hold')])
for command in ('round', 'report', 'ablate'):
    rejects(check_diagnostic, command, None, ready)
print('PASS RSI independent prompt variants, dev-only A/A gate and per-layer budget')


# Build a real local history. Only the parent tests and package may enter the agent image.
assert len({c.repo for c in CASES.values()}) == len(CASES) == 6
with TemporaryDirectory() as tmp:
    cache = Path(tmp)
    repo = cache / 'validators'
    repo.mkdir()
    git('init', '-q', cwd=repo)
    (repo / 'tests').mkdir()
    package = Path('src/validators/cron.py')
    (repo / package).parent.mkdir(parents=True)
    (repo / 'LICENSE.txt').write_text('local fixture')
    for state in ('old', 'fixed'):
        (repo / package).write_text(state)
        (repo / 'tests/test.py').write_text(state)
        git('add', '.', cwd=repo)
        git('-c', 'user.email=test@localhost', '-c', 'user.name=fixture', '-c', 'commit.gpgsign=false',
            'commit', '-qm', state, cwd=repo)
    case = replace(CASES['cron-lists'], fix=git('rev-parse', 'HEAD', cwd=repo))
    folder = cache / 'cron-lists'
    task(folder, case, *sources(cache, case, False))
    initial = folder / 'environment/initial'
    assert (initial / package).read_text() == (initial / 'tests/test.py').read_text() == 'old'
    assert (folder / 'solution/fixed' / package).read_text() == 'fixed'
    assert not (initial / '.git').exists() and not list(initial.rglob('check.py'))
    assert 'environment_mode = "separate"' in (folder / 'task.toml').read_text()
    compile((folder / 'tests/check.py').read_text(), 'check.py', 'exec')
print('PASS RSI upstream parent, oracle and verifier separation without network access')


def lines(*events):
    return "".join(json.dumps(dict(e, schemaVersion=1, sequence=i)) + "\n"
                   for i, e in enumerate(events, 1))


start = dict(type="run.started", permissionMode="yolo", resumed=False, thinking={"effective": "medium"})
opening = dict(type="tool.started", name="fileEditor", summary="fileEditor view: secret.txt", toolUseId="t1")
tool = dict(type="tool.completed", name="fileEditor", status="failure", toolUseId="t1")
end = dict(type="result", outcome="success", usage={"input": 12, "output": 3}, callStats={"calls": 2})
child = dict(type="tool.started", name="workflow", toolUseId="t1")
finished = dict(type="tool.completed", name="workflow", toolUseId="t1", status="success")
total = dict(end, childUsage={"input": 40, "output": 4}, totalUsage={"input": 52, "output": 7})
assert receipt(lines(start, child, finished, total), plan)["usage"]["input"] == 52
assert not receipt(lines(start, child, dict(finished, status="denied"), end), plan)["delegated"]
for bad in (lines(start, end, end), lines(start, child, finished, end), lines(start, dict(end, usage=None)),
            lines(start, opening, end), lines(start, tool, end),
            lines(start, dict(total, totalUsage=end["usage"])), lines(start, dict(end, outcome="failure")),
            lines(start, dict(end, callStats={"calls": 99})), lines(dict(start, resumed=True), end)):
    rejects(receipt, bad, plan)

with TemporaryDirectory() as tmp:
    root = Path(tmp)
    pair = {}
    for value, side in enumerate(("parent", "candidate")):
        package = dict(bundle="bundle", compiled="ab" * 32, git_ref=str(value) * 40)
        spec = job(plan, ["path"], root, side, package)
        assert spec["environment"] == {"type": "agentcore", "delete": True}
        assert spec["n_attempts"] == 1 and spec["retry"]["max_retries"] == 0
        folder = root / ("dev-0-" + side)
        trial = folder / "example"
        (trial / "agent").mkdir(parents=True)
        info = dict(name="darwin", version=package["git_ref"],
                    model_info={"provider": "amazon-bedrock", "name": plan["model"]})
        data = dict(task_name="example/item", task_checksum="task-sha", verifier_environment_mode="separate",
                    agent_info=info, config=dict(agent=spec["agents"][0], environment=spec["environment"]),
                    verifier_result={"rewards": {"reward": float(value)}})
        log = trial / "agent/darwin.jsonl"
        log.write_text(lines(start, child, finished, total))
        result = trial / "result.json"
        result.write_text(json.dumps(data))
        rejects(collect, folder, plan, "dev", package)
        log.write_text(lines(start, opening, tool, end))
        for change in (dict(task_checksum="other"), dict(exception_info={}), dict(verifier_environment_mode="shared"),
                       dict(agent_info=dict(info, version="unknown")), dict(verifier_result={"rewards": {"reward": True}})):
            result.write_text(json.dumps(dict(data, **change)))
            rejects(collect, folder, plan, "dev", package)
        result.write_text(json.dumps(data))
        assert spec['agents'][0]['kwargs']['prompt_cache'] is True
        rejects(collect, folder, dict(plan, promptCache=False), 'dev', package)
        rejects(receipt, lines(dict(start, thinking={'effective': 'low'}), end), plan)
        pair[side] = collect(folder, plan, "dev", package)
        assert "secret.txt" not in json.dumps(pair)
    crosscheck(root, "dev-0", pair)
    (trial / "agent/darwin.jsonl").unlink()
    (trial / "agent/darwin.jsonl").symlink_to(result)
    rejects(collect, folder, plan, "dev", package)
    repeats = compare([pair] * 8, ["example/item"], 8)
    assert repeats["wins"] == 1 and repeats["sign_p"] == 0.5
    assert baseline_rate(repeats) == 0.5 and repeats['candidate']['passed'] == 8
    assert repeats['deltaByCallCount']['equal']['pairs'] == 8
    changed = dict(pair, candidate={'example/item': dict(pair['candidate']['example/item'], calls=3,
                                                        usage=dict(input=21, output=2))})
    measured = compare([pair, changed], ['example/item'], 2)
    assert measured['deltaByCallCount']['different'] == dict(pairs=1, calls=1, input=9, output=-1)
    assert measured['candidate']['input'] - measured['parent']['input'] == 9
    rejects(compare, [pair], ["example/item", "missing"], 1)
    rejects(compare, [pair], ["example/item"], 2)
    rejects(compare, [], [], 0)
    noise = {"delta": 0}
    guard = {"flips": {"1->0": 0, "both_fail": 0}}
    assert decide(False, repeats, guard, noise, 1, True)[0] == "hold"
    rows = {k: {i: v["example/item"] for i in range(6)} for k, v in pair.items()}
    gain = compare([rows], range(6), 1)
    assert decide(False, gain, guard, noise, 2, True)[0] == "promote"
    assert decide(True, gain, guard, noise, 2, True)[0] == "hold"
    assert decide(False, dict(gain, reached=0), guard, noise, 2, True)[0] == "hold"
    assert decide(False, gain, guard, {"delta": 1}, 2, True)[0] == "hold"
print("PASS RSI single-component constraints, trial identity, model envelope, paired confidence, usage and exclusions")
