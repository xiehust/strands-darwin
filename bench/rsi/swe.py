"""Generate public, dev-only Harbor tasks from pinned upstream fixes; no model calls."""
import argparse
from collections.abc import Callable
from dataclasses import dataclass
import inspect
import io
import json
from pathlib import Path
import stat
import subprocess
import zipfile

from components import require
import swe_checks as checks

IMAGE = "python:3.12-slim-bookworm@sha256:a116514e19457bcb7af7efe9c3dd0b9b71e85b317694e7882a1c52aa15a78134"


@dataclass(frozen=True)
class Case:
    repo: str
    fix: str
    package: str
    issue: str
    check: Callable[[], None]


CASES = {
    "dotenv-roundtrip": Case(
        "theskumar/python-dotenv", "f7b18d9c72d1abcc2ad4023424b84f5bee30d266", "src/dotenv",
        "Saving paths ending in a backslash with set_key can swallow a later binding. Make quoted "
        "writes round-trip arbitrary backslashes and apostrophes. Also fix parsing of existing single "
        "and double quoted values ending in escaped backslashes. Preserve multiline and escape semantics.",
        checks.dotenv),
    "click-collisions": Case(
        "pallets/click", "7e2545f4d99bf0233020e6e1c04d2f4e2f46b259", "src/click",
        "With token_normalize_func an option can silently become unreachable. During context creation "
        "raise TypeError naming both original spellings if normalization introduces a conflict, including "
        "opposite boolean flags. Preserve harmless aliases, exact duplicate warnings and case-sensitive use.",
        checks.options),
    "markdown-backticks": Case(
        "Python-Markdown/markdown", "11a4dd55951362e6a359827805853e6920fc0b80", "markdown",
        "A stray opening backtick run hides a later valid inline code span, e.g. ``x```y```z. "
        "Prefer an exact closer, otherwise the longest shorter closing run (extra opening ticks "
        "belong to the code). Preserve escaping and paragraph isolation. Avoid repeated suffix scans.",
        checks.spans),
    "packaging-specifiers": Case(
        "pypa/packaging", "5a7d3386d2777180a381eb947f21293124ce8df5", "src/packaging",
        "Requirement rejects a valid comma-separated list when arbitrary equality precedes a spaced "
        "comparison, e.g. 'demo===custom,>= 2'. Support whitespace, extras, parentheses and markers "
        "without relaxing invalid requirements or corrupting arbitrary versions.", checks.requirements),
    "numeric-range": Case(
        "more-itertools/more-itertools", "c629214760c78c0a2235e896d335cccfb3a64466", "more_itertools",
        "numeric_range equality and hashing break for ranges larger than sys.maxsize. Match built-in "
        "range semantics for integer arguments without iteration. Preserve len overflow and non-integer behavior.",
        checks.numbers),
    "cron-lists": Case(
        "kvesteri/validators", "b3cf3e8745a134e4e723d88edcefe7a587229206", "src/validators",
        "cron rejects schedules with a step on a range. Each comma-separated item should support its "
        "own optional positive decimal step on a wildcard, number or ascending range. Preserve field "
        "bounds, Sunday alias and rejection of malformed expressions.", checks.schedule),
}


def snapshot(repo, revision, paths, target):
    raw = subprocess.check_output(['git', '--no-replace-objects', 'archive', '--format=zip', revision,
                                   '--', *paths], cwd=repo, timeout=60)
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            path = Path(item.filename)
            require(not path.is_absolute() and '..' not in path.parts and '.git' not in path.parts
                    and not stat.S_ISLNK(item.external_attr >> 16), 'unsafe upstream member')
            destination = target / path
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(archive.read(item))
    require(any(target.glob('LICENSE*')), 'license missing')


def sources(cache, case, fetch):
    repo = cache / case.repo.split('/')[1]
    if fetch and not repo.exists():
        repo.mkdir(parents=True)
        subprocess.run(['git', 'init', '--bare', '-q'], cwd=repo, check=True)
        subprocess.run(['git', 'fetch', '-q', '--depth=2', '--no-tags',
                        f'https://github.com/{case.repo}.git', case.fix], cwd=repo, check=True, timeout=120)
    commit, parent = subprocess.check_output(
        ['git', '--no-replace-objects', 'rev-list', '--parents', '-1', case.fix], cwd=repo,
        text=True, timeout=30).split()
    require(commit == case.fix, 'unexpected upstream fix')
    return repo, parent


def task(folder, case, repo, parent):
    env, tests, oracle = (folder / part for part in ('environment', 'tests', 'solution'))
    tests.mkdir(parents=True)
    snapshot(repo, parent, [case.package, 'tests', 'LICENSE*'], env / 'initial')
    snapshot(repo, case.fix, [case.package, 'LICENSE*'], oracle / 'fixed')
    package = '/app/' + case.package
    imports = Path(package).parent.as_posix()
    (env / 'Dockerfile').write_text(f'FROM {IMAGE}\nWORKDIR /app\nCOPY ./initial/ ./\n')
    (folder / 'instruction.md').write_text(
        f'Fix this issue in {case.repo} under /app. {case.issue}\n\n'
        f'Only edits inside {package} are graded. Use Python 3.12 with PYTHONPATH={imports}. '
        'Upstream tests are provided for reference; third-party test runners are not installed. '
        'Verify your change offline with the standard library.\n')
    (folder / 'task.toml').write_text(f'''schema_version = "1.3"
artifacts = ["{package}"]

[task]
name = "darwin/{folder.name}"

[environment]
cpus = 2
memory_mb = 4096
workdir = "/app"

[agent]
timeout_sec = 900
network_mode = "no-network"

[verifier]
timeout_sec = 90
environment_mode = "separate"

[verifier.environment]
network_mode = "no-network"
''')
    (oracle / 'solve.sh').write_text('#!/bin/bash\nset -eu\ncp -R /solution/fixed/. /app/\n')
    (tests / 'Dockerfile').write_text(
        f'FROM {IMAGE}\nCOPY --chmod=755 test.sh check.py /tests/\n')
    (tests / 'check.py').write_text(
        f'import sys\nsys.path.insert(0, {imports!r})\n' + inspect.getsource(case.check) +
        f'\n{case.check.__name__}()\nprint("checks completed")\n')
    # Agent code executes only inside the offline verifier, as a distinct unprivileged uid.
    (tests / 'test.sh').write_text('''#!/bin/bash
set -eu
python -I -S - <<'PY'
import subprocess
from pathlib import Path
try:
    result = subprocess.run(['python', '-I', '-S', '-B', '/tests/check.py'], cwd='/tmp',
                            user=65534, group=65534, extra_groups=[], timeout=30,
                            stdout=subprocess.PIPE, env={'PATH': '/usr/local/bin:/usr/bin:/bin'})
    passed = result.returncode == 0 and result.stdout.strip().endswith(b'checks completed')
except subprocess.TimeoutExpired:
    passed = False
Path('/logs/verifier/reward.txt').write_text(str(int(passed)))
PY
''')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('harbor', type=Path)
    parser.add_argument('cache', type=Path, help='trusted directory of upstream Git repos by basename')
    parser.add_argument('--fetch', action='store_true', help='fetch missing repositories from GitHub')
    parser.add_argument('--backend', choices=('docker', 'agentcore'), default='agentcore')
    args = parser.parse_args()
    root = args.destination
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    provenance = {}
    for name, case in CASES.items():
        repo, parent = sources(args.cache, case, args.fetch)
        task(root / name, case, repo, parent)
        provenance[name] = dict(repo=case.repo, base=parent, fix=case.fix)
    config = dict(backend=args.backend, harbor=str(args.harbor.resolve()), paths={'dev': list(CASES)},
                  region='us-east-1', model='global.anthropic.claude-opus-5-5', effort='medium', promptCache=True,
                  calls=32, tokens=4096, attempts=2, maxRounds=0)
    (root / 'sources.json').write_text(json.dumps(provenance, indent=2) + '\n')
    (root / 'config.json').write_text(json.dumps(config, indent=2) + '\n')


if __name__ == '__main__':
    main()
