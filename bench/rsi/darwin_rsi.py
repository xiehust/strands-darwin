"""Loaded by the pinned Harbor checkout inside the controller, never as model-authored code."""
import os
from pathlib import Path
import re
import shlex

from components import MODULES
from harbor.agents.installed.darwin import Darwin
from harbor.agents.model_connection import ResolvedModelConnection

# The native budget only counts parent calls. Install the same project-local
# deny policy in both disposable environments, including under yolo.
POLICY = """
import fs from 'node:fs';
import path from 'node:path';
const { permissionRulesPath, loadProjectPolicy } =
  await import(process.env.HOME + '/.local/share/harbor-darwin/dist/src/config.js');
const file = permissionRulesPath(process.cwd());
fs.mkdirSync(path.dirname(file), { recursive: true });
const deny = ['subagent', 'workflow'];
fs.writeFileSync(file, JSON.stringify({ deny }), { flag: 'wx', mode: 0o600 });
const applied = await loadProjectPolicy(process.cwd(), { projectLayers: 'held' });
if (!deny.every(name => applied.denyRules.includes(name))) throw Error('delegation policy not applied');
"""


class Experiment(Darwin):
    def __init__(self, *args, bundle, compiled, git_ref, component, **kwargs):
        self.module = MODULES[component]
        if not re.fullmatch("[a-f0-9]{64}", compiled) or not re.fullmatch("[a-f0-9]{40}", git_ref):
            raise ValueError("Invalid build identity")
        self.bundle = Path(bundle)
        self.compiled = compiled
        super().__init__(*args, git_ref=git_ref, repo_url="/tmp/darwin-rsi.bundle", **kwargs)

    @property
    def model_connection(self):
        # Never let Harbor's normal credential discovery forward the controller role.
        return ResolvedModelConnection(provider="amazon-bedrock", env={
            "AWS_BEARER_TOKEN_BEDROCK": os.environ["RSI_MODEL_TOKEN"],
            "AWS_EC2_METADATA_DISABLED": "true",
        })

    async def install(self, environment):
        await self._upload_agent_owned_file(environment, self.bundle, self._repo_url)
        await super().install(environment)
        await self.exec_as_agent(
            environment,
            'cd "$HOME/.local/share/harbor-darwin" && '
            f'test "$(git rev-parse HEAD)" = "{self._git_ref}" && '
            f'echo "{self.compiled}  {self.module}" | sha256sum -c -',
        )
        await self.exec_as_agent(
            environment,
            'export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh" && '
            'node --input-type=module -e ' + shlex.quote(POLICY),
        )
