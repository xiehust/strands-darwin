/**
 * SER-134: actual node CLI over private Harbor-shaped job trees. No SDK, model,
 * credentials or network; snapshot all fixture bytes/links before and after.
 * Run: pnpm tsx spike/verify-bench-compare.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI = path.resolve(import.meta.dirname, '../bench/compare.mjs');
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'darwin-bench-compare-'));

type Report = {
  orientation: string;
  summary: {
    paired_denominator: number;
    counts: Record<string, number>;
    paired_passes: { base: number; candidate: number };
    excluded_tasks: number;
    unassigned_artifacts: number;
  };
  paired: Array<{
    task: string; base_reward: number; candidate_reward: number; outcome: string;
    model: { name: string; provider: string | null };
    base_harness: { name: string | null; version: string | null };
    candidate_harness: { name: string | null; version: string | null };
  }>;
  excluded: Array<{ task: string; reasons: string[] }>;
  artifact_exclusions: Record<'base' | 'candidate', Array<{ trial_directory: string; reason: string }>>;
  limitations: string[];
};

const SECRET = 'SECRET_CONFIG_TRACE_EXCEPTION_LOG_DO_NOT_PRINT';
let scenario = 0;
function jobs(): [string, string] {
  const root = path.join(ROOT, String(++scenario));
  const sides = [path.join(root, 'base'), path.join(root, 'candidate')] as [string, string];
  for (const side of sides) fs.mkdirSync(side, { recursive: true });
  return sides;
}
function trial(task: string, reward: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task_name: task, task_checksum: `sha256:${task}`, trial_name: 'not-used-for-pairing',
    agent_info: { name: 'baseline-harness', version: 'base-sha', model_info: { name: 'recorded-model', provider: 'recorded-provider' } },
    verifier_result: { rewards: { reward } }, exception_info: null, step_results: null,
    config: { credential: SECRET, effort: 'uncontrolled' }, agent_result: { trace: SECRET },
    ...overrides,
  };
}
function seed(job: string, directory: string, value: unknown): string {
  const dir = path.join(job, directory);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'result.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}
function snapshot(): string {
  const rows: unknown[] = [];
  function visit(file: string): void {
    const stat = fs.lstatSync(file);
    rows.push([path.relative(ROOT, file), stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs,
      stat.isSymbolicLink() ? fs.readlinkSync(file) : stat.isFile()
        ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null]);
    if (stat.isDirectory()) for (const child of fs.readdirSync(file).sort()) visit(path.join(file, child));
  }
  visit(ROOT);
  return JSON.stringify(rows);
}
function run(args: string[]) {
  const before = snapshot();
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: ROOT },
    encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(snapshot(), before, 'CLI must not change bytes, links, entries, modes or write timestamps');
  assert(!`${result.stdout}${result.stderr}`.includes(SECRET), 'never expose config, trace, exception text or logs');
  assert(!/[^\x09\x0a\x0d\x20-\x7e]/.test(`${result.stdout}${result.stderr}`), 'output must be terminal-safe ASCII JSON/text');
  return result;
}
function successful(args: string[]): { report: Report; text: string } {
  const result = run(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const report = JSON.parse(result.stdout) as Report;
  assert.equal(Object.values(report.summary.counts).reduce((sum, n) => sum + n, 0), report.summary.paired_denominator);
  assert.equal(report.paired.length, report.summary.paired_denominator);
  assert.equal(report.excluded.length, report.summary.excluded_tasks);
  assert.equal(report.artifact_exclusions.base.length + report.artifact_exclusions.candidate.length, report.summary.unassigned_artifacts);
  return { report, text: result.stdout };
}
function excluded(report: Report, task: string, reason: string): void {
  assert(report.excluded.find((row) => row.task === task)?.reasons.includes(reason), `${task}: expected ${reason}`);
  assert(!report.paired.some((row) => row.task === task), `${task}: excluded evidence cannot become a failure`);
}

try {
  {
    const sides = jobs();
    const observations = [
      ['z-loss', 1, 0, '1->0'], ['a-win', 0, 1, '0->1'],
      ['m-pass', 1, 1, 'both_pass'], ['n-fail', 0, 0, 'both_fail'],
    ] as const;
    for (const [index, [task, a, b]] of observations.entries()) {
      seed(sides[0], `base-${index}`, trial(task, a));
      seed(sides[1], `different-directory-${index}`, trial(task, b, {
        agent_info: { name: 'candidate-harness', version: 'candidate-sha', model_info: { name: 'recorded-model', provider: 'recorded-provider' } },
      }));
    }
    const { report, text } = successful(sides);
    assert.deepEqual(report.summary, {
      paired_denominator: 4, counts: { '0->1': 1, '1->0': 1, both_pass: 1, both_fail: 1 },
      paired_passes: { base: 2, candidate: 2 }, excluded_tasks: 0, unassigned_artifacts: 0,
    });
    assert.match(report.orientation, /BASE_JOB -> CANDIDATE_JOB/);
    assert.deepEqual(report.paired.map((row) => row.task), ['a-win', 'm-pass', 'n-fail', 'z-loss']);
    for (const [task, a, b, outcome] of observations) {
      const row = report.paired.find((row) => row.task === task)!;
      assert.deepEqual([row.base_reward, row.candidate_reward, row.outcome], [a, b, outcome]);
      assert.deepEqual(row.base_harness, { name: 'baseline-harness', version: 'base-sha' });
      assert.deepEqual(row.candidate_harness, { name: 'candidate-harness', version: 'candidate-sha' });
      assert.deepEqual(row.model, { name: 'recorded-model', provider: 'recorded-provider' });
    }
    assert.equal(report.paired.reduce((sum, row) => sum + row.base_reward, 0), report.summary.paired_passes.base);
    assert.equal(report.paired.reduce((sum, row) => sum + row.candidate_reward, 0), report.summary.paired_passes.candidate);
    for (const setting of ['Harbor', 'effort', 'sampling/seed', 'budgets', 'environment', 'network', 'concurrency', 'causal']) {
      assert(report.limitations.some((line) => line.includes(setting)), `disclose ${setting}`);
    }
    // A second invocation specifically checks byte determinism, not reconfirmation.
    assert.equal(successful(sides).text, text);
    const reversed = successful([sides[1], sides[0]]).report;
    assert.equal(reversed.paired.find((row) => row.task === 'a-win')?.outcome, '1->0');
    assert.equal(reversed.paired.find((row) => row.task === 'z-loss')?.outcome, '0->1');
    console.log('  transitions: both flips cancel in totals, both ties, orientation, provenance, deterministic counts');
  }

  {
    const sides = jobs();
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['no-verifier', { verifier_result: null }, 'missing_reward'],
      ['no-rewards', { verifier_result: { rewards: null } }, 'missing_reward'],
      ['alternate-metric', { verifier_result: { rewards: { accuracy: 1 } } }, 'missing_reward'],
      ['invalid-verifier', { verifier_result: [] }, 'invalid_reward'],
      ['invalid-rewards', { verifier_result: { rewards: [1] } }, 'invalid_reward'],
      ['exception-with-pass', { exception_info: { exception_type: 'VerifierError', exception_message: SECRET, exception_traceback: SECRET } }, 'evaluation_exception'],
      ['exception-with-zero', { exception_info: { exception_type: 'TimeoutError', exception_message: SECRET }, verifier_result: { rewards: { reward: 0 } } }, 'evaluation_exception'],
      ['step-exception', { step_results: [{ exception_info: { exception_message: SECRET } }] }, 'evaluation_exception'],
      ['multi-step', { step_results: [{ step_name: 'one' }] }, 'unsupported_step_results'],
      ['invalid-steps', { step_results: {} }, 'unsupported_step_results'],
      ['no-checksum', { task_checksum: undefined }, 'missing_or_invalid_checksum'],
      ['empty-checksum', { task_checksum: '' }, 'missing_or_invalid_checksum'],
      ['blank-checksum', { task_checksum: '  ' }, 'missing_or_invalid_checksum'],
      ['checksum-change', { task_checksum: 'different-content' }, 'pair:checksum_mismatch'],
      ['no-model', { agent_info: { name: 'agent', version: 'v' } }, 'missing_or_invalid_model'],
      ['blank-model', { agent_info: { model_info: { name: ' ' } } }, 'missing_or_invalid_model'],
      ['invalid-provider', { agent_info: { model_info: { name: 'recorded-model', provider: '' } } }, 'missing_or_invalid_model'],
      ['model-change', { agent_info: { model_info: { name: 'another-model', provider: 'recorded-provider' } } }, 'pair:model_mismatch'],
      ['provider-change', { agent_info: { model_info: { name: 'recorded-model', provider: 'other-provider' } } }, 'pair:model_mismatch'],
      ['unrecorded-provider', { agent_info: { model_info: { name: 'recorded-model' } } }, 'pair:model_mismatch'],
    ];
    for (const [index, reward] of [0.5, 2, -1, '1', true, null, {}, [1]].entries()) {
      cases.push([`nonbinary-${index}`, { verifier_result: { rewards: { reward } } }, 'nonbinary_reward']);
    }
    for (const [task, changes] of cases) {
      seed(sides[0], task, trial(task, 1));
      seed(sides[1], task, trial(task, 1, changes));
    }
    for (const [side, task] of [[0, 'only-base'], [1, 'only-candidate']] as const) seed(sides[side], task, trial(task, 1));
    for (const side of [0, 1] as const) {
      seed(sides[side], 'duplicate-base', trial('duplicate-base', 1));
      seed(sides[side], 'duplicate-candidate', trial('duplicate-candidate', 1));
    }
    // Even an invalid second attempt must make an otherwise valid pair ambiguous.
    seed(sides[0], 'repeat-invalid', trial('duplicate-base', 'invalid'));
    seed(sides[1], 'repeat-other-checksum', trial('duplicate-candidate', 1, { task_checksum: 'other' }));
    for (const side of sides) {
      seed(side, 'optional-provider', trial('optional-provider', 0, { agent_info: { name: 'a', version: 'v', model_info: { name: 'recorded-model' } } }));
      seed(side, 'missing-harness', trial('missing-harness', 1, { agent_info: { model_info: { name: 'recorded-model' } } }));
    }
    fs.mkdirSync(path.join(sides[0], 'missing-artifact'));
    const malformed = seed(sides[0], 'malformed-task', {});
    fs.writeFileSync(malformed, `{${SECRET}`);
    seed(sides[1], 'malformed-task', trial('malformed-task', 1));
    const { report } = successful(sides);
    for (const [task, , reason] of cases) excluded(report, task, reason.startsWith('pair:') ? reason : `candidate:${reason}`);
    excluded(report, 'only-base', 'candidate:one_sided_task');
    excluded(report, 'only-candidate', 'base:one_sided_task');
    excluded(report, 'duplicate-base', 'base:ambiguous_duplicate');
    excluded(report, 'duplicate-candidate', 'candidate:ambiguous_duplicate');
    excluded(report, 'malformed-task', 'base:one_sided_task');
    assert.deepEqual(report.artifact_exclusions.base, [
      { trial_directory: 'malformed-task', reason: 'invalid_or_unreadable_result' },
      { trial_directory: 'missing-artifact', reason: 'missing_result' },
    ]);
    assert.equal(report.summary.excluded_tasks, cases.length + 5);
    assert.equal(report.summary.paired_denominator, 2);
    assert.deepEqual(report.summary.counts, { '0->1': 0, '1->0': 0, both_pass: 1, both_fail: 1 });
    assert.deepEqual(report.paired.find((row) => row.task === 'missing-harness')?.base_harness, { name: null, version: null });
    assert.equal(report.paired.find((row) => row.task === 'optional-provider')?.model.provider, null);
    console.log('  exclusions: missing/invalid/nonbinary/exceptional rewards, duplicates, one-sided tasks, checksum/model mismatch');
  }

  {
    const sides = jobs();
    const escapedTask = 'task\u001b[2J\nforged-row\u202e\u2028';
    for (const side of sides) {
      seed(side, 'safe', trial(escapedTask, 1, {
        agent_info: { name: 'harness\u001b[31m', version: 'version\nrow', model_info: { name: 'recorded-model' } },
      }));
      fs.writeFileSync(path.join(side, 'result.json'), `{${SECRET}`);
      fs.writeFileSync(path.join(side, 'config.json'), SECRET);
      fs.writeFileSync(path.join(side, 'trial.log'), SECRET);
      const nested = path.join(side, 'safe', 'agent', 'deeper');
      fs.mkdirSync(nested, { recursive: true });
      fs.writeFileSync(path.join(nested, 'result.json'), JSON.stringify(trial('must-not-recurse', 0)));
      fs.writeFileSync(path.join(nested, 'trace.json'), SECRET);
    }
    const invalidShapes: unknown[] = [null, [], 'text', {}, { task_name: '' }, { task_name: ' ' }, { task_name: 42 }, { task_name: 'x'.repeat(1025) }];
    for (const [index, value] of invalidShapes.entries()) seed(sides[0], `invalid-shape-${index}`, value);
    const empty = seed(sides[0], 'empty', {});
    fs.writeFileSync(empty, '');
    const utf8 = seed(sides[0], 'bad-utf8', {});
    fs.writeFileSync(utf8, Buffer.from([0xff, 0xfe]));
    const oversized = seed(sides[0], 'oversized', {});
    fs.writeFileSync(oversized, Buffer.alloc(4 * 1024 * 1024 + 1, 32));
    fs.mkdirSync(path.join(sides[0], 'not-a-file', 'result.json'), { recursive: true });
    const outside = path.join(ROOT, 'outside-job');
    seed(outside, 'trial', trial('must-not-follow', 1));
    fs.symlinkSync(path.join(outside, 'trial'), path.join(sides[0], 'linked-trial'));
    fs.mkdirSync(path.join(sides[0], 'linked-result'));
    fs.symlinkSync(path.join(outside, 'trial', 'result.json'), path.join(sides[0], 'linked-result', 'result.json'));
    fs.symlinkSync(path.join(sides[0], 'safe'), path.join(sides[0], 'internal-link'));
    fs.symlinkSync(path.join(ROOT, 'absent'), path.join(sides[0], 'broken-link'));
    const { report, text } = successful(sides);
    assert.equal(report.summary.paired_denominator, 1);
    assert.equal(report.summary.excluded_tasks, 0);
    assert.deepEqual(report.summary.counts, { '0->1': 0, '1->0': 0, both_pass: 1, both_fail: 0 });
    assert.equal(report.paired[0]!.task, escapedTask, 'escaped identity round-trips exactly');
    assert.equal(report.paired[0]!.base_harness.name, 'harness\u001b[31m');
    assert.match(text, /\\u001b/);
    assert.match(text, /\\u202e/);
    assert(!text.includes('must-not-follow') && !text.includes('must-not-recurse'));
    const artifacts = new Map(report.artifact_exclusions.base.map((row) => [row.trial_directory, row.reason]));
    for (let i = 0; i < invalidShapes.length; i++) assert.equal(artifacts.get(`invalid-shape-${i}`), 'invalid_task_identity');
    for (const name of ['linked-trial', 'linked-result', 'internal-link', 'broken-link']) assert.equal(artifacts.get(name), 'unsafe_link');
    for (const name of ['empty', 'bad-utf8']) assert.equal(artifacts.get(name), 'invalid_or_unreadable_result');
    assert.equal(artifacts.get('oversized'), 'oversized_result');
    assert.equal(artifacts.get('not-a-file'), 'invalid_result_file');
    assert.equal(report.summary.unassigned_artifacts, invalidShapes.length + 8);
    console.log('  boundaries: ignored aggregates/configs/logs/nested results; malformed artifacts, links, safe output, unchanged inputs');
  }
  {
    const sides = jobs();
    const empty = successful(sides).report;
    assert.equal(empty.summary.paired_denominator, 0);
    assert.deepEqual(empty.summary.counts, { '0->1': 0, '1->0': 0, both_pass: 0, both_fail: 0 });
    seed(sides[0], 'exception', trial('exception', 1, { exception_info: { exception_message: SECRET } }));
    seed(sides[1], 'exception', trial('exception', 1));
    const allExcluded = successful(sides).report;
    assert.equal(allExcluded.summary.paired_denominator, 0);
    excluded(allExcluded, 'exception', 'base:evaluation_exception');
    const ordinaryFile = path.join(ROOT, 'not-directory');
    fs.writeFileSync(ordinaryFile, SECRET);
    const link = path.join(ROOT, 'linked-root');
    fs.symlinkSync(path.dirname(sides[0]), link);
    for (const [args, status, prefix] of [
      [[], 2, 'Usage:'], [[sides[0]], 2, 'Usage:'], [[...sides, 'extra'], 2, 'Usage:'],
      [['', sides[1]], 2, 'Usage:'], [['--help', sides[1]], 2, 'Usage:'],
      [[path.join(ROOT, SECRET), sides[1]], 1, 'BASE_JOB:'],
      [[sides[0], ordinaryFile], 1, 'CANDIDATE_JOB:'],
      [[link, sides[1]], 1, 'BASE_JOB:'],
      [[path.join(link, 'base'), sides[1]], 1, 'BASE_JOB:'],
    ] as const) {
      const result = run([...args]);
      assert.equal(result.status, status);
      assert.equal(result.stdout, '');
      assert(result.stderr.startsWith(prefix));
      assert(!result.stderr.includes(ROOT), 'do not echo paths or stack traces');
    }
    console.log('  invalid inputs: argument arity, missing/non-directory/linked roots, empty and all-excluded reports');
  }
  {
    const source = fs.readFileSync(CLI, 'utf8');
    assert.deepEqual([...source.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1]), ['node:fs', 'node:path']);
    assert(!/\b(?:fetch|import\(|require\(|spawn|execSync|writeFile|appendFile|mkdir|unlink)\s*\(/.test(source), 'no network, dynamic loading, processes or writes');
    const sides = jobs();
    for (let i = 0; i <= 10_000; i++) fs.writeFileSync(path.join(sides[0], String(i)), '');
    const result = run(sides);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /BASE_JOB:.*10000 entries/);
    console.log('  resource boundary: oversized root refused; implementation imports only fs/path and has no write/network/process calls');
  }

  console.log('bench compare: all offline real-file CLI checks passed');
} finally {
  fs.rmSync(ROOT, { recursive: true, force: true });
}
