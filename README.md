<div align="center">
  <h1>darwin</h1>
  <p>A terminal coding agent that improves by using each accepted revision to build the next one.</p>
  <p><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
  <p>
    <a href="https://nodejs.org/"><img alt="Node.js >=22.0.0" src="https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=nodedotjs&amp;logoColor=white"></a>
    <a href="https://www.typescriptlang.org/"><img alt="TypeScript 7.0.2" src="https://img.shields.io/badge/TypeScript-7.0.2-3178C6?logo=typescript&amp;logoColor=white"></a>
    <a href="https://www.npmjs.com/package/@strands-agents/sdk"><img alt="Strands Agents SDK 1.25.0" src="https://img.shields.io/badge/Strands_Agents_SDK-1.25.0-5E4AE3"></a>
    <a href="https://spdx.org/licenses/ISC.html"><img alt="ISC License" src="https://img.shields.io/badge/License-ISC-blue.svg"></a>
  </p>
  <img src="docs/images/welcome.png" alt="darwin terminal welcome screen" width="100%">
</div>

## Evolution by iteration

darwin is an experiment in self-hosted AI development. The [v0.0.1 baseline](https://github.com/xiehust/strands-darwin/releases/tag/v0.0.1) was built entirely with [Claude Code](https://claude.com/claude-code). Every later feature, fix, and release is made by running the current darwin inside this repository. Once a revision passes independent acceptance, that revision becomes the tool used to build the next one.

A human remains the developer of record: people set product and safety boundaries, authorize work, resolve decisions the repository cannot answer, and accept the result. The implementation is produced by darwin under those boundaries. The baseline is a fixed comparison point; the git history and the [iteration log](docs/iteration-log.md) make subsequent work auditable.

### Built-in self-evolution research

`/self-evolution-research` supplies the selection loop in front of implementation. It advances unfinished work in a persistent [research backlog](docs/research/backlog_index.md); when none remains, it makes one binding, auditable weighted draw across comparable-product research, TUI review, open-ended improvement, unused Strands SDK capability, and observability.

The run gathers cited evidence from this repository or primary product sources, rejects duplicates, scores directions for value, fit, evidence, difficulty, and risk, and queues only work that meets the score gate. Each qualifying direction goes separately to the built-in `developer` supervisor. A fresh headless darwin implements it, then the Host independently inspects the diff and reruns acceptance checks. Only an accepted revision feeds the next direction.

```text
unfinished backlog, or one weighted research-path draw
  → evidence-backed research and scored directions
  → developer-supervised implementation
  → independent acceptance and commit
  → README / user-guide / architecture docs brought in step
  → the accepted Darwin researches and builds the next revision
```

This is a bounded workflow, not autonomous product authority. A dirty or unverifiable starting point, repeated acceptance failure, a falsified premise, or a product/safety decision only a person can make stops the batch and records the reason. See the [dated research reports](docs/research/) and [self-reflections](docs/reflections/) for the evidence trail.

## Bringing an existing setup

Run `darwin import --from claude-code` inside the target project to preview a bounded, read-only migration plan. On Linux, add `--apply` to copy supported prompt-only skills, agents and marked `CLAUDE.md` sections; existing content is never silently overwritten. Hooks, MCP, permission policy and trust are never enabled or written. Review the [supported mappings and manual steps](docs/user-guide/extensions.md#import-a-claude-code-setup) before applying; this does not import chats or switch providers.

## What it gives you

- **A readable Ink TUI:** streaming Markdown answers, proposed file-edit diffs, elapsed time and token spend, slash/path completion, prompt recall and queueing, local `!` commands, and bounded reports.
- **Safe approval modes:** `default`, classifier-assisted `auto`, read-only `plan`, and explicit `yolo`, with project-scoped allow rules reviewed in full before saving and revocable in-session, plus deny rules that hold in every mode, `yolo` included. A checkout's own hook commands, MCP servers and legacy allow rules stay held until you accept one [workspace-trust](docs/user-guide/permissions.md#workspace-trust) modal listing exactly what they would run; the answer lives outside the repository, and headless runs never ask.
- **Durable work:** resumable project-scoped sessions with user-assigned display labels (`/rename <label>`, shown in `/status`, `/sessions` and `darwin sessions`; `/sessions` locally lists saved sessions while idle or busy, resume still uses IDs), append-only trajectories, replay/search/fork/export, cost records, optional diagnostics, background jobs, and parent-managed on-demand project memory with exact evidence and durable-turn commit.
- **Extension layers:** built-in and project/global skills, custom commands, child agents with workflow-DAG delegation, tool hooks, and stdio/HTTP MCP servers, with portable `.agents/` discovery. Custom commands replace `$ARGUMENTS`; without it, nonempty trimmed arguments follow the untouched template and two newline characters. See [custom commands](docs/user-guide/extensions.md#custom-commands). Prompts that connected MCP servers offer appear last in `/` completion as `/mcp__<server>__<prompt>`; one is fetched only when you submit it, and its user text is sent as one ordinary prompt ([MCP prompts](docs/user-guide/extensions.md#mcp-prompts-as-slash-commands)).
- **Context visibility:** run `/context` to see the estimated request breakdown, including one token-cost row per registered skill beneath the skills catalogue. It is on demand, not a per-turn charge report; failed counts say `not reported`, and long lists are bounded. See [reading the breakdown](docs/user-guide/using-darwin.md#reading-context-costs).
- **Automation:** one-shot text output or versioned JSON/JSONL, strict session selection, bounded model-call and context-offload controls, and nonzero cancellation/failure exits.
- **Model choice:** Amazon Bedrock, direct Anthropic, direct OpenAI, and OpenAI-compatible models through Bedrock Mantle; live model and thinking-effort switching.

The agent loop remains the Strands SDK loop. darwin assembles SDK models, interventions, plugins, conversation management, and tools rather than forking the loop. Maintainer rationale lives in [architecture decisions](docs/architecture/load-bearing-decisions.md).

## Install and start

Requirements: Node.js 22.0+, npm, and credentials for your configured provider (AWS by default).

```bash
npm install -g strands-darwin
```

The registry package is `strands-darwin`; the command it installs is `darwin`. Its `postinstall` script applies darwin's pinned Strands SDK patch with `patch-package`, so do not pass `--ignore-scripts` — an install that skipped it is refused at startup with a message naming this fix. `pnpm add -g` is unsupported: pnpm blocks dependency build scripts by default and, with them allowed, its isolated layout keeps the SDK where `patch-package` cannot find it.

You can now run darwin directly from any repository; its current working directory becomes the project root:

```bash
cd /path/to/your-project
darwin
darwin --resume
darwin --resume <id>        # ids: darwin sessions
darwin --session <id>
darwin doctor               # offline read-only diagnostics: config, MCP, skills, hooks; exit 1 on problems
darwin permissions test 'bash:pnpm *'  # recorded project pairs; no policy changes
darwin mcp login <name>     # OAuth login for a remote MCP server with "oauth": true; token store ~/.darwin/mcp-auth/
# In the TUI: /permissions test bash:pnpm * (current session only, works while busy)
darwin --help               # usage grammar; darwin --version prints the version
```

For optional Bash completion, run `darwin completion bash > darwin-completion.bash`, review the file, then `source ./darwin-completion.bash`. To keep it across shells, move it to a location you choose and manually source that path from your Bash startup file. Nothing is installed automatically. Completion is static and Bash-only: commands, options and fixed values, not paths, sessions, server names or other private state. See [setup and limits](docs/user-guide/getting-started.md#bash-completion).

### Developing darwin itself

Clone the repository and use pnpm (the lockfile is pnpm's; `pnpm install` applies the SDK patch itself):

```bash
git clone https://github.com/xiehust/strands-darwin.git
cd strands-darwin
pnpm install
pnpm start                  # runs the TypeScript source, no build needed
pnpm build                  # emits dist/ (the CLI, the built-in skills and the generated patch-package file)
```

`pnpm build` followed by `pnpm add --global .` links a global `darwin` to the clone; keep the directory afterwards and re-run `pnpm build` after source changes. `node-pty`, used by the TUI tests, is a native dev dependency already allow-listed in `pnpm-workspace.yaml`. Add any new native dependencies to that allow-list.

## Configure a model

The only active model/provider configuration is `~/.darwin/config.json`. With no file, darwin uses its built-in Bedrock catalogue. A minimal Bedrock configuration is:

```json
{
  "provider": "bedrock",
  "model": "global.anthropic.claude-opus-5",
  "region": "us-west-2",
  "permissionMode": "default"
}
```

Bedrock uses the standard AWS credential chain, or `AWS_BEARER_TOKEN_BEDROCK` when set (a short-term key is used only in the region it was minted in, which also becomes the default region), and requires an inference-profile model ID such as `us.`, `eu.`, `apac.`, or `global.`, not a bare `anthropic.*` ID. Direct providers use `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`; direct Anthropic and OpenAI also honour `baseUrl` (or their provider's base-URL environment variable). OpenAI gateways with rotating bearer/identity headers can use a bounded [`headersCommand` login helper](docs/user-guide/getting-started.md#openai-gateways-with-a-login-helper).

For multiple switchable models, provider-specific fields, Bedrock Mantle, caching, thinking effort, context limits, and all session settings, read [Getting started and providers](docs/user-guide/getting-started.md) and [Configuration and context](docs/user-guide/configuration.md).

Project instructions (`AGENTS.md`, or fallback `CLAUDE.md`) preload up to **64 KiB** by default. Set the optional root `maxInstructionsBytes` field in the same config to a positive integer byte count, for example `131072` for 128 KiB. See [instruction limits and session behavior](docs/user-guide/configuration.md#agentsmd-or-claudemd).

## Use it

After an eligible interactive reply, darwin can generate one contextual next-prompt suggestion (on by default). When the empty composer shows `suggest: … (Right to edit)`, plain **Right arrow** copies it into an editable draft; only a separate **Enter** sends it. Typing or Escape dismisses it. It uses an additional bounded call to the current model/provider, with separately reported auxiliary tokens—not free or assumed cache-warm. Set root-level `"promptSuggestions": false` in `~/.darwin/config.json` to disable it independently. See [eligibility and limits](docs/user-guide/using-darwin.md#next-prompt-suggestions).

Away-session recaps are separately on by default: after three completed human text exchanges, a real terminal blur and three minutes since completion allow one bounded background request to the current model. A prepared, labelled recap appears only on return, at most once for that completed state. `/recap` requests one manually in the idle TUI. Root-level `"sessionRecap": false` disables automatic requests, timers and focus reporting without disabling `/recap` or suggestions. Recap text is capped at 400 Unicode code points; auxiliary spend and evidence omissions are stated. Full startup resume replay is unchanged. See [recap behavior](docs/user-guide/using-darwin.md#away-session-recaps).

To see live local session lease holders across this HOME's projects, use `/list-agents`
or the offline `darwin list-agents` CLI (no provider configuration needed). This is
read-only discovery, **not communication**; `/agents` still lists in-process subagent
dispatches. See [inventory scope and limits](docs/user-guide/sessions-and-state.md#find-local-session-processes).

For actual local collaboration, use **`/collaborate list`**, then
`/collaborate send <endpoint-uuid> <text>`. Same canonical project sessions receive and
reply automatically at idle. Different projects require one human
`/collaborate confirm <pending-id> --persist`; the symmetric relationship survives restarts.
`/collaborate pending|relations|revoke <pair-id>|off` manages it; the standalone
`darwin collaborate` CLI has the same verbs. Parent models have `peer_discover` and
`peer_send`, not trust controls. Messages never become user permission or memory quotes.
[Workflow, limits and privacy](docs/user-guide/sessions-and-state.md#collaborate-with-local-sessions).

```text
/                       list commands, skills, and custom commands
@src/                   complete a workspace path (path text only)
!pnpm test              run a user-authorized local shell command
/developer <requirement>
/self-evolution-research
/help                   local command, prompt, and key reference
/diff [--staged]         inspect tracked Git changes locally, without a model turn (idle TUI only)
/init                   ask the model to create or improve this project's AGENTS.md
/review [focus]         review current changes for bugs and test gaps
/review --commit <SHA>  review an exact 40-hex commit
/review --base <SHA>    review committed changes from a unique merge base to HEAD
/copy                   copy the last completed answer to the clipboard (OSC 52, works over SSH)
/editor                 compose a blank prompt in your editor; return unsent (idle TUI only)
/reply                  quote the last completed answer in your editor; return unsent (idle TUI only)
/rewind                 branch conversation from a completed prompt (workspace unchanged)
/tangent                bookmark the conversation for a side question; /tangent again returns
/goal <condition>       keep going until a condition holds: a small model checks after each completed turn, at most 5 automatic continuations; /goal shows it, /goal off clears it
```

Use `Ctrl+R` to search this project's prompt history (type to filter, `Ctrl+R`/`Up`/`Down` to navigate, `Enter`/`Tab` to accept, `Escape` to cancel), `Ctrl+C` to cancel busy work, `Ctrl+B` to expand or compact tool details, and `/exit` or `Ctrl+D` to quit. In the composer, `Ctrl+Home`/`Ctrl+End` jump to the start/end of the whole draft; plain `Home`/`End` and `Ctrl+A`/`Ctrl+E` stay on the current visual row. `Alt/Ctrl+Left/Right` or `Alt+B`/`Alt+F` moves by word, `Alt+Backspace`/`Alt+D` deletes the word before/after the cursor, and `Ctrl+_` (or `Ctrl+-`) undoes the last `Ctrl+K`/`Ctrl+U`, `Ctrl+W` or `Alt` word deletion. `Ctrl+Y` inserts the last cut at the current cursor, repeatably within the same draft, without using the clipboard; [cut/yank limits and reset rules](docs/user-guide/using-darwin.md#prompt-editing-and-completion) apply. `Ctrl+S` parks one unsent draft with its exact cursor and optional image; press it on an empty composer to restore. It never overwrites or sends, survives intervening prompts, and is dropped on session replacement or exit ([stash limits](docs/user-guide/using-darwin.md#draft-stash)). `Ctrl+G` or `Ctrl+X` then `Ctrl+E` opens the unsent draft in your `$VISUAL` (else `$EDITOR`) while darwin is idle, run without a shell; the saved result replaces the draft but is not sent until you press `Enter`, and a failed or unchanged edit keeps the draft as it was ([external editor rules](docs/user-guide/using-darwin.md#external-editor-ctrlg)). Bare `/editor` (explicit local human, idle TUI only) opens that same editor with a blank text file, never the command or answer context; a changed result returns editable and unsent with the image retained. Arguments, failure or unchanged content preserve the exact draft/cursor/image; image and stash stay out of the file. It never queues or calls the model, tools or network, and peer/wake/expansion/model text cannot open it; headless and dev-REPL refuse locally. `/reply` (no arguments, idle TUI only) instead seeds that same editor with the last completed answer, each line prefixed `> ` and a blank reply area; quotes stay literal and the result also returns unsent. On an empty idle composer, `Esc` `Esc` (the second within 500 ms) opens the `/rewind` chooser — the same thing typing `/rewind` does; a single `Esc` there dismisses a shown suggestion, otherwise does nothing. Model tool calls still pass through the active permission mode; `!` commands are commands you authorize by typing them yourself. Every process darwin spawns — the model's `bash` shells and background jobs, your `!` commands, hook commands and stdio MCP servers — sees `DARWIN=1` in its environment (a `DARWIN` you already exported is left as is), so scripts and hooks can tell they run under an agent.

To be called back when you have switched away, set `"terminalBell": true` (one BEL) and/or `"terminalNotify": true` (one OSC 9 desktop-notification sequence, shown by iTerm2, kitty, Ghostty, WezTerm and foot, silently ignored elsewhere) in `~/.darwin/config.json`; both fire when a permission prompt waits and when a turn completes, and both are off by default. iTerm2 needs "Send escape sequence-generated alerts" enabled; tmux needs `set -g allow-passthrough on`. Details in [Configuration and context](docs/user-guide/configuration.md).

`/review` asks for prioritized, evidence-backed bugs and separate test gaps in staged/unstaged changes and relevant untracked files. An optional focus stays literal text. `/review --commit <40-hex-SHA>` instead asks for the exact commit's parent diff (or the empty tree for a root commit), surrounding code and tests; malformed explicit scopes show local usage, and missing objects must be reported honestly. It asks for no edits or commits unless separately requested, but **does not enforce read-only mode** or change permissions. The built-in now owns `/review`; rename a custom command or skill using that slash name (for example, to `audit`). See [reviewing changes](docs/user-guide/using-darwin.md#reviewing-changes).

For a multi-commit review, first resolve your chosen base to a full 40-hex commit SHA, then use `/review --base <40-hex-SHA>`. The model resolves HEAD at inspection time (the parser does not pin it), reports both actual commit SHAs and their unique merge base, and reviews only committed changes from that merge base to HEAD, with scoped code/tests—not staged, unstaged or untracked edits. Missing objects/unborn HEAD, unrelated histories or multiple merge bases must be reported and stop the review; an empty diff must be stated honestly. The prompt asks for no checkout, fetch, edits or commits. This remains guidance, not enforced read-only mode or guaranteed review correctness. Malformed leading `--base` shows base-specific local usage; `--baseish` remains literal focus.

`/diff` shows tracked unstaged changes (worktree versus index); `/diff --staged` shows the index versus HEAD, including unborn repositories. Untracked and submodule contents are excluded. This idle-only TUI viewer prints one bounded, terminal-safe local notice, never sends a model prompt or shell report, and does not change files or the index. Other arguments show usage; busy invocations refuse instead of queueing. Empty scope is not a clean-tree claim; errors and truncation are explicit. [Bounds and helper-safety limitations](docs/user-guide/using-darwin.md#local-git-diff) differ from the model-driven `/review` and `!git diff`.

For non-interactive use:

```bash
darwin -p "inspect this project"                         # reply on stdout; progress on stderr
darwin -p "inspect this project" --output-format json
darwin -p "inspect this project" --output-format stream-json
```

Read [Using darwin](docs/user-guide/using-darwin.md) for TUI, headless, structured-output, queue, shell, and background-job contracts.

Silent parent model streams fail visibly after 600 seconds without an event, with no automatic retry; thinking events reset the allowance. Permission, tool and retry waits are excluded. Root config `streamIdleTimeoutSeconds` changes it (`0` disables); see [scope and cancellation](docs/user-guide/configuration.md#stream-idle-watchdog).

## Optional cloud memory

AgentCore Memory is default-off and independent of the model provider; existing local project memory is unchanged. It adds gated, parent-only episode/reflection recall, user-confirmed cross-project preferences, and separately enabled **manual preview/send or project-authorized auto upload** of bounded original new-turn tool content, including arbitrary tools/MCP, textual arguments and results. This can include secrets and is **not a confidentiality guarantee**. Memory adoption/upload/deletion controls are user-submitted TUI-only; the standalone cloud-memory CLI is read-only. All assistant prose is omitted from uploads. `/cloud-memory auto` persists consent for this project's new turns only; `/cloud-memory manual` stops unsent automatic work. Defaults: 500 attempts/100 MiB per UTC day, seven-day retention for auto-accepted local bodies, permanent bounded-partition receipts. Root `upload: auto` is not authorization. User-only `discard-legacy` previews a local legacy batch and requires its manifest hash; it never deletes cloud records.

Run **`/setup-agentcore-memory`** in the TUI for guided setup. Darwin reads its bundled guide and first checks existing `~/.darwin/config.json` through the permission gate, then uses offline `darwin doctor`, local `darwin cloud-memory status`, and a bounded SDK read via `darwin cloud-memory preferences`. Healthy existing memory needs no repeat setup, actor question or restart; empty records count as a successful read, not proof of extraction/write access. Only missing/disabled setup needs actor/default questions; failed or blocked checks need targeted repair confirmation, never an automatic reset. Arguments do not authorize changes. Prefer a compatible existing Memory; no uploads or preference adoption are authorized by setup. Runtime reads/writes use the pinned official `@aws-sdk/client-bedrock-agentcore` client, not an AWS CLI executable. Legacy `cliPath` is validated but ignored with a migration notice. The optional `agentcore` infrastructure CLI is separate; importing the existing resource remains deferred because its schema/import mapping cannot preserve custom namespace keys/templates. See the [English guide](docs/user-guide/agentcore-memory.md) for exact templates, config, IAM, `/cloud-memory` commands, privacy limits and opt-in synthetic verification. No live Memory service test was run for this implementation.

## Documentation

- **[User guide](docs/user-guide/README.md):** installation, providers, daily use, configuration, state, safety, extensions, command reference, limitations, and development.
- **[Architecture](docs/architecture/load-bearing-decisions.md):** the contracts implementation changes must preserve.
- **[Research backlog](docs/research/backlog_index.md) and [reports](docs/research/):** evidence and ranked self-evolution directions.
- **[Iteration log](docs/iteration-log.md):** supervised implementation batches and independent acceptance.
- **[Reflections](docs/reflections/):** trajectory-based reviews that can feed the research backlog.

## Status

darwin is experimental and runs commands directly on your machine; it is not a sandbox. The permission gate is the safety boundary for model-issued tool calls. Read [Limitations and development](docs/user-guide/development.md) before relying on it for sensitive or unattended work.

## License

[ISC](https://spdx.org/licenses/ISC.html)
