/**
 * Runs every fast suite with a private HOME so global Darwin state cannot leak.
 *
 *   pnpm test                     all suites, a pool of parallel workers
 *   pnpm test --jobs 1            strictly one at a time, output streamed live
 *   pnpm test config rewind       only suites whose file name contains a filter
 *
 * Each suite is still its own process with its own temp HOME. Output of parallel
 * suites is buffered and printed whole when the suite ends, so blocks never
 * interleave. Suites that judge real terminal timing ({@link SERIAL_SUITES}) run
 * after the pool has drained, one at a time with nothing else on the CPU. The
 * first failure stops new launches; suites already running finish and print.
 * A timing table (slowest first) ends every run.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const suites = [
  'verify-bench-compare.ts',
  'verify-collaboration.ts',
  'verify-collaboration-drivers.ts',
  'verify-collaboration-failures.ts',
  'verify-peer-trust.ts',
  'verify-hub-wire.ts',
  '../hub/spike/verify-handlers.ts',
  '../hub/spike/verify-close-order.ts',
  'verify-hub-transport.ts',
  'verify-prompt-editor.ts',
  'verify-prompt-suggestion.ts',
  'verify-prompt-suggestion-pty.ts',
  'verify-session-recap.ts',
  'verify-session-recap-pty.ts',
  'verify-composer-yank.ts',
  'verify-draft-stash.ts',
  'verify-composer-stash.ts',
  'verify-editor-command.ts',
  'verify-editor-command-pty.ts',
  'verify-reply-command.ts',
  'verify-reply-command-pty.ts',
  'verify-external-editor.ts',
  'verify-external-editor-pty.ts',
  'verify-git-diff.ts',
  'verify-git-diff-pty.ts',
  'verify-prompt-completion.ts',
  'verify-live-text.ts',
  'verify-frame-budget.ts',
  'verify-startup-screen.tsx',
  'verify-startup-pty.ts',
  'verify-resize-redraw.ts',
  'verify-working-redraw.ts',
  'verify-react-production-memory.ts',
  'verify-visual-language.tsx',
  'verify-markdown.tsx',
  'verify-path-completion.ts',
  'verify-input-controls.tsx',
  'verify-input-controls-pty.ts',
  'verify-deletion-merge-pty.ts',
  'verify-composer-edges-pty.ts',
  'verify-composer-vertical-pty.ts',
  'verify-prompt-recall.ts',
  'verify-prompt-history-search.ts',
  'verify-rewind-search.ts',
  'verify-search-paste.ts',
  'verify-prompt-queue.ts',
  'verify-prompt-steering.ts',
  'verify-prompt-steering-pty.ts',
  'verify-goal-command.ts',
  'verify-shell-command.ts',
  'verify-stream-into-static.ts',
  'verify-config.ts',
  'verify-bedrock-bearer-token.ts',
  'verify-model-headers-command.ts',
  'verify-update-check.ts',
  'verify-update-command.ts',
  'verify-terminal-bell.ts',
  'verify-terminal-notify.ts',
  'verify-terminal-title.ts',
  'verify-state-layers.ts',
  'verify-headless.ts',
  'verify-headless-structured.ts',
  'verify-cli-args.ts',
  'verify-cli-completion.ts',
  'verify-import-command.ts',
  'verify-npm-patch-format.ts',
  'verify-responses-reasoning.ts',
  'verify-sdk-chat-usage.ts',
  'verify-sdk-stream-compat.ts',
  'verify-background-bash.ts',
  'verify-background-activity.ts',
  'verify-shell-env.ts',
  'verify-task-wake.ts',
  'verify-image-viewer.ts',
  'verify-clipboard-image.ts',
  'verify-runtime-image-input.ts',
  'verify-http-request-tool.ts',
  'verify-web-fetch.ts',
  'verify-task-format.ts',
  'verify-tasks-tail.ts',
  'verify-busy-suffix.ts',
  'verify-context-format.ts',
  'verify-context-skills.ts',
  'verify-context-anchor.ts',
  'verify-cache-miss.ts',
  'verify-context-overflow.ts',
  'verify-background-tool-ui.ts',
  'verify-update-plan.tsx',
  'verify-context-offload.ts',
  'verify-permission-presentation.ts',
  'verify-permission-rule-preview.tsx',
  'verify-edit-diff.ts',
  'verify-file-editor.ts',
  'verify-file-editor-serial.ts',
  'verify-permission-modes.ts',
  'verify-permission-mode-switch.ts',
  'verify-permissions-command.ts',
  'verify-permissions-test.ts',
  'verify-deny-rules.ts',
  'verify-permission-audit.ts',
  'verify-tool-hooks.ts',
  'verify-codex-hooks.ts',
  'verify-retry-guard.ts',
  'verify-lifecycle-hooks.ts',
  'verify-mcp-config.ts',
  'verify-codegraph-preflight.ts',
  'verify-web-search-empty-results.ts',
  'verify-mcp-command.ts',
  'verify-mcp-prompts.ts',
  'verify-mcp-prompts-pty.ts',
  'verify-mcp-oauth.ts',
  'verify-session-label.ts',
  'verify-rename-pty.ts',
  'verify-status-command.ts',
  'verify-help-command.ts',
  'verify-copy-command.ts',
  'verify-skills.ts',
  'verify-setup-agentcore-memory.ts',
  'verify-setup-recovery.ts',
  'verify-self-reflection.ts',
  'verify-agent-skills.ts',
  'verify-custom-commands.ts',
  'verify-workflow-command.ts',
  'verify-init-command.ts',
  'verify-review-command.ts',
  'verify-review-drivers.ts',
  'verify-subagents.ts',
  'verify-subagent-limit.ts',
  'verify-report-projection.ts',
  'verify-failed-child-text.ts',
  'verify-child-result-text.ts',
  'verify-continuable-children.ts',
  'verify-subagent-continuation.ts',
  'verify-background-delegation.ts',
  'verify-workflow-scopes.ts',
  'verify-subagent-heartbeats.ts',
  'verify-workflow-tool.ts',
  'verify-subagent-format.ts',
  'verify-agents-md.ts',
  'verify-instructions-limit.ts',
  'verify-system-prompt.ts',
  'verify-working-context.ts',
  'verify-prompt-cache.ts',
  'verify-usage.ts',
  'verify-usage-resume.ts',
  'verify-cost.ts',
  'verify-model-prices.ts',
  'verify-model-shares.ts',
  'verify-trajectory-cost.ts',
  'verify-call-stats.ts',
  'verify-compact.ts',
  'verify-trajectory.ts',
  'verify-memory.ts',
  'verify-memory-tools.ts',
  'verify-agentcore-memory.ts',
  'verify-agentcore-upload.ts',
  'verify-cloud-memory-partitions.ts',
  'verify-cloud-memory-auto.ts',
  'verify-cloud-memory-acceptance.ts',
  'verify-cloud-memory-integrity.ts',
  'verify-cloud-memory-lifecycle.ts',
  'verify-cloud-memory-storage.ts',
  'verify-memory-command.ts',
  'verify-memory-validation.ts',
  'verify-resume-recap.ts',
  'verify-stream-resumption.ts',
  'verify-stream-idle.ts',

  'verify-export-command.ts',
  'verify-sessions-command.ts',
  'verify-sessions-tui.ts',
  'verify-sessions-pty.ts',
  'verify-symlinked-home.ts',
  'verify-session-lease.ts',
  'verify-list-agents.ts',
  'verify-list-agents-pty.ts',
  'verify-doctor-command.ts',
  'verify-workspace-trust.ts',
  'verify-clear-session.ts',
  'verify-rewind.ts',
  'verify-rewind-history.ts',
  'verify-tangent.ts',
  'verify-diagnostics.ts',
  'verify-max-tokens-recovery.ts',
  'verify-model-retry.ts',
  'verify-model-call-budget.ts',
  'verify-thinking.ts',
  'verify-model-command.ts',
  'verify-rsi.ts',
] as const;

/**
 * Suites whose verdict depends on wall-clock timing under a real pty or real
 * process teardown: CPU contention from neighbours turns their waits into
 * false failures, so they never share the machine with the pool.
 */
const SERIAL_SUITES = new Set<string>([
  ...suites.filter((suite) => suite.endsWith('-pty.ts')),
  'verify-model-headers-command.ts',
]);

const SLOWEST_SHOWN = 15;

function usage(problem: string): never {
  process.stderr.write(`run-tests: ${problem}\nusage: pnpm test [--jobs N] [filter ...]\n`);
  process.exit(2);
}

function parseArgs(argv: readonly string[]): { jobs: number; filters: string[] } {
  let jobs = Math.max(1, Math.min(6, os.availableParallelism() - 2));
  const filters: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const inline = arg.startsWith('--jobs=') ? arg.slice('--jobs='.length) : undefined;
    if (arg === '--jobs' || arg === '-j' || inline !== undefined) {
      const value = inline ?? argv[++i];
      if (value === undefined || !/^[1-9][0-9]*$/.test(value)) usage(`--jobs needs a positive integer, got ${JSON.stringify(value ?? '')}`);
      jobs = Number(value);
    } else if (arg.startsWith('-')) {
      usage(`unknown option ${arg}`);
    } else {
      filters.push(arg);
    }
  }
  return { jobs, filters };
}

interface Outcome {
  readonly suite: string;
  readonly status: number;
  readonly seconds: number;
}

const ROOT = path.resolve(import.meta.dirname, '..');

/** One suite in its own process and temp HOME; `live` streams, otherwise output is returned whole. */
function runSuite(suite: string, live: boolean): Promise<Outcome & { output: Buffer }> {
  const home = mkdtempSync(path.join(os.tmpdir(), 'darwin-test-home-'));
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(import.meta.dirname, suite)], {
      cwd: ROOT,
      // The private HOME means no suite finds a price cache, so every real-runtime
      // suite would otherwise start the background LiteLLM download: keep the fast
      // suites off the network (the pricing suite injects its own fetch stub).
      env: { ...process.env, HOME: home, DARWIN_MODEL_PRICES_FETCH: 'off' },
      stdio: live ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', (error) => {
      rmSync(home, { recursive: true, force: true });
      reject(error);
    });
    child.on('close', (code, signal) => {
      rmSync(home, { recursive: true, force: true });
      resolve({
        suite,
        status: code ?? (signal === null ? 1 : 128 + (os.constants.signals[signal] ?? 0)),
        seconds: (performance.now() - started) / 1000,
        output: Buffer.concat(chunks),
      });
    });
  });
}

function banner(outcome: Outcome): string {
  const verdict = outcome.status === 0 ? 'ok' : `FAILED (exit ${outcome.status})`;
  return `\n[run-tests] ${outcome.suite} — ${verdict} in ${outcome.seconds.toFixed(1)}s\n`;
}

const { jobs, filters } = parseArgs(process.argv.slice(2));
const selected = suites.filter((suite) => filters.length === 0 || filters.some((filter) => suite.includes(filter)));
if (selected.length === 0) usage(`no suite matches ${filters.map((f) => JSON.stringify(f)).join(', ')}`);

const pooled = jobs === 1 ? [] : selected.filter((suite) => !SERIAL_SUITES.has(suite));
const serial = jobs === 1 ? [...selected] : selected.filter((suite) => SERIAL_SUITES.has(suite));
const outcomes: Outcome[] = [];
let failure: Outcome | undefined;
const wallStarted = performance.now();

process.stdout.write(
  jobs === 1
    ? `[run-tests] ${selected.length} suites, one at a time\n`
    : `[run-tests] ${selected.length} suites: ${pooled.length} on ${Math.min(jobs, pooled.length)} workers, then ${serial.length} serial\n`,
);

async function worker(queue: string[]): Promise<void> {
  for (let suite = queue.shift(); suite !== undefined && failure === undefined; suite = queue.shift()) {
    const outcome = await runSuite(suite, false);
    process.stdout.write(outcome.output);
    process.stdout.write(banner(outcome));
    outcomes.push(outcome);
    if (outcome.status !== 0) failure ??= outcome;
  }
}

const queue = [...pooled];
await Promise.all(Array.from({ length: Math.min(jobs, pooled.length) }, () => worker(queue)));
for (const suite of serial) {
  if (failure !== undefined) break;
  const outcome = await runSuite(suite, true);
  process.stdout.write(banner(outcome));
  outcomes.push(outcome);
  if (outcome.status !== 0) failure = outcome;
}

const wall = (performance.now() - wallStarted) / 1000;
const summed = outcomes.reduce((total, outcome) => total + outcome.seconds, 0);
const slowest = [...outcomes].sort((a, b) => b.seconds - a.seconds).slice(0, SLOWEST_SHOWN);
process.stdout.write(`\n[run-tests] slowest ${slowest.length} of ${outcomes.length}:\n`);
for (const outcome of slowest) {
  process.stdout.write(`  ${outcome.seconds.toFixed(1).padStart(7)}s  ${outcome.suite}${SERIAL_SUITES.has(outcome.suite) ? '  (serial)' : ''}\n`);
}
process.stdout.write(
  `[run-tests] ${outcomes.length}/${selected.length} suites ran, wall ${wall.toFixed(1)}s, summed ${summed.toFixed(1)}s, jobs ${jobs}` +
    (failure === undefined ? ', all passed\n' : `, FIRST FAILURE ${failure.suite} (exit ${failure.status})\n`),
);
if (failure !== undefined) process.exit(failure.status === 0 ? 1 : failure.status);
