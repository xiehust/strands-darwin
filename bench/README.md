# Local Harbor binary comparison (SER-134)

For the separate single-candidate experiment controller, offline calibration and
optional Docker or AgentCore Instances runner, see [Darwin 单候选进化实验](rsi/README.md).
The comparison command below remains read-only.

## Command and input boundary

From the repository root, with Node 22 or newer:

```sh
node bench/compare.mjs BASE_JOB CANDIDATE_JOB
```

This is a repository-only maintainer tool, not a Darwin slash command, installed
CLI feature, benchmark runner or acceptance gate. It uses only Node's filesystem
and path APIs; no SDK, packages, model, network, credentials or external process.
It prints deterministic ASCII-only JSON to stdout and writes no files.

Only `BASE_JOB/<immediate-trial-directory>/result.json` and the equivalent
candidate files are opened. Harbor's top-level aggregate `result.json`, job/trial
configs, lock files, logs, verifier output, solutions, traces and deeper results
are never opened. Each immediate directory is treated as a trial candidate; a
directory without a result is reported as an unassigned missing artifact. Ordinary
top-level files are ignored. Symlinks in either root's path, immediate trial links,
and result-file links are rejected, including links pointing inside the job.
Use completed, **quiescent snapshots**: this is not a sandbox against concurrent
directory replacement. At most 10,000 root entries and 4 MiB per result are
supported; identifying strings must be nonblank and at most 1,024 UTF-16 units.

Exit status: `0` means a report was produced, **not** that the candidate passed or
won; `1` means an invalid/unreadable root or fatal read problem; `2` means invalid
arguments. Empty/all-excluded jobs produce a report with denominator zero, not a
score or failure rate. Diagnostics never echo paths, parse text or exceptions.

## Matching and exclusions

- Pair by exact `task_name`, not directory name or trial name. Require exactly one
  identified result per task per side, equal nonempty `task_checksum`, and equal
  recorded `agent_info.model_info.name` plus optional `provider`. An absent/null
  provider equals another absent/null provider; it does not equal an explicit
  provider. There is no fallback to `config`, no normalization or model aliasing.
- Only numeric **0 or 1** at `verifier_result.rewards.reward` is binary evidence.
  Other metric keys are not substitutes. Strings, booleans, null and fractional
  rewards are not coerced. A missing result or reward is never a guessed zero.
- Any non-null trial `exception_info` excludes the task even when a binary reward
  exists. Step exceptions are also excluded; nonempty/malformed `step_results`
  are unsupported, never aggregated. No exception text is printed.
- `paired` gives each task's `base_reward`, `candidate_reward`, oriented `outcome`,
  model identity and each side's harness `name`/`version` from `agent_info`. Missing
  harness metadata appears as null (not recorded), not fabricated provenance.
  These are recorded labels, not verified commits.
- `summary.counts` has `0->1`, `1->0`, `both_pass`, and `both_fail`. Their sum is
  `paired_denominator`. `paired_passes` uses that same denominator on both sides.
  Opposing flips can cancel in the pass totals; they remain separate rows/counts.
- `excluded` lists task-level reasons for duplicates (including invalid second
  attempts), one-sided tasks, missing/invalid evidence, exceptions, nonbinary
  rewards and checksum/model mismatches. All are **unscored**, not failed trials.
  Multiple reasons can apply to one task; `excluded_tasks` counts it once.
- `artifact_exclusions` lists directory-level problems where task identity cannot
  safely be recovered: missing, malformed/non-UTF-8, oversized or non-file results,
  invalid task identity and links. `unassigned_artifacts` counts those artifacts,
  separately from excluded tasks. A malformed base file and its identifiable
  candidate may therefore produce an artifact exclusion and a one-sided task;
  those counts are different units and must not be summed as a task total.
  Directory names are never guessed as task identities. Task-list coverage and
  intended attempt count cannot be established when results are missing or
  unidentifiable; the singleton rule concerns **observed identified artifacts**.

Only selected task/directory/identity fields and fixed reason codes are emitted;
JSON escapes controls and all non-ASCII characters to prevent terminal injection.
Raw configs, trace payloads, evaluation exception text and logs are never emitted.

## Interpretation and verification

This implements the narrow offline projection in the [Harbor design §4.1](../docs/architecture/harbor-benchmark-rsi.md),
not its proposed live pipeline. It uses the pinned Harbor single-step
[`TrialResult`](../external/harbor/src/harbor/models/trial/result.py) and
[`VerifierResult`](../external/harbor/src/harbor/models/verifier/result.py) fields.
The [DeepSWE task table](../docs/blog/deepswe-n20-benchmark.md#逐题对照) illustrates why
equal aggregate pass totals can conceal opposing task transitions. Consistent with
the Harness² H4 experiment-guide observations recorded in
[the research note](../docs/research/research_2026-12-02.md), failed evaluations
remain unscored and a task-order seed does not freeze model sampling.

The report always discloses uncontrolled/unverified settings: harness and Harbor
commits, dataset provenance beyond the recorded checksum, effort, sampling/seed,
token/call/time budgets, environment, network, concurrency and other settings.
Matching model labels and checksums does **not** establish equal conditions,
causal improvement, significance, harness equivalence or an automatic winner.
No cost/usage/latency aggregation, retries, multi-attempt pass@k, corpus, persistent
memory, scheduled evaluation or task-content ingestion is provided. Review the
experiment's settings separately before interpreting differences.

Offline acceptance (actual temp files and actual `node` CLI subprocesses):

```sh
pnpm tsx spike/verify-bench-compare.ts
pnpm typecheck
pnpm test
```

The focused suite covers opposing flips, both ties, exclusions, malformed/root
inputs, ignored unrelated files, links, safe output, deterministic ordering and
input bytes/metadata/links remaining unchanged. It is registered in the free
runner; neither the comparator nor its suite runs an external benchmark.

## 中文维护说明

仓库根目录执行 `node bench/compare.mjs BASE_JOB CANDIDATE_JOB`。这是维护者的离线只读工具，
不是新运行时、Darwin CLI 命令或评测调度器；不调用模型、网络、凭证或外部程序，也不写输入。
只打开 job 直接子目录内的 `result.json`，不读总表、配置、日志、轨迹或解法；拒绝根路径、
trial 和结果文件的符号链接。输入须为已完成、静止的快照，不承诺抵御并发目录替换。

按精确任务名配对，每侧只接受一个可识别结果；非空 checksum、模型名及可选 provider 必须匹配。
只有 `verifier_result.rewards.reward` 的数值 0/1 算分；异常即使带 reward 也排除。
重复、单边、缺失、无效、非二元、模型/校验和不匹配及多步骤结果都不冒充失败或零分。
输出逐题基线到候选的方向、`0->1`、`1->0`、双方通过、双方失败和配对分母；
同时给出两侧记录的 harness 名称/版本（未记录为 null），但不证明源码身份或配置一致。
无法识别任务的文件问题单独计为 artifact，不能把它与排除任务数相加当作总任务数，
也不能由缺失文件推断原始任务覆盖或预期尝试次数。

即使总通过数相同，也可能有方向相反的翻转。单次样本不能证明因果收益、统计显著或 harness 等价；
effort、采样、预算、环境、网络、并发、Harbor/数据集版本等仍需人工核对。
输出只含选定字段和固定原因码，转义终端控制字符，不输出配置、异常正文或日志。
免费验收为 `pnpm tsx spike/verify-bench-compare.ts`（已加入 `pnpm test`）；退出 0 只表示生成报告，
不是候选通过。根路径错误退出 1，参数错误退出 2；空集/全排除的分母为 0，不算失败率。
