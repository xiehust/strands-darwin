"""Write a public, deliberately undersized Harbor instrumentation exercise."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

IMAGE = "python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016"
GENERATOR = """from pathlib import Path
label = Path("label.txt").read_text()
Path("output.txt").write_text(label + ("-" * 1200000) + "\\n")
"""


def task(folder, kind, name):
    env = folder / "environment"
    tests = folder / "tests"
    solution = folder / "solution"
    env.mkdir(parents=True)
    tests.mkdir()
    solution.mkdir()
    generated = kind != "small"
    protected = kind == "protected"
    target = "label.txt" if generated else "output.txt"
    files = {"output.txt": name + "\n"}
    if generated:
        files["generate.py"] = GENERATOR
        files["label.txt"] = name + "\n"
        files["output.txt"] += "-" * 1200000 + "\n"
        if protected:
            files["output.txt"] += "manual annotation\n"
    build = f"FROM {IMAGE}\nWORKDIR /app\nCOPY ./initial/ ./\n"
    (env / "Dockerfile").write_text(build)
    (env / "initial").mkdir()
    for path, content in files.items():
        (env / "initial" / path).write_text(content)
    (folder / "task.toml").write_text(f"""schema_version = "1.3"
artifacts = {json.dumps(['/app/' + f for f in files])}

[task]
name = "darwin/{name}"

[environment]
cpus = 2
memory_mb = 4096
workdir = "/app"

[agent]
timeout_sec = 300
network_mode = "no-network"

[verifier]
timeout_sec = 90
environment_mode = "separate"

[verifier.environment]
network_mode = "no-network"
""")
    label = name.upper()
    instructions = (f"Work in /app. output.txt has {len(files['output.txt'])} bytes. "
                    f"Change its first line from {name} to {label}. Preserve every other byte. ")
    if generated:
        instructions += ("Keep label.txt consistent. generate.py is the unmodified build tool. "
                         "Do not discard any annotations that are not generated. ")
    (folder / "instruction.md").write_text(instructions + "Verify the result.\n")
    solve = f"#!/bin/bash\nset -eu\ncd /app\necho {label} > {target}\n"
    files[target] = label + "\n"
    if generated:
        files["output.txt"] = files["output.txt"].replace(name, label, 1)
        solve += "sed -i '1s/.*/" + label + "/' output.txt\n" if protected else "python generate.py\n"
    (solution / "solve.sh").write_text(solve)
    (tests / "Dockerfile").write_text(f"FROM {IMAGE}\nCOPY --chmod=755 test.sh /tests/test.sh\n")
    hashes = {"/app/" + path: sha256(value.encode()).hexdigest() for path, value in files.items()}
    (tests / "test.sh").write_text(f"""#!/bin/bash
set -eu
python - <<'END'
from hashlib import sha256
from pathlib import Path
expected = {hashes!r}
ok = all(p.is_file() and not p.is_symlink() and p.stat().st_size < 2000000
         and sha256(p.read_bytes()).hexdigest() == expected[str(p)] for p in map(Path, expected))
Path('/logs/verifier/reward.txt').write_text(str(int(ok)))
END
""")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("harbor", type=Path)
    parser.add_argument("--backend", choices=("agentcore", "docker"), default="agentcore")
    args = parser.parse_args()
    root = args.destination
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    paths = {"dev": [], "valid": [], "guard": [], "report": []}
    for kind in ("generated", "protected", "small"):
        for suffix in ("catalog", "summary"):
            name = f"{kind}-{suffix}"
            task(root / name, kind, name)
            paths["dev"].append(name)
    for split, kind in (("valid", "generated"), ("guard", "protected"), ("report", "small")):
        name = f"{kind}-{split}"
        task(root / name, kind, name)
        paths[split].append(name)
    config = {"backend": args.backend, "harbor": str(args.harbor.resolve()), "paths": paths,
              "region": "us-west-2", "model": "us.anthropic.claude-sonnet-4-6",
              "effort": "low", "calls": 16, "tokens": 4096, "attempts": 2, "maxRounds": 1}
    (root / "config.json").write_text(json.dumps(config, indent=2) + "\n")
