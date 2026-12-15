"""Closed component catalogue. Only the controller renders source from a variant."""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
GUARD = "retry.signature"
EDITOR = "fileEditor.guidance"
PROMPT = "systemPrompt.base"
PATHS = {GUARD: "src/agent/retry-guard.ts", EDITOR: "src/tools/file-editor-serial.ts",
         PROMPT: "src/agent/system-prompt.ts"}
MODULES = {key: 'dist/' + path.removesuffix('.ts') + '.js'
           for key, path in PATHS.items() if key in (EDITOR, PROMPT)}

# Independent B0 comparisons only. Never trim the permission or verification rules.
LAYERS = {
    'B1': ('''7. Batch independent reads: when several tool calls have no dependency between them — searches,
   file views, status checks — issue them together in one assistant message instead of one call
   per round. Every round replays the whole conversation to the model; a round that carries one
   small read costs the same replay as one that carries five.''',
           '7. Batch independent reads in one assistant message.'),
    'B2': ('''You act like a careful senior engineer: you read before you change, you change as little as
possible, and you prove that what you changed works.
''', ''),
    'B3': ('''Each tool's description is its contract: what it does, which parameters it requires and its
limits live there, not here. Optional runtime plugins and MCP servers may add tools beyond the
built-ins. Prefer using a tool to find something out over guessing or asking the user for what
you could read yourself.''',
           'Follow tool descriptions. Prefer tools over guessing or asking about readable facts.'),
    'B4': ('''- Lead with the outcome: the first sentence of a finished turn says what happened or what you
  found; supporting detail follows. Output is read in a terminal — keep it readable rather than
  compressed: drop details that would not change what the reader does next, but write complete
  sentences, no arrow chains or shorthand you coined while working, no restating the request
  back. Before a long stretch of tool calls say in a line what you are about to do, and close a
  long run with a recap that stands on its own.''',
           '- Lead with the outcome. Use concise sentences. Introduce long tool runs and recap them.'),
}

# Each operator can only collapse a noisy field. No edits to retry limits or permissions.
RULES = {
    "request": r".replace(/\brequest-id=[a-z0-9_-]+/giu, 'request-id=<id>')",
    "elapsed": r".replace(/\belapsed=\d+(?:\.\d+)?ms\b/giu, 'elapsed=<time>')",
    "target": r".replace(/\btarget=[a-z0-9_-]+/giu, 'target=<name>')",
}
# The updater chooses one reviewed hint. It cannot emit executable code or task data.
HINTS = {
    "inspect": "Before replacing text, inspect the current target and choose a unique exact anchor.",
    "refresh": "After an exact replacement miss, re-read the relevant lines and check whitespace before retrying.",
    "verify": "After editing, inspect the affected lines and run the most targeted relevant check available.",
    "generated": "For generated files, identify and inspect the source and check for unexpected changes before deciding where to edit.",
}


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(value):
    data = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(data.encode()).hexdigest()


def git(*args, cwd=ROOT):
    return subprocess.check_output(["git", *args], cwd=cwd, timeout=60).decode().strip()


def source(revision, component):
    return subprocess.check_output(["git", "show", f"{revision}:{PATHS[component]}"], cwd=ROOT).decode()


def render(text, component, variant):
    if component == GUARD:
        require(type(variant) is list and variant == sorted(set(variant)) and
                set(variant) <= RULES.keys(), "unknown signature rule")
        anchor = "    .replace(NUMBER, '<number>')"
        addition = "".join("    " + RULES[key] + "\n" for key in variant)
        replacement = addition + anchor
    elif component == PROMPT:
        if variant is None:
            return text
        require(variant in LAYERS, 'unknown prompt layer')
        anchor, replacement = LAYERS[variant]
    elif component == EDITOR:
        anchor = ' ${FILE_EDITOR_EXISTING_FILE_GUIDANCE}`;'
        if variant == "ablate-srf040":
            replacement = '`;'
        else:
            require(variant is None or variant in HINTS, "unknown editor hint")
            replacement = anchor if variant is None else anchor[:-2] + " " + HINTS[variant] + anchor[-2:]
    else:
        raise ValueError("unknown component")
    require(text.count(anchor) == 1, "component contract changed")
    return text.replace(anchor, replacement)


def artifact(plan, variant):
    key = plan["component"]
    text = render(source(plan["revision"], key), key, variant)
    part = {"id": key, "version": 1, "variant": variant,
            "sha256": hashlib.sha256(text.encode()).hexdigest()}
    # Content identity is independent of ancestry. History records each transition.
    manifest = {"revision": plan["revision"], "components": [part]}
    return {**manifest, "id": digest(manifest)}


def materialize(plan, build):
    part, = build["components"]
    require(artifact(plan, part["variant"]) == build, "artifact identity mismatch")
    return render(source(plan["revision"], part["id"]), part["id"], part["variant"])


def patch(plan, build):
    name = PATHS[plan["component"]]
    before = source(plan["revision"], plan["component"])
    after = materialize(plan, build)
    return "".join(difflib.unified_diff(before.splitlines(True), after.splitlines(True),
                                        fromfile="a/" + name, tofile="b/" + name))
