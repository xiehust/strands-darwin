"""Run with the Harbor interpreter to obtain exactly the identities used by Trial."""
import json
from pathlib import Path
import sys
import os
import tempfile
import warnings

from harbor.agents.factory import AgentFactory
from harbor.models.job.config import JobConfig
from harbor.models.task.task import Task
from harbor.environments.agentcore.environment import AgentCoreEnvironment
from harbor.trial.network_policy import resolve_trial_network_plan

if __name__ == "__main__":
    jobs = json.load(sys.stdin)
    seen = set()
    result = {}
    for split, spec in jobs.items():
        config = JobConfig.model_validate(spec)
        if config.environment.type == "agentcore":
            AgentCoreEnvironment.preflight()
        # Construct the exact plugin through Harbor, without allocating a session.
        with tempfile.TemporaryDirectory() as tmp:
            os.environ["RSI_MODEL_TOKEN"] = "preflight-only"
            agent = AgentFactory.create_agent_from_config(config.agents[0], logs_dir=Path(tmp))
            if set(agent.model_connection.env) != {"AWS_BEARER_TOKEN_BEDROCK", "AWS_EC2_METADATA_DISABLED"}:
                raise ValueError("unexpected model environment")
        result[split] = {}
        for item in config.tasks:
            path = Path(item.path)
            if any(f.is_symlink() for f in path.rglob("*")):
                raise ValueError("symlink in task")
            task = Task(path)
            if task.has_steps or task.config.verifier.environment_mode != "separate":
                raise ValueError("single-step tasks with explicit separate verification required")
            policy = resolve_trial_network_plan(task.config, config.agents[0], config.environment, None,
                                                verifier_mode=task.config.verifier.environment_mode)
            if (policy.agent_phase.network_mode != "allowlist"
                    or policy.agent_phase.allowed_hosts != config.agents[0].extra_allowed_hosts
                    or policy.verifier_phase.network_mode != "no-network"):
                raise ValueError("agent must reach only the model host and verifier must have no network")
            # Pin the very same field TrialResult uses in this revision.
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", DeprecationWarning)
                checksum = task.checksum
            if task.name in seen or checksum in seen:
                raise ValueError("overlapping task sets")
            seen.update([task.name, checksum])
            result[split][task.name] = {"path": str(path), "checksum": checksum}
    print(json.dumps(result))
