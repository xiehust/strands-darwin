"""Build a single-root, reproducible Git bundle without publishing or carrying local history."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

from components import EDITOR, PATHS, ROOT, git, materialize, require

BUILD_INPUTS = ["src", "patches", "package.json", "tsconfig.json",
                "pnpm-lock.yaml", "pnpm-workspace.yaml"]
MODULE = "dist/src/tools/file-editor-serial.js"


def bundle(plan, build, folder):
    folder.mkdir()
    archive = subprocess.check_output(["git", "archive", plan["revision"], *BUILD_INPUTS], cwd=ROOT)
    with tempfile.TemporaryDirectory() as tmp:
        workspace = Path(tmp)
        subprocess.run(["tar", "-xf", "-"], input=archive, cwd=workspace, check=True)
        (workspace / PATHS[EDITOR]).write_text(materialize(plan, build))
        git("init", "-q", "-b", "main", cwd=workspace)
        git("add", "-f", "--", *BUILD_INPUTS, cwd=workspace)
        env = {"PATH": os.environ["PATH"]}
        for role in ("AUTHOR", "COMMITTER"):
            env.update({f"GIT_{role}_NAME": "Darwin experiment", f"GIT_{role}_EMAIL": "rsi@localhost",
                        f"GIT_{role}_DATE": "2001-01-01T00:00:00Z"})
        subprocess.run(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
                        "commit", "-qm", build["id"]], env=env, cwd=workspace, check=True)
        commit = git("rev-parse", "HEAD", cwd=workspace)
        path = folder / "source.bundle"
        git("bundle", "create", str(path), "--all", cwd=workspace)
        (workspace / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)
        subprocess.run([str(ROOT / "node_modules/.bin/tsc")], cwd=workspace,
                       check=True, timeout=180, stdout=subprocess.DEVNULL)
        result = hashlib.sha256((workspace / MODULE).read_bytes()).hexdigest()
        require(len(commit) == 40 and path.is_file(), "failed to package candidate")
        return {"bundle": str(path), "git_ref": commit, "compiled": result}
