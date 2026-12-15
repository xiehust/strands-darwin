"""Read quiescent, controller-owned Harbor snapshots. Never persist trace text here."""
import json
from pathlib import Path
import re

from components import require


def read(path: Path, limit=4 << 20):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size <= limit,
            "unexpected trial file")
    return path.read_text(encoding="utf8")


def receipt(text, plan):
    events = [json.loads(line) for line in text.splitlines()]
    require(events and all(isinstance(e, dict) and e.get("sequence") == n and
                           e.get("schemaVersion") == 1 for n, e in enumerate(events, 1)),
            "broken stream sequence")
    starts = [e for e in events if e["type"] == "run.started"]
    results = [e for e in events if e["type"] == "result"]
    require(len(starts) == len(results) == 1 and results[0] is events[-1], "missing or duplicate result")
    start, result = starts[0], results[0]
    require(start["resumed"] is False and start["permissionMode"] == "yolo"
            and start["thinking"]["effective"] == plan["effort"]
            and result["outcome"] == "success" and not result.get("errors"), "ineligible Darwin run")
    tools = [e for e in events if e["type"] == "tool.started"]
    completed = [e for e in events if e["type"] == "tool.completed"]
    require(all(e["status"] in ("success", "failure", "denied") for e in completed),
            "unknown tool outcome")
    started = {e["toolUseId"]: e for e in tools}
    require(len(started) == len(tools) == len(completed)
            and len({e["toolUseId"] for e in completed}) == len(completed)
            and all(e["toolUseId"] in started and started[e["toolUseId"]]["name"] == e["name"]
                    and started[e["toolUseId"]]["sequence"] < e["sequence"] for e in completed),
            "unpaired tool records")
    # An attempted, explicitly denied dispatch produced no child.
    denied = {e["toolUseId"] for e in completed if e["status"] == "denied"}
    delegated = ("childUsage" in result or "totalUsage" in result or
                 any(e["type"] == "subagent.progress" for e in events) or
                 any(e["name"] in ("workflow", "subagent") and e.get("toolUseId") not in denied
                     for e in tools))
    usage = result.get("totalUsage" if delegated else "usage")
    require(isinstance(usage, dict) and "output" in usage and "input" in usage and
            all(type(v) is int and v >= 0 for v in usage.values()), "missing or invalid usage")
    if delegated:
        for field in ("input", "output"):
            require(usage[field] == result["childUsage"][field] + result["usage"][field],
                    "inconsistent parent and child usage")
    calls = result["callStats"]["calls"]
    require(type(calls) is int and 1 <= calls <= plan["calls"], "call limit exceeded")
    editors = [e for e in completed if e["name"] == "fileEditor"]
    # Classify locally. Paths, commands, user inputs and result strings stay in the trial.
    trace = []
    for event in editors[:32]:
        summary = started[event["toolUseId"]]["summary"]
        match = re.match(r"fileEditor (view|create|insert|str_replace):", summary)
        trace.append([match[1] if match else "other", event["status"]])
    return {"calls": calls, "delegated": delegated, "usage": usage,
            "reached": any(e["status"] != "denied" for e in editors),
            "editorTrace": trace,
            "editorCalls": len(editors), "editorFailures": sum(e["status"] == "failure" for e in editors)}


def collect(job, plan, split, package):
    expected = plan["tasks"][split]
    rows = {}
    require(job.is_dir() and not job.is_symlink(), "missing Harbor job")
    for trial in job.iterdir():
        require(not trial.is_symlink(), "linked trial")
        if not trial.is_dir():
            continue
        data = json.loads(read(trial / "result.json"))
        key = data["task_name"]
        require(key in expected and key not in rows and data["task_checksum"] == expected[key]["checksum"],
                "unknown, repeated or changed task")
        require(data.get("exception_info") is None and data.get("step_results") in (None, [])
                and data["verifier_environment_mode"] == "separate", "invalid trial or verifier isolation")
        agent = data["agent_info"]
        require(agent["version"] == package["git_ref"] and agent["name"] == "darwin"
                and agent["model_info"] == {"name": plan["model"], "provider": "amazon-bedrock"},
                "installed version or model mismatch")
        config = data["config"]
        kwargs = config["agent"]["kwargs"]
        require(config["environment"]["type"] == plan["backend"] and config["environment"]["delete"] is True
                and config["agent"]["import_path"] == "darwin_rsi:Experiment"
                and config["agent"]["extra_allowed_hosts"] == [f"bedrock-runtime.{plan['region']}.amazonaws.com"]
                and kwargs["component"] == plan["component"]
                and kwargs["compiled"] == package["compiled"] and kwargs["git_ref"] == package["git_ref"]
                and kwargs["max_model_calls"] == plan["calls"] and kwargs["max_tokens"] == plan["tokens"]
                and kwargs["region"] == plan["region"] and kwargs["thinking_effort"] == plan["effort"]
                and kwargs["prompt_cache"] is plan["promptCache"], "trial settings mismatch")
        reward = data["verifier_result"]["rewards"]["reward"]
        require(type(reward) in (int, float) and reward in (0, 1), "not a binary reward")
        require(not (trial / "agent").is_symlink(), "linked agent directory")
        observation = receipt(read(trial / "agent/darwin.jsonl", 32 << 20), plan)
        # Even with a totalUsage receipt the native ceiling is parent-only.
        require(not observation["delegated"], "delegation outside controlled budget")
        rows[key] = dict(observation, reward=int(reward), git=package["git_ref"],
                         compiled=package["compiled"])
    require(rows.keys() == expected.keys(), "incomplete Harbor job")
    return rows
