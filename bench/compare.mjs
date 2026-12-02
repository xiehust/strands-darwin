// Repository-only offline projection of immediate Harbor trial result.json artifacts.
import fs from 'node:fs';
import path from 'node:path';

const MAX_RESULT_BYTES = 4 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const identity = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// Reject symlinks in root components too, not just the final argument. Inputs
// must be quiescent snapshots; this is not a sandbox against concurrent renames.
function jobEntries(argument, side) {
  try {
    const root = path.resolve(argument);
    let current = path.parse(root).root;
    for (const component of root.slice(current.length).split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      if (!fs.lstatSync(current).isDirectory()) throw new Error();
    }
    const entries = fs.readdirSync(root, { withFileTypes: true });
    if (entries.length > MAX_ENTRIES) throw new Error();
    return { root, entries: entries.sort((a, b) => order(a.name, b.name)) };
  } catch {
    throw new Error(`${side}: expected a readable directory without symlink components (at most ${MAX_ENTRIES} entries).`);
  }
}

function readResult(file) {
  let fd;
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return { reason: 'unsafe_link' };
    if (!stat.isFile()) return { reason: 'invalid_result_file' };
    // NOFOLLOW closes the final-component race; NONBLOCK avoids hanging if a
    // regular file is replaced with a FIFO between lstat and open.
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const opened = fs.fstatSync(fd);
    if (!opened.isFile()) return { reason: 'invalid_result_file' };
    if (opened.size > MAX_RESULT_BYTES) return { reason: 'oversized_result' };
    const buffer = Buffer.alloc(MAX_RESULT_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = fs.readSync(fd, buffer, size, buffer.length - size, size);
      if (count === 0) break;
      size += count;
    }
    if (size > MAX_RESULT_BYTES) return { reason: 'oversized_result' };
    // Fatal UTF-8 decoding avoids silently replacing corrupt task identities.
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))) };
  } catch (error) {
    return { reason: error.code === 'ENOENT' ? 'missing_result' : 'invalid_or_unreadable_result' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function readJob(job) {
  const tasks = new Map();
  const artifactExclusions = [];
  for (const entry of job.entries) {
    // Ordinary top-level files (including the aggregate result.json) are ignored.
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const result = entry.isSymbolicLink()
      ? { reason: 'unsafe_link' }
      : readResult(path.join(job.root, entry.name, 'result.json'));
    if (result.reason) {
      artifactExclusions.push({ trial_directory: entry.name, reason: result.reason });
      continue;
    }
    const record = projectEvidence(result.value);
    if (!record) {
      artifactExclusions.push({ trial_directory: entry.name, reason: 'invalid_task_identity' });
      continue;
    }
    const attempts = tasks.get(record.task) ?? [];
    attempts.push(record);
    tasks.set(record.task, attempts);
  }
  return { tasks, artifactExclusions };
}

function projectEvidence(value) {
  if (!object(value) || !identity(value.task_name)) return null;
  const issues = [];
  const agent = object(value.agent_info) ? value.agent_info : {};
  const model = object(agent.model_info) ? agent.model_info : {};
  if (!identity(value.task_checksum)) issues.push('missing_or_invalid_checksum');
  if (!identity(model.name) || (model.provider != null && !identity(model.provider))) {
    issues.push('missing_or_invalid_model');
  }
  // A recorded exception always overrides an otherwise usable reward. Multi-step
  // evidence is deliberately unsupported, not silently folded into one attempt.
  const steps = Array.isArray(value.step_results) ? value.step_results : [];
  if (value.exception_info != null || steps.some((step) => object(step) && step.exception_info != null)) {
    issues.push('evaluation_exception');
  }
  if (value.step_results != null && (!Array.isArray(value.step_results) || steps.length > 0)) {
    issues.push('unsupported_step_results');
  }
  const verifier = value.verifier_result;
  let reward;
  if (verifier == null || (object(verifier) && verifier.rewards == null)) {
    issues.push('missing_reward');
  } else if (!object(verifier) || !object(verifier.rewards)) {
    issues.push('invalid_reward');
  } else if (!Object.hasOwn(verifier.rewards, 'reward')) {
    issues.push('missing_reward');
  } else {
    reward = verifier.rewards.reward;
    if (typeof reward !== 'number' || (reward !== 0 && reward !== 1)) issues.push('nonbinary_reward');
  }
  return {
    task: value.task_name,
    checksum: value.task_checksum,
    model: { name: model.name, provider: model.provider ?? null },
    harness: {
      name: identity(agent.name) ? agent.name : null,
      version: identity(agent.version) ? agent.version : null,
    },
    reward,
    issues,
  };
}

function compare(base, candidate) {
  const paired = [];
  const excluded = [];
  const counts = { '0->1': 0, '1->0': 0, both_pass: 0, both_fail: 0 };
  const names = [...new Set([...base.tasks.keys(), ...candidate.tasks.keys()])].sort(order);
  for (const task of names) {
    const left = base.tasks.get(task) ?? [];
    const right = candidate.tasks.get(task) ?? [];
    const reasons = [];
    for (const [side, attempts] of [['base', left], ['candidate', right]]) {
      if (attempts.length === 0) reasons.push(`${side}:one_sided_task`);
      else if (attempts.length > 1) reasons.push(`${side}:ambiguous_duplicate`);
      else reasons.push(...attempts[0].issues.map((issue) => `${side}:${issue}`));
    }
    if (reasons.length === 0) {
      if (left[0].checksum !== right[0].checksum) reasons.push('pair:checksum_mismatch');
      if (JSON.stringify(left[0].model) !== JSON.stringify(right[0].model)) reasons.push('pair:model_mismatch');
    }
    if (reasons.length > 0) {
      excluded.push({ task, reasons });
      continue;
    }
    const a = left[0];
    const b = right[0];
    const outcome = a.reward !== b.reward ? `${a.reward}->${b.reward}` : a.reward === 1 ? 'both_pass' : 'both_fail';
    counts[outcome] += 1;
    paired.push({
      task, base_reward: a.reward, candidate_reward: b.reward, outcome,
      model: a.model, base_harness: a.harness, candidate_harness: b.harness,
    });
  }
  return {
    orientation: 'BASE_JOB -> CANDIDATE_JOB; 1 = pass, 0 = fail; exclusions are unscored',
    summary: {
      paired_denominator: paired.length,
      counts,
      paired_passes: { base: counts['1->0'] + counts.both_pass, candidate: counts['0->1'] + counts.both_pass },
      excluded_tasks: excluded.length,
      unassigned_artifacts: base.artifactExclusions.length + candidate.artifactExclusions.length,
    },
    paired,
    excluded,
    artifact_exclusions: { base: base.artifactExclusions, candidate: candidate.artifactExclusions },
    limitations: [
      'Only immediate trial result.json artifacts are read; no configs, logs, traces or aggregate job results.',
      'One observed identified attempt per side; absent or unidentifiable artifacts cannot establish intended task coverage or attempt count.',
      'Harness provenance is recorded agent_info name/version, not verified source; null means not recorded. Model identity is exact name plus optional provider (null = not recorded).',
      'Uncontrolled/unverified: harness/Harbor commits, dataset provenance beyond checksum, effort, sampling/seed, token/call/time budgets, environment, network, concurrency and other settings.',
      'Single observations are not causal evidence, statistical significance, harness equivalence or an automatic winner; equal totals can hide opposing flips.',
      'Use completed quiescent job snapshots; symlinks are rejected, but concurrent directory replacement is outside this tool boundary.',
    ],
  };
}

const args = process.argv.slice(2);
if (args.length !== 2 || args.some((argument) => argument.length === 0 || argument.startsWith('-'))) {
  console.error('Usage: node bench/compare.mjs BASE_JOB CANDIDATE_JOB');
  process.exitCode = 2;
} else {
  try {
    const base = jobEntries(args[0], 'BASE_JOB');
    const candidate = jobEntries(args[1], 'CANDIDATE_JOB');
    const report = compare(readJob(base), readJob(candidate));
    // ASCII-only JSON: no raw terminal controls, bidi formatting or line injection
    // from task names, directory names or the explicitly selected identity fields.
    console.log(JSON.stringify(report, null, 2).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`));
  } catch (error) {
    // Never echo filesystem paths, JSON parse diagnostics or exception payloads.
    console.error(error.message.startsWith('BASE_JOB:') || error.message.startsWith('CANDIDATE_JOB:')
      ? error.message : 'Comparison could not read the supplied job snapshots.');
    process.exitCode = 1;
  }
}
