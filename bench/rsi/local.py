"""Offline intervention calibration. No network, score simulation or model calls."""
import json
from pathlib import Path
import subprocess
import tempfile

from components import ROOT, RULES, artifact, materialize, require

# Only dev is visible to propose(). Each pair supplies two real intervention inputs.
CASES = {
    "dev": [
        ("request", "timeout request-id=za10", "timeout request-id=fb20", True),
        ("elapsed", "busy elapsed=53ms", "busy elapsed=60ms", True),
        ("target", "job pending target=tmp_a", "job pending target=tmp_b", True),
        ("different", "missing file", "permission denied", False),
    ],
    "valid": [
        ("gateway", "request-id=h-a9 unavailable", "request-id=v-f7 unavailable", True),
        ("timer", "read failed elapsed=1.6ms", "read failed elapsed=29.2ms", True),
        ("temp", "warming target=xj", "warming target=br", True),
        ("meaning", "disk full", "disk offline", False),
    ],
    "guard": [
        ("distinct-target", "missing target=client", "missing target=server", False),
        ("status", "timeout request 111", "timeout request 222", True),
        ("different-operation", "read elapsed=20ms", "write elapsed=20ms", False),
    ],
    "report": [
        ("sync", "sync interrupted REQUEST-ID=r1", "sync interrupted request-id=x2", True),
        ("lock", "lock held elapsed=72ms", "lock held elapsed=0.5ms", True),
        ("path", "invalid target=src", "invalid target=dist", False),
        ("control", "unknown <file>", "out of space", False),
    ],
}


def evaluate(plan, build, split):
    cases = CASES[split]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        (root / "package.json").write_text('{"type":"module"}')
        module = root / "guard.ts"
        module.write_text(materialize(plan, build))
        result = json.loads(subprocess.check_output(
            ["node", "--import", "tsx", str(Path(__file__).with_name("probe.mjs")), str(module)],
            cwd=root, input=json.dumps([[a, b] for _, a, b, _ in cases]).encode(), timeout=30))
    require(result["sha256"] == build["components"][0]["sha256"], "wrong module loaded")
    rows = {}
    for (key, _, _, same), actions in zip(cases, result["actions"], strict=True):
        require(actions in (["proceed", "guide"], ["proceed", "proceed"]), "invalid intervention")
        rows[key] = {"reward": int((actions[1] == "guide") == same), "action": actions[1],
                     "reached": True}
    return rows


def propose(plan, parent, dev, attempted):
    active = parent["components"][0]["variant"]
    for field in RULES:
        if field not in active and not dev[field]["reward"]:
            candidate = artifact(plan, sorted([*active, field]))
            if candidate["id"] not in attempted:
                return candidate, {"hypothesis": f"Mask {field} variation to recover second-failure guidance."}
    return None, {"hypothesis": "No untried operator supported by development failures."}
