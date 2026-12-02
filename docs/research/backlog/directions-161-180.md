# Darwin self-evolution backlog — priorities 161–180

This page is routed by [`backlog_index.md`](../backlog_index.md). Direction records are ordered by ascending **Priority**; edit a record only under the mutation rules in that index.

## SER-121 — Parent-visible subagent reports omit child reasoning blocks

- Status: `done`
- Priority: 161
- Score: 14
- Importance: 4
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 2
- Origin report: [`research_2026-10-10.md`](../research_2026-10-10.md) (run `05:32:26Z`)

### Implementation / acceptance evidence

Accepted 2026-10-10 at `ad96efcd2afe6d7a577b1d128a300fbca0f5adfe`. Child session `session-20261010-080517770`, task `bg-3d8c0618-ccb5-421a-bc35-2cb1a7e38ce2`, exit 0. Host gate `bg-dbac56f0-f70b-49a9-ada1-c501ba909e86`, exit 0: child-result-text 30/0, report-projection 49/0, failed-child-text 43/0, subagents 88/0, workflow 38/0, typecheck, full tests, build, no FAIL lines, clean tree. See `docs/iteration-log.md` Batch 174.

### Notes / blockers / abandonment reason

`SubagentTool` turns a successful child into the parent tool result with `projectChildReport(withRetainedMaxTokensText(result.toString(), …))`. Installed `@strands-agents/sdk@1.18.0` `AgentResult.toString` appends every `reasoningBlock` as a `💭 Reasoning:` section ahead of or beside the answer. That text enters parent context. `docs/architecture/sub-agents.md` (Context and result isolation) and `docs/user-guide/development.md` already name the leak and place the fix in `SubagentTool`: the trajectory must record what the parent actually received, not a second hidden copy.

The failure path already refuses this. `failed-child-text.ts` `textOf` keeps `textBlock` text only. `workflow-tool.ts` `terminusText` does the same. The exception is `withRetainedResult`, which rewrites via `toString()` when max-tokens partials are retained and can therefore fold reasoning into a text block that `terminusText` will later keep.

Build the success report from assistant `textBlock` text plus `citationsBlock` text, in block order, joined the way `toString` joins parts, then run the existing max-tokens retention and `projectChildReport` unchanged. Do not delete or rewrite lines inside `projectChildReport`: its contract is that a clean report is byte-identical and imitation lines are escaped, never removed. A reasoning-only result becomes the same empty string a text-less result already becomes; do not invent a substitute sentence. Apply the same extraction inside `withRetainedResult` so a retained partial cannot reintroduce reasoning. Do not change dispatch records, heartbeats, the failure wrapper, or child transcripts.

Acceptance: a fixture result with a reasoning block and a text block yields only the text at the subagent success seam and at the workflow rewrite seam; citation text is kept; a clean text report is unchanged by `projectChildReport`; reasoning-only is empty. Existing `verify-report-projection`, `verify-failed-child-text` and subagent/workflow suites stay green. `pnpm typecheck`, `pnpm test`, `pnpm build`. Update the subagent architecture sentence and the known-limitation line so they describe the new behavior. No SDK patch and no new dependency.

## SER-122 — Upgrade the pinned Strands SDK to 1.20.0 while preserving Darwin's patched contracts and MCP compatibility

- Status: `done`
- Priority: 162
- Score: 12
- Importance: 5
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 4
- Risk: 4
- Origin report: [`research_2026-10-10.md`](../research_2026-10-10.md) (run `13:46:11Z`)

### Implementation / acceptance evidence

Accepted commit `47eb4bfba683313e551f70ee701218c7bb2a2b78` after Host diff review against `1be7b50ca1e4ac47008b5fd249e2b87d18aa39cc` (only the child commit intervened). Installed/manifest/workspace/lock pin is 1.20.0. Rebased 19-file patch becomes 18: upstream summary conversion and cache-write mapping replace duplicates; SER-101 provenance and other required patches retained. MCP 2.x OAuth issuer, bounded prompt pagination/timeouts and SDK management-get background delivery adapted without changing policy. Host task `bg-58f827b0-9ef0-472b-9e36-c30d48a56db4` exited 0: `pnpm typecheck`, all 167 registered `pnpm test` suites, `pnpm tsx spike/verify-npm-package.ts` (49/0), free TUI `completion` (82/0), `model` (17/0), `mode` (25/0), `clear` (19/0), `mcp` (14/0), `resume` (19/0), `rewind` (9/0), `modelRetry` (8/0), `pnpm build`, `git diff --check`, clean status and built CLI `darwin 0.0.48`. Child `session-20261010-142039103`; supervision Batch 175 in `docs/iteration-log.md`. No live-provider tests; that remains a stated risk.

### Notes / blockers / abandonment reason

User explicitly requested latest SDK. Official [1.20.0 release](https://github.com/strands-agents/harness-sdk/releases/tag/typescript%2Fv1.20.0) published 2026-10-08; npm latest confirmed 2026-10-10. See report S1–S3/R1–R5. Upgrade `patches/@strands-agents__sdk@1.18.0.patch` to the target version with the existing pnpm patch workflow; preserve still-needed fixes and new upstream behavior. Review SER-101 provenance hunks against upstream before porting; do not duplicate a shipped equivalent. SDK MCP client 2.x is a compatibility risk requiring explicit verification. `pnpm build` regenerates `dist/patches/`. Respect `minimumReleaseAge`; wait if held, never bypass. No automatic migration to experimental contextManager, vended subagent/router or Agent.shutdown. Dependency first: SER-123 follows this accepted upgrade. Its private owner casts remain untouched and its premise remains valid. No blocker remains.

## SER-123 — Adopt the SDK public MCP tool owner accessor in CodeGraph and web-search wrappers

- Status: `done`
- Priority: 163
- Score: 12
- Importance: 3
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 2
- Origin report: [`research_2026-10-10.md`](../research_2026-10-10.md) (run `13:46:11Z`)

### Implementation / acceptance evidence

Accepted `26a947bb5237e0be00c3d642a242373d82db2fc1` after diff review against `38ac3d31a22d30d42723d5fa991ea83c3b27a60a` (only this child commit intervened). First implementation failed Host typecheck because SDK 1.20 does not export the McpTool constructor; one focused same-session correction inferred its type from public `McpClient.listTools`, guarded by existing exact-client registry membership, then read the public getter. No deep import or patch. Host second acceptance `bg-e51233eb-ee7c-4210-a325-b7a74c75fa0d` exited 0: CodeGraph suite 25/0, web-search suite 18/0, typecheck, full 167-suite test gate, build, built-wrapper imports, built CLI, diff check and clean tree. Negative controls prove non-MCP lookalike getters unread, foreign owners unchanged, no extra discovery, repeat/refresh stability, parent/child denial and unchanged bytes/events. Child `session-20261010-155414907`; complete tasks/spend recorded in iteration-log Batch 176.

### Notes / blockers / abandonment reason

Depends on accepted SER-122. Upstream [PR #4863](https://github.com/strands-agents/harness-sdk/pull/4863) exposes a read-only getter for the original client without connecting. At research time, `src/mcp/codegraph-preflight.ts` and `src/mcp/web-search-empty-results.ts` used `mcpOwner` with `as unknown as { mcpClient?: unknown }`; this is the exact cast upstream replaced. Preserve existing wrapper behavior, streaming bytes/events, permission gates, parent/child and refresh lifecycle; do not widen server matching or introduce discovery. Follow the two load-bearing architecture sections. No product UX change is intended. Accepted implementation updates those sections only; README and bilingual user guides remain accurate. The pre-existing private server-name map and refresh seam remain version-sensitive, intentionally outside this direction. No blocker remains.

## SER-124 — Add Ctrl+X Ctrl+E as a composer alias for the existing Ctrl+G external editor

- Status: `done`
- Priority: 164
- Score: 10
- Importance: 2
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 2
- Origin report: [`research_2026-10-11.md`](../research_2026-10-11.md) (run `06:17:14Z`)

### Implementation / acceptance evidence

Starting gate: clean source revision `71efa11cc279f45f3b0afe0dab91fec244055416` plus research-only commit `26fa7c166af968d53712d31e7c6ac915cd053521`; Host `pnpm typecheck && pnpm test` passed in `bg-f5ed2fd6-c4c0-4661-a936-8b977e0ec461` (exit 0). Research metadata separately passed `pnpm exec tsx spike/verify-skills.ts` (163/0). No source changed during that gate.

Accepted commit **`3f1e9b0016e3eedf6e3a544ae1dc7ce7c9636c86`** from fresh child **`session-20261011-063935064`**, managed task **`bg-36a662ff-3953-4fd7-ae47-bea2b70c5b55`** (exit 0, fully drained; no correction/retry). The explicit base/result range contains only the child commit. Host independently reviewed all 12 changed files and accepted `bg-c5c031ea-b634-4977-9319-1ea9a28d8ca1` (exit 0): `pnpm typecheck`, full `pnpm test` (167 registered suites, including expanded real-editor pty and input/help/security regressions), `pnpm exec tsx spike/verify-tui.ts completion` (82/0), `pnpm build`, diff check and clean status. Built CLI separately reports 0.0.49. Both README languages, English/Chinese narrative/reference guides, `/help` and existing editor architecture rationale are synchronized. No dependency, SDK patch, permission change or new submission path. Supervision and exact spend are recorded in `docs/iteration-log.md` **Batch 177**. No remaining blocker.

Sources S1 (Claude Code) and S9 (Aider) document the readline editor chord. At `71efa11`, `src/tui/App.tsx` calls `openExternalEditor` only for Ctrl+G; the final key filter ignores Ctrl+X, and bare Ctrl+E moves to row end. Existing behavior and safety contracts are in `docs/architecture/load-bearing-decisions.md` § Ctrl+G external editor and `spike/verify-external-editor{,-pty}.ts`.

Acceptance: a real production-CLI pty must prove separate and combined Ctrl+X/Ctrl+E input invokes exactly the existing callback once, preserves the exact multiline draft, returns edits unsent, and generates no prompt/model request before explicit Enter. Ctrl+X alone is inert; a different intervening key disarms it and behaves normally; repeated Ctrl+X may re-arm. Invalidate on paste, permission/search/compaction ownership, submission/queueing, session replacement and editor handoff; never arm under a higher-priority owner. Retain every Ctrl+G eligibility/failure/privacy bound, including current busy/queue/peer/goal/delegation checks. Bare Ctrl+E remains row-end. No timer or new frame row. Run focused editor/input/help suites, free `tui completion`, `pnpm typecheck`, full `pnpm test`, and Host `pnpm build`; synchronize `/help`, both README/user-guide languages and the existing architecture rationale.

### Notes / blockers / abandonment reason

Modest ergonomic value, exact primary-source and code evidence, and high fit through a shared callback give `2×2+5+5−2−2 = 10`, above the gate without changing ratings. Depends only on shipped SER-113; no new batch dependency. This is not a second editor implementation, shell launcher, quote injector, auto-submit path, new slash command, generalized keybinding system or SDK patch. Host owns research/backlog/log and final push; implementation remains inside one fresh `developer` child session.

## SER-125 — Add a user-only bounded local Git diff viewer without sending changes to the model

- Status: `done`
- Priority: 165
- Score: 10
- Importance: 3
- Architecture fit: 4
- Evidence confidence: 5
- Difficulty: 3
- Risk: 2
- Origin report: [`research_2026-10-11.md`](../research_2026-10-11.md) (run `07:36:52Z`)

### Implementation / acceptance evidence

Accepted `2a8d34caf71147354f302c9369a276c26c443351` after Host inspection of the full 16-file diff against base `e42ec39868ca162ebd664b0d4008dd6333155b65`; no other writer committed in that range. Fresh child `session-20261011-080210438`, managed task `bg-e2d742c8-eb75-47b4-aae3-05ae2b3c2e7f`, exited 0 and was fully drained. Host acceptance `bg-9bd1f8ef-d9c9-4378-a1c6-0757e6ccfbfa` exited 0: `pnpm typecheck`, full `pnpm test` (169 registered suites, including both new real-Git and production-CLI pty suites), `pnpm exec tsx spike/verify-tui.ts completion` (83 passed, zero failed), `pnpm build`, diff/clean checks, and built CLI version 0.0.49. Host verified grammar/scopes, hostile helper sentinels, byte preservation, bounds/failures/cancellation and local-only TUI ownership/privacy through those suites. Both README languages, English/Chinese narrative/reference guides and architecture rationale are synchronized. `docs/iteration-log.md`, Batch 178, holds the supervision/spend record.

Safety refinement: a bounded read-only config preflight conservatively refuses configured clean/process filters and promisor/partial-clone repositories, even unused, because ordinary no-external-diff/textconv switches do not prevent those helpers/fetches. This preserves the requirement rather than bypassing it. Untracked/submodule contents remain excluded; limits are 5 seconds, 64 KiB capture, 200 display lines and 500 code points per line. Concurrent external changes are not an atomic snapshot; verification was on Linux. Child had one existing permission-preview pty exit timeout, then passed that unchanged suite and a full retry; Host acceptance passed once without corrections.

### Notes / blockers / abandonment reason

P2 (Codex) and P7 (Aider) document local diff inspection. At the research baseline, Darwin's canonical command list had no `diff`; `fileEditorDiff` displays tool input, `/review` makes a model turn, and `!git diff` feeds its output into the next prompt. Add TUI-only idle `/diff` (tracked worktree versus index) and `/diff --staged` (index versus HEAD, unborn supported), exact grammar with local usage for all other arguments. Always label scope and exclude/state untracked and submodule contents. One bounded Static notice, no model/tool/trajectory/prompt-history/shell-report effect or workspace/session mutation. Busy refuses locally; preserve modal ownership and cancel/exit/replacement cleanup. Fixed argv/cwd, no shell/pager/color/external diff/textconv/fsmonitor helper/submodule recursion; cap output/time and sanitize terminal controls. Errors and truncation must be honest. Use the report's complete requirements, tests and authorization boundary; do not alter tool-input diffs or `/review`. Score 10 clears the gate; no new-direction dependency. Host owns research/backlog/log and push; implementation must use a fresh developer child.


## SER-126 — Add an explicit base-commit merge-base review scope through the existing pure review prompt

- Status: `done`
- Priority: 166
- Score: 13
- Importance: 3
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 1
- Origin report: [`research_2026-10-13.md`](../research_2026-10-13.md) (run `14:46:08Z`)

### Implementation / acceptance evidence

Accepted `fc7bb821c5b507166576e66dd627bf63cf051d15` (`feat(review): add merge-base prompt scope`) after Host inspection of the explicit 14-file diff from `dd3948124bd7b03479508ebff2b51d0804c7f8b9`; no foreign commits. Fresh child `session-20261013-151220347`, task `bg-c51e8699-bc89-459b-a290-b0df7b99f9f4`, exited 0 and was fully drained. No correction/retry.

Host acceptance task `bg-3f3756c3-e709-4aff-bac4-f53c7bdb6f28` exited 0: `pnpm typecheck`; full `pnpm test`, including `verify-review-command.ts` (283 passed, 0 failed) and `verify-review-drivers.ts` (33 passed, 0 failed); `pnpm exec tsx spike/verify-tui.ts completion` (83 passed, 0 failed); `pnpm build`; diff check, clean-tree check and exact-HEAD check. Built CLI reports 0.0.52. Both READMEs, English/Chinese narrative and reference guides, and architecture review paragraphs are synchronized in the accepted commit. Checks prove parser/prompt/transport/gate contracts, not live model review accuracy. Full supervision receipt and spend: `docs/iteration-log.md`, Batch 179.

### Notes / blockers / abandonment reason

P3 (Codex official CLI review scopes) documents merge-base branch review. `src/commands/review-command.ts::parseReviewCommand` currently recognizes only full-SHA `--commit`; a leading `--base` becomes literal focus on the working-tree prompt. Add `/review --base <40-hex-SHA>` for the unique merge-base-to-HEAD committed diff, without Git execution during expansion. Preserve existing bare/focus/commit bytes and commit-only usage. Malformed base forms return base-specific local usage in every driver before queue/model work; valid forms retain ordinary queue/image ownership and literal trajectory. Prompt names resolved object identities, excludes dirty/untracked changes, handles missing/unrelated/ambiguous/empty scopes honestly, and asks for no fetch/checkout/edit/commit. It remains guidance, not enforced read-only. No new tools, modes, dependencies, config or loop. Full requirements, test matrix, docs and authorization are in the report. Score 13 clears gate 6; no new-direction dependency. Host owns research/backlog/log and push; use a fresh developer child.

## SER-127 — Upgrade the pinned Strands SDK to 1.21.0 while preserving Darwin's patched contracts and runtime defaults

- Status: `done`
- Priority: 167
- Score: 12
- Importance: 5
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 4
- Risk: 4
- Origin report: [`research_2026-10-19.md`](../research_2026-10-19.md) (run `03:29:56Z`)

### Implementation / acceptance evidence

Accepted commits: `2e99b2a2b99301838bb77b9a44f42ccee35ea014` (SDK 1.21.0, required Zod peer range, patch rebase, regression coverage and current docs) and `f4a849b2b0af40c9d9f2e09ba297397061682e30` (live compaction fixture correction). Fresh child `session-20261019-040627597`; managed initial task `bg-489f8da9-ace3-4264-b3ea-3de989024591` and one focused correction `bg-daf99d4d-90f6-412f-bdff-c597b4080348`, both exit 0 and fully drained. Host reviewed explicit base `e31f527ef10209197f441bf31eff043969507844` to both result commits; no intervening writer. Independent comparison proves all 54 hunks/18 patched files retain the same 1,150 added/removed lines.

Host acceptance: `bg-16839289-595b-4045-a4c2-f423f572a8b6` passed `pnpm typecheck`, all 171 fast suites, real-registry `verify-npm-package.ts` (49/0) and build. `bg-7cd5e3cc-0727-4d8d-a8d6-c769d145eca2` passed live Responses reasoning (99/0), `tui bashExit` (3/0), `tui cancelThenContinue` (5/0), and the cancel-exit probe (exit 0). Initial acceptance withheld because live compaction had failed. Separate complete old/new SDK/provider diagnostics showed identical requests and `content_filtered` on the marker-only fixture, but successful 4-to-2 reduction on ordinary content. The correction changes only seed prompts/waits, not production behavior or the compaction success/input-ownership assertions. Host second acceptance `bg-2ea33632-e046-45e8-b900-03cdebab8229` passed corrected live `tui compacting` (5/0), `tui completion` (83/0), typecheck, all 171 fast suites, build, diff check and clean status. No waiver.

README languages, getting-started/development guide languages and architecture synced; reference behavior unchanged. Spend across both worker invocations: input 154, output 44,194, cacheRead 9,935,892, cacheWrite 348,697; exclusive sum 10,328,937, approximate USD 16.5059. Exact receipts and supervision milestones: `docs/iteration-log.md`, Batch 180; origin report outcome. Batch exhausted; no remaining unfinished direction.

### Notes / blockers / abandonment reason

The SDK-path release check found installed/pinned 1.20.0 and newest TypeScript SDK release [typescript/v1.21.0](https://github.com/strands-agents/harness-sdk/releases/tag/typescript%2Fv1.21.0), published 2026-10-14T20:07:44Z (accessed 2026-10-19). This is the batch's first and only accepted direction, not a re-opening of a prior version upgrade.

Update the exact SDK pin, lockfile and `pnpm-workspace.yaml`; rebase `patches/@strands-agents__sdk@1.20.0.patch` onto 1.21.0, retaining every local contract unless proven redundant upstream. The new patch is the source of truth; `pnpm build` regenerates `dist/patches/`. Honor pnpm's `minimumReleaseAge` without bypass. Preserve the current conversation manager, durable session-local offloader/legacy repair, child isolation, permission gate, provider reasoning/usage, shell/file-editor behavior and bounded MCP prompt requests. New SDK stash/model/tool APIs are not authorization to change defaults or broaden child access.

Acceptance: explicit base/result diff and patch inventory; `pnpm typecheck` + every `pnpm test` suite; all load-bearing rows citing the pinned SDK patch (focused checks outside the runner as applicable); `pnpm tsx spike/verify-npm-package.ts` against the registry; post-acceptance `pnpm build`. Record any unexecuted live check rather than claiming it. Keep README languages, relevant guide narrative/reference and architecture accurate. Origin report R1–R4 identifies source symbols, existing tests and scope. Implementation uses a fresh `developer` child; Host independently verifies, logs the session/checks/spend, and alone changes this status to `done`.


## SER-128 — Keep composer Up/Down coherent across batched terminal input by using the current draft and cursor for every move

- Status: `done`
- Priority: 168
- Score: 12
- Importance: 3
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 2
- Origin report: [`research_2026-10-19.md`](../research_2026-10-19.md) (run `09:40:46Z`)

### Implementation / acceptance evidence

Accepted on 2026-10-19 after independent Host verification. Fresh developer child `session-20261019-102344544` implemented `07dca68c47b20328195d7d305e0bc5756cb0bbbd`; one focused same-session correction produced `75415114c2e415bb243d6dff84be53ca945c651f`. The production change derives vertical geometry from the immediate editor value. New registered `spike/verify-composer-vertical-pty.ts` covers exact batched movements, mixed edits, Unicode/wrap affinity, preferred columns, modal ownership and no unintended model calls. Architecture documents the existing immediate-state invariant. Queue and completion fixtures gained synchronization only; existing assertions and production contracts remain intact.

Host initial reproduction at `5f3240f4c5a20fdc368786bf5318c9f0ca08590b` placed `!` after `ccc`, not `bbb`, with no model call. Host acceptance task `bg-b27b4fed-a454-4a0b-8093-8d710a413270` passed the new PTY regression (36/0) but failed completion at `help queue sentinel/`; this was not accepted. After the test-only correction, Host task `bg-1d623469-62a6-43bd-b0b5-9a21bf855cd8` exited 0: `pnpm tsx spike/verify-tui.ts completion` (83/0), `queue` (17/0), `recall` (22/0), `pnpm typecheck`, full `pnpm test` including the new regression, `pnpm build`, `git diff --check`, clean status. TUI scenarios/full gate used `DARWIN_MODEL_PRICES_FETCH=off AWS_EC2_METADATA_DISABLED=true`. Explicit base `85ee628193436af24e2e64b2e65bc8e9ed4ca115` to result history contains only the two child commits. No Host implementation edits. Both README languages and both narrative/reference guide languages remain accurate without changes. Supervision and per-invocation spend are recorded in `docs/iteration-log.md`, section `2026-10-19 — SER-128 batched vertical composer input`.

### Notes / blockers / abandonment reason

Requirement: make each ordinary composer Up/Down use the synchronous current editor value, not `App`'s render-captured `layout`. Reuse `layoutEditor`/`moveVertical`, preserve preferred-column behavior and grapheme/soft-wrap affinity, and keep existing precedence: permission/compaction/search owners, then completion, queue take-back, recall, ordinary movement. No new key, UI row, timer, send/queue behavior, SDK loop, dependency or config surface.

Acceptance: register an offline real-CLI PTY regression with repeated Up and Down in one write and exact insertion witnesses; cover mixed preceding cursor/text changes, multiline plus soft-wrapped Unicode at ordinary/narrow widths, preferred-column retention and no unintended model invocation. Verify neighboring completion/queue/recall/search/permission ownership using new or existing focused checks. Child and Host independently run `pnpm typecheck` + `pnpm test`; Host inspects explicit base/result diffs, reruns the focused reproduction, checks README/guide/architecture accuracy, and runs `pnpm build`. Each requirement gets a test in the child's checklist. Host alone closes status after acceptance and appends the supervision session, commit, checks and spend to `docs/iteration-log.md`.

No dependency on another new direction. Selection score remains 12 ≥ 6. Keep the implementation inside one fresh developer child; no Host implementation patching.

## SER-129 — Suggest one next prompt after a completed turn; Right arrow accepts it into the draft without sending

- Status: `done`
- Priority: 169
- Score: 11
- Importance: 4
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 4
- Risk: 3
- Origin report: [`research_2026-10-19.md`](../research_2026-10-19.md) (run `13:38:13Z`, user-directed `peer`)

### Implementation / acceptance evidence

Accepted commit `2e2aba8b93381b6ab25d504ad811e4c8437566c4` from fresh child `session-20261019-140540374`, task `bg-42564cbf-b779-460c-b6f3-dcf2c3ae6ba9` (exit 0, fully drained), against explicit base `505f7906959fc0645568e945623038b2403af0ed`. Host reviewed the complete source, documentation and test-fixture diffs; no other writer appeared in that commit range. New root `promptSuggestions` defaults true, has an independent false switch, and ordinary Right accepts only fully visible advisory text without sending.

Independent Host acceptance: `bg-0d2f0c86-8cb1-4504-a54c-5a2adc2cdbaf` passed `verify-prompt-suggestion.ts`, `verify-prompt-suggestion-pty.ts`, and free TUI `completion`, `queue`, `goal`, `resume`, `recall`; `bg-afab9ddf-0044-4213-b555-32a0e3804c1b` passed `pnpm typecheck`, full `pnpm test`, `pnpm build`, diff check and clean status. Two additional real current-model smoke calls produced contextual Chinese/English candidates (`bg-a41bc919-dffc-48b0-9210-8751c8ebcca2`); this is not a general quality guarantee. README languages, using-darwin/configuration/reference guide languages and architecture were reviewed in step. The actual supervision receipt and spend are in `docs/iteration-log.md` § 2026-10-19 — SER-129 contextual next-prompt suggestions.

Requirement: in the interactive parent TUI, optionally generate one short natural-language next-prompt candidate after an eligible completed user turn using a bounded, tool-free SDK model call. Keep generation outside the ordinary Agent conversation/loop and use observed, bounded conversation text, never new workspace reads, raw child reasoning or a new tool path. Show the result as a transient, clearly distinct suggestion only when the current composer is empty and unowned. Unmodified Right arrow accepts the displayed candidate into the editable draft but never sends/queues it; ordinary Enter after acceptance remains the only send path. Typing or Escape dismisses it. Modified arrows and ordinary nonempty-draft cursor movement remain unchanged. No automatic acceptance, no startup git-history feature, no shell/slash-control suggestions, no model-selected permissions or config changes.

Acceptance must cover tool-free bounded generation, cancellation/timeout/error/no retry, provider-reported spend with unknown values preserved, disabled-mode zero calls, at most one generation attempt per eligible turn, stale-result rejection after typing/new turn/model or runtime replacement, and priority below permissions/search/completion/queue/peer/goal work. Real offline CLI PTY proves visible candidate → Right-arrow editable draft → Enter send as separate events, and no send from Right alone; typing/Escape dismissal, batched input, Unicode, narrow terminals and no hidden-row acceptance. Resume transcript, trajectory/recall and headless must stay unchanged until actual user submission. Child and Host run focused checks plus `pnpm typecheck`/`pnpm test`; Host inspects explicit commit diffs, runs `pnpm build`, checks both README/guide languages and the relevant architecture contract, and records the supervised acceptance.

### Notes / blockers / abandonment reason

User decision confirmed on 2026-10-19: “默认开启、分别可关闭，并接受额外的后台模型调用. 按 Claude Code 的离开后返回场景触发，而非每轮都总结”. Both features must default on, have independent off switches, and may make additional background model calls. Recap remains away/return-only, not per-response. The prior product-policy blocker is resolved. Use the current session model/provider for the suggestion, not an unrequested provider; verify the exact bounded request design and observable accounting in the worker. Do not substitute canned prompts for context-derived suggestions.

Score 11 ≥ 6 at proposal and selection; no re-rating. Host accepted on the first independent attempt and made no implementation edits. Existing tests that require a bare composer or ordinary-call count use the supported false switch without weakening their assertions; the dedicated suite covers default-on behavior and collaboration drivers still run enabled. AGENTS remains under its existing 32 KiB test ceiling. Optional output can be absent after validation/budget limits or hidden at narrow widths, as documented. SER-130 may now proceed on this accepted, rebuilt revision in a fresh child.

## SER-130 — Show a short away-session recap separately from the unchanged full resume transcript

- Status: `done`
- Priority: 170
- Score: 10
- Importance: 4
- Architecture fit: 4
- Evidence confidence: 5
- Difficulty: 4
- Risk: 3
- Origin report: [`research_2026-10-19.md`](../research_2026-10-19.md) (run `13:38:13Z`, user-directed `peer`)

### Implementation / acceptance evidence

Accepted commit `d656b4b3a8be7aac6e965ac0354b3f0dc62419a2` from fresh child `session-20261019-155752853`, task `bg-8db32296-c493-4a50-9078-3cda70632e6a` (exit 0, fully drained), against explicit base `d90a48e6cb234c812db34533efc7a6d78a12f3d5`. The source adds independent default-on `sessionRecap`, human-only `/recap`, bounded tool-free current-model inference, a focus-filtering stream at Ink's public stdin seam, and away/return state. Full startup replay remains unchanged.

Independent Host acceptance: `bg-392dabc8-0727-42a6-8574-a29608f943d3` passed recap SDK and real-PTY suites (including the actual 180-second delay), both suggestion suites, `verify-resume-recap.ts`, free TUI `resume`/`completion`, collaboration drivers and headless; `bg-99bb2ff6-6e85-4ba1-b6dc-7d9075351a05` passed `pnpm typecheck`, full `pnpm test`, `pnpm build`, diff check and clean status. A real current-model recap smoke call produced an 87-code-point contextual Chinese summary (`bg-c78a3b7c-a51c-459a-91fb-0f993eb0ba60`), not a broad quality benchmark. Host reviewed all source/test/doc changes and exact commit history with no other writer. Both README languages and using/configuration/reference/sessions guide languages were synchronized. Full receipts are in `docs/iteration-log.md` § 2026-10-19 — SER-130 away-session recap.

Requirement: add a separate short, bounded interactive session recap for returning after being away, plus a human-invoked `/recap` path. Proposed peer-matching trigger: at least three completed conversational turns, terminal unfocused, at least three minutes since the last completed turn; prepare in the background and show on return, at most once for the eligible completed-turn generation. Cap recap text at 400 code points. Do not turn this into an every-response summary, automatic compaction, synthetic model turn, workspace scan or replacement for startup history replay. A terminal without reliable focus reporting must not invent an away event; manual recap remains available.

Acceptance: pure eligibility/dedup state with a controlled clock; real terminal focus-event handling, startup/exit cleanup and no escape bytes entering the draft; no automatic model calls while disabled or before eligibility (explicit human `/recap` remains a manual request); bounded no-tool SDK generation with explicit auxiliary spend, cancellation/no retry/stale-result discard; no interference with permission/search/editor/queue/peer/goal ownership; local-only `/recap` provenance that peer messages, wakes and headless cannot activate. Verify draft/image untouched, recap truncation stated, narrow-terminal frame counts, manual error behavior and automatic best-effort failures. Existing `verify-resume-recap.ts` and TUI resume must continue proving the unchanged full startup transcript and byte-zero snapshot/pointer behavior. Child and Host run focused/full gates; Host rebuilds, verifies docs in both languages and appends the real supervision entry before marking done.

### Notes / blockers / abandonment reason

User confirmed on 2026-10-19: “默认开启、分别可关闭，并接受额外的后台模型调用. 按 Claude Code 的离开后返回场景触发，而非每轮都总结”. Automatic recap must default on with its own off switch, independent of `promptSuggestions`; additional auxiliary inference is authorized. Use away/return behavior, never a summary after every response. Disabling automatic recap does not turn an explicit human `/recap` into background work: retain the manual path described by the primary source, with ordinary local provenance and visible cost. Keep the existing no-network resume replay unchanged.

Score 10 ≥ 6. Implemented sequentially after accepted/rebuilt SER-129, with a fresh child and first-attempt independent Host acceptance; no correction, Host implementation edit, dependency or SDK patch. The stdin inventory regression keeps the headless reader's sole caller and inventories the exact new interactive adapter construction. AGENTS stays under its existing 32 KiB assertion. Limitations are explicit: evidence is this interactive visit's last six qualifying text exchanges, not restored history; unsupported focus reporting means no automatic recap, while manual `/recap` remains. Generated claims are labelled unverified and omissions/truncation/spend are stated. The batch is exhausted after this accepted closure.

## SER-131 — Upgrade the pinned Strands SDK to 1.25.0 while preserving Darwin's patched contracts

- Status: `done`
- Priority: 171
- Score: 10
- Importance: 5
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 5
- Risk: 5
- Origin report: [`research_2026-11-16.md`](../research_2026-11-16.md) (run `02:22:24Z`, user-directed `sdk`)

### Implementation / acceptance evidence

Accepted commit **`375765f2586d0625c36ba196da43f3fe41a3f645`** after independent Host acceptance, not the worker report alone. Fresh child `session-20261116-030950379`: initial task `bg-542dc68a-cc50-436f-bfbf-edd57d8465fb` failed on a provider server error; the same-request, explicit-session retry `bg-2a383bc6-4212-40fe-93cf-0a86b5b23ae8` succeeded. Both outputs were fully drained. History from source base `72f310fdaa6ccd8afe041ec7363b59da2969baca` contains only that worker commit. Before delegation, Host passed the clean baseline's focused skills check, typecheck and complete fast gate in `bg-63911ed1-d6bc-4316-8e81-e9ec1fa88ade`.

Host acceptance task **`bg-b40f6985-040e-4748-884e-a4fdd162d077`**, 2026-11-16 04:33:26–05:00:39 UTC, exited 0 after `pnpm install --frozen-lockfile`, `pnpm typecheck`, full `pnpm test`, `pnpm tsx spike/verify-npm-package.ts`, the `completion`, `compacting`, `bashExit` and `cancelThenContinue` TUI scenarios (each `AWS_REGION=us-west-2 pnpm tsx spike/verify-tui.ts <scenario>`), `AWS_REGION=us-west-2 pnpm tsx spike/probe-cancel-exit.ts`, `pnpm build`, built CLI `--version`, and clean diff/status. The diagnostic probe exited naturally with only `FSReqPromise` after cancellation; no universal provider-leak claim. No required check was skipped.

Independent semantic patch comparison confirmed all 54 old hunks accounted for, now 56 across the same 18 files; only Bedrock and Responses adapter added/removed lines differ. The upstream unsigned-Claude filter replaces its local duplicate; provenance guards and both Responses formatting paths remain covered. All 26 changed/new lock snapshots are within the new SDK closure and all 16 removed snapshots within the old closure; only the SDK direct importer changed, package-manager lock segment unchanged, and patch SHA-256 matches the lock. The SDK is installed and pinned to 1.25.0. MCP refresh changes preserve SDK-owned identity/collision handling. Both READMEs, bilingual development/getting-started/reference guides and load-bearing rationale were synchronized; [hunk/checklist receipt](../../architecture/sdk-1.25.0-upgrade.md) records the detailed compatibility evidence. Supervision/spend record: [`docs/iteration-log.md`](../../iteration-log.md), heading `2026-11-16 — SER-131 SDK 1.25.0 upgrade supervision`.

### Notes / blockers / abandonment reason

Upgrade the exact pin to 1.25.0 with a minimal lockfile update and rebase the authoritative `patches/@strands-agents__sdk@1.21.0.patch` onto the new package. `pnpm-workspace.yaml` must point at the new versioned patch, and `pnpm build` regenerates the npm dialect under `dist/patches/`. Compare each hunk against pristine upstream; retire it only when the same contract is demonstrably covered upstream (especially SER-101 reasoning). Preserve SDK-loop reuse, permissions, existing tool names, file-editor safety, foreground/background shell cleanup, durable offload/legacy repair/skill exclusion, prompt/session semantics and current runtime defaults. No unsolicited adoption of new vended tools, context manager, provider-side compaction, shared storage or invocation policy.

Read the origin report's S1–S6/R1–R4 evidence and the applicable AGENTS load-bearing sections. Reverify `pnpm typecheck`, every `pnpm test` suite and every load-bearing row citing the pinned SDK patch, plus frozen installation, real registry packaging, build and patch-dependent PTY/live checks enumerated in the report. Document exact outcomes, not merely child claims. Respect pnpm's effective `minimumReleaseAge`: wait if held, never bypass it. Host must verify a clean green starting revision before marking this record `in-progress` and launching its own fresh developer child. Maximum difficulty/risk ratings reflect upstream offload/stream/model changes, not a reason to stop the iteration.

## SER-132 — User-only /reply opens the last completed answer as quoted editor context and returns edits unsent

- Status: `done`
- Priority: 172
- Score: 11
- Importance: 3
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 3
- Risk: 2
- Origin report: [`research_2026-11-16.md`](../research_2026-11-16.md) (run `09:11:33Z`, rolled `peer`)

### Implementation / acceptance evidence

Accepted `c650317be06326c7d8ef98af85f8ecb5c3f89948` (`feat(tui): compose quoted replies without sending`) from fresh developer child `session-20261116-094329185`, task `bg-6e8c2349-a1f7-413f-8d5f-593db49a99fb` (exit 0, fully drained). Host reviewed the explicit base `74bca1d594a1a4ddc631609eacb765e13b22b043` to result diff: this was the only intervening commit, no foreign writer. Shared editor seed/owner path, completed-answer projection, human-only route and local driver refusals preserve the intended boundaries.

Independent Host task `bg-ed3ad1c7-7768-42f1-b332-498686e3a0bc` (2026-11-16 10:23:47–10:50:20 UTC, exit 0) passed `pnpm typecheck`, full `pnpm test` (182 registered suites, including exact quoting/unsent/privacy/failure/cap/ownership/resume/driver/peer tests and inherited editor checks), `pnpm tsx spike/verify-tui.ts completion` (84 passed, 0 failed), `pnpm build`, `node dist/src/cli.js --version` (0.0.54), diff check and clean tree. Both READMEs, English/zh-CN narrative/reference and existing editor architecture are synchronized in the accepted commit; AGENTS unchanged at 32,638 bytes. No source repair by Host or acceptance correction. The worker's initial full gate failed a PTY fixture interaction and was completed with corrected/remaining suites; the Host gate above was fresh and uninterrupted.

Supervision receipt: [2026-11-16 — SER-132 quoted reply supervision](../../iteration-log.md#2026-11-16--ser-132-quoted-reply-supervision). Score remains 11; batch exhausted after acceptance.

### Notes / blockers / abandonment reason

Source: origin report S8 (https://kiro.dev/docs/cli/chat/responding/) documents point-by-point quoted editor replies; R2–R3 demonstrate Darwin only seeds the exact unsent draft and has no /reply built-in. This is not an external-editor/stash/copy duplicate: those already ship, while automatic previous-answer quoting does not.

Implement idle human TUI `/reply` without arguments through the existing external-editor handoff, using `latestCompletedAnswer(history)` and prefixing every answer line with `> ` plus a blank reply area. Edited quote lines remain literal text. Valid changed output returns to the composer unsent; only subsequent Enter sends normally. Ctrl+G/Ctrl+X Ctrl+E continue exact-draft editing. No answer/invalid args/over-cap quote seed/unsupported driver/editor error are explicit local outcomes; never truncate silently, enqueue or invoke model/tool. Existing editor caps, no-shell argv, scrubbed env, private storage/cleanup, owner/refusal fences, attachment/stash privacy and failure/unchanged exact-state preservation remain authoritative. Headless/dev-REPL reject locally as TUI-only.

Acceptance: requirement-to-check checklist; real-file and local-model PTY evidence for exact quote bytes and last completed answer selection, unsent-until-Enter/no trajectory prompt, image/stash privacy and unchanged/failure/cap/no-answer/args/busy/modal/queue behavior. Canonical reservation, all built-ins visible in completion/help, driver refusals; full `pnpm typecheck`/`pnpm test`, free `verify-tui.ts completion`, Host `pnpm build` and CLI smoke. Synchronize English/zh-CN README, narrative using-darwin and reference, and existing editor architecture/contract surfaces. No dependencies or permission/runtime/history-policy changes. One fresh developer-supervised child; Host independently accepts before closure and appends the supervision record. Score 11 passes proposal/selection gate; no dependencies.

## SER-133 — Human-only /editor opens a blank unsent prompt through the existing external-editor handoff

- Status: `done`
- Priority: 173
- Score: 12
- Importance: 3
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 2
- Risk: 2
- Origin report: [`research_2026-11-17.md`](../research_2026-11-17.md) (run `13:57:37Z`, rolled `peer`)

### Implementation / acceptance evidence

Independently accepted `3b6aa89f57e4cdee628d07d4af6974ab4457ba4f` (`feat(tui): add human-only blank editor composition`) from fresh developer child `session-20261117-142642847`, managed task `bg-256640bb-ecae-4251-914f-85aec514bfe5` (exit 0, fully drained). Explicit base `ed2ebded2032a55420c82bcb509da4001122b6a8` to result contains exactly that child commit and no foreign writer. Host reviewed all source/test/doc changes: blank seed and explicit human provenance reuse the shared handoff; keyboard and quoted-reply seeds stay intact.

Host acceptance `bg-2ce2e550-37a0-4b27-821a-3a065193c3f0`, 2026-11-17 15:07:15–15:35:20 UTC, exit 0: `pnpm typecheck`, full `pnpm test` (185 registered suites, count computed from runner), `pnpm tsx spike/verify-tui.ts completion` (85 passed, 0 failed), `pnpm build`, `node dist/src/cli.js --version` (`darwin 0.0.56`), explicit diff check and clean working tree. New real CLI/editor/local-model checks cover exact blank/Unicode bytes, unsent behavior, cursor/image/stash preservation, failure/caps/config, real owner/delegation/wake boundaries, headless pre-construction and dev-REPL refusal; authenticated peer tests and inherited editor/reply suites passed in that gate.

Both README languages, narrative using-darwin and reference languages, and existing editor/prompt-queue architecture were synchronized and independently reviewed. No further docs sync, dependencies, SDK patch, gate/config change or AGENTS growth. First Host acceptance passed; no correction or Host implementation edit. Supervision/spend receipt: [2026-11-17 — SER-133 blank editor supervision](../../iteration-log.md#2026-11-17--ser-133-blank-editor-supervision). Batch exhausted; Score stays 12.

### Notes / blockers / abandonment reason

Source: origin report S5/S6/S8 (OpenCode V2, kiro-cli and Aider primary docs) expose `/editor` in addition to editor chords. Current evidence R2–R5: `App.openExternalEditor`, `App.submit`, `BUILTIN_COMMAND_NAMES`, the external-editor architecture section and real-PTY checks. Chords and quoted `/reply` already ship; this adds only a discoverable blank-composition command, not another editor.

Requirement: bare `/editor`, no arguments, explicit local human idle TUI only, opens an empty text seed through the existing VISUAL/EDITOR no-shell bounded private-file/Ink handoff. Do not write the literal command or quote answer context. Valid changed text returns to the composer unsent with image retained; a separate Enter sends normally. Failure/unchanged/invalid arguments preserve the original draft/cursor/image. Preserve stash privacy, caps, cleanup, ownership/refusal fences, and exact-draft Ctrl+G/Ctrl+X Ctrl+E plus quoted `/reply`. No queue, model/tool/network call or new authority. Peer/wake/expansion/model text cannot open it; headless/dev-REPL refuse locally before runtime/send.

Acceptance: requirement-to-test checklist, real-file/local-model PTY proof of empty Unicode/multiline unsent round trip, no durable prompt/model call until Enter, failures/unchanged/args/config/busy/modal/queue/peer/delegation and image/stash behavior. Canonical reservation/description, all built-ins offered by completion/help, parser exactness, headless formats/dev-REPL and authenticated peer refusal. Child full typecheck/test gate; Host explicit commit diff review, independent full gate, free TUI completion, build and built CLI smoke. Sync both README and using-darwin/reference languages plus existing editor architecture. One fresh developer child, Host acceptance and iteration-log receipt before closure. No dependencies/SDK patches/gate/policy changes. Score 12 passes proposal and selection without re-rating; no batch dependencies.

## SER-134 — Compare matched binary outcomes from two local Harbor jobs without running a benchmark

- Status: `done`
- Priority: 174
- Score: 13
- Importance: 4
- Architecture fit: 5
- Evidence confidence: 5
- Difficulty: 3
- Risk: 2
- Origin report: [`research_2026-12-02.md`](../research_2026-12-02.md) (run `01:25:32Z`, user-directed `peer`, H4)

### Implementation / acceptance evidence

Accepted `d79a3de` (source) and `81d6c55` (maintainer guide). Host inspected the explicit `83e32d2..d79a3de` diff, then `pnpm typecheck`, uninterrupted `pnpm test` (186 registered suites including real-file comparator cases), and `pnpm build` all exited 0 at the milestone. Independent test: transcribed the historical DeepSWE table into temporary trial files and invoked the public command; 20 paired, 11 both pass, seven both fail, one flip each way, 12 passes per side. This verifies the reader against published outcomes, not the original agents or a quality gain. [Supervision receipt](../../iteration-log.md#2026-12-02--ser-134-local-harbor-comparison).

### Notes / blockers / abandonment reason

Repository-only maintainer command over two explicit local Harbor job directories; read immediate trial `result.json` files, not logs, job configs, solutions or trajectories. Pair single attempts by task name and matching nonempty task checksum and model identity. Report binary wins/losses/ties, matched denominator and exclusions; separate missing, failed evaluation, ambiguous duplicate, mismatched or unsupported evidence from a legitimate zero. Show harness provenance and make clear this does not establish a causal gain or equal settings. No new corpus, scheduler, model/network, new dependency, runtime gate or writes to inputs. Exercise opposing transitions cancelling in the aggregate and invalid/noncomparable inputs using real temporary files. See the [Harbor design](../../architecture/harbor-benchmark-rsi.md) and [DeepSWE task table](../../blog/deepswe-n20-benchmark.md).
