/**
 * Offline SER-066 contracts: darwin owns model-call retry through the SDK's own
 * extension points, with the SDK's schedule, a failure the driver sees at once, and a
 * wait that `cancel()` ends without spending another model call.
 *
 * Scenarios drive the real `AgentRuntime` (or the real `SubagentTool` child recipe)
 * with a scripted `Model`, or the actual OpenAI Responses adapter over localhost
 * HTTP/SSE; no external network or model service calls. The schedule is shortened
 * through the module's test seam only; production keeps the SDK default numbers.
 *
 * What is measured, and why the bounds are what they are:
 * - `FAILURE_TO_EVENT_MS` bounds how late a failed `afterModelCallEvent` may reach the
 *   driver after the fake model threw. The SDK default would deliver it only after the
 *   whole backoff; anything near the backoff (`WAIT_MS`) is the defect this guards.
 * - `CANCEL_SETTLE_MS` bounds how long `send()` may take to settle after `cancel()`
 *   lands inside a `LONG_WAIT_MS` wait; the SDK default would need the full wait.
 * - Calls are counted on the fake model itself, so "no further model call" is a fact
 *   about the provider boundary, not about events.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  Agent,
  ConstantBackoff,
  ContextWindowOverflowError,
  MaxTokensError,
  Message,
  Model,
  ModelError,
  ModelThrottledError,
  TextBlock,
  tool,
  type AgentStreamEvent,
  type BaseModelConfig,
  type ModelStreamEvent,
} from '@strands-agents/sdk';

import { OpenAIModel } from '@strands-agents/sdk/models/openai';
import { z } from 'zod';

import {
  DEFAULT_MODEL_RETRY_BASE_MS,
  DEFAULT_MODEL_RETRY_MAX_ATTEMPTS,
  DEFAULT_MODEL_RETRY_MAX_MS,
  RETRY_REASON_MAX_CODE_POINTS,
  defaultModelRetrySchedule,
  installModelRetry,
  isRetryableModelError,
  retryFailureNotice,
  retryReason,
  setModelRetryScheduleForTest,
  type ModelRetryOutcome,
  type RetryWaitState,
} from '../src/agent/model-retry.js';
import { allowAllBridge, PermissionGate } from '../src/agent/permission.js';
import { AgentRuntime, setRuntimeModelFactoryForTest } from '../src/agent/runtime.js';
import { trajectoryPath } from '../src/agent/session.js';
import { SubagentDispatchRegistry, type SubagentDispatchPhase } from '../src/agents/dispatch-registry.js';
import type { AgentDefinitionRegistry } from '../src/agents/loader.js';
import { SubagentTool, SUBAGENT_TOOL_NAME } from '../src/agents/subagent-tool.js';
import { configPath } from '../src/config.js';
import { readTrajectory } from '../src/trajectory/reader.js';
import type { TurnEndedRecord } from '../src/trajectory/record.js';
import { formatDispatchPhase } from '../src/tui/subagent-format.js';
import { assert, header, ownPrivateHome, report } from './shared.js';

ownPrivateHome('model-retry');

const WAIT_MS = 300;
const LONG_WAIT_MS = 5_000;
const FAILURE_TO_EVENT_MS = 100;
const CANCEL_SETTLE_MS = 500;

type Step = 'throttle' | 'bedrock-throttle' | 'server-error' | 'validation' | 'ok';

const BEDROCK_THROTTLE_MESSAGE = 'Too many requests, please wait before trying again.';
const SERVER_ERROR_MESSAGE = 'The server had an error while processing your request. Sorry about that!';
/** As the Bedrock runtime's OpenAI surface streams it for gpt-6.3-astra (2026-12-15). */
const CAPACITY_MESSAGE = 'Model capacity is unavailable.';
type SseEvent = { type?: string } & Record<string, unknown>;
type ProviderReply = {
  status?: number;
  retryAfter?: string;
  retryAfterMs?: string;
  events?: SseEvent[];
  error?: { code: string; message: string };
};
const serverFailure = (type: 'response.failed' | 'error', code = 'server_error', message = SERVER_ERROR_MESSAGE): ProviderReply => ({
  events: [{ type, ...(type === 'response.failed'
    ? { response: { error: { code, message } } }
    : { code, message }) }],
});
const capacityFailure: ProviderReply = { events: [{ type: 'error', message: CAPACITY_MESSAGE }] };
const responseCreated: SseEvent = { type: 'response.created', response: { id: 'resp_retry' } };
const responseCompleted: SseEvent = { type: 'response.completed', response: {} };
const recoveredReply: ProviderReply = { events: [responseCreated,
  { type: 'response.output_text.delta', delta: 'recovered' }, responseCompleted] };

/** Real localhost HTTP/SSE, official client and SDK adapter; no model service calls. */
async function withResponses<T>(
  script: ProviderReply[],
  body: (model: OpenAIModel, requests: string[], callsAt: number[]) => Promise<T>,
  api: 'responses' | 'chat' = 'responses',
): Promise<T> {
  const requests: string[] = [];
  const callsAt: number[] = [];
  const server = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(Buffer.from(part));
    requests.push(Buffer.concat(parts).toString());
    callsAt.push(Date.now());
    const reply = script[Math.min(requests.length - 1, script.length - 1)]!;
    response.writeHead(reply.status ?? 200, {
      'content-type': reply.events ? 'text/event-stream' : 'application/json',
      ...(reply.retryAfter === undefined ? {} : { 'retry-after': reply.retryAfter }),
      ...(reply.retryAfterMs === undefined ? {} : { 'retry-after-ms': reply.retryAfterMs }),
    });
    response.end(reply.events
      ? reply.events.map(event => `${event.type ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join('')
      : JSON.stringify({ error: reply.error ?? { message: SERVER_ERROR_MESSAGE, code: 'server_error' } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture has no port');
    const model = new OpenAIModel({
      api, modelId: 'fixture.model-retry', apiKey: 'offline',
      clientConfig: { baseURL: `http://127.0.0.1:${address.port}/v1`, maxRetries: 0 },
    });
    return await body(model, requests, callsAt);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

/** Plays one scripted step per model call; the last step repeats when the script runs out. */
class ScriptedModel extends Model<BaseModelConfig> {
  readonly callsAt: number[] = [];
  readonly failedAt: number[] = [];
  readonly thrown: Error[] = [];
  private config: BaseModelConfig = { modelId: 'fake.model-retry', contextWindowLimit: 32_000 };
  constructor(private readonly steps: Step[]) {
    super();
  }
  override updateConfig(config: BaseModelConfig): void {
    this.config = { ...this.config, ...config };
  }
  override getConfig(): BaseModelConfig {
    return this.config;
  }
  override async *stream(): AsyncIterable<ModelStreamEvent> {
    this.callsAt.push(Date.now());
    const step = this.steps.length > 1 ? this.steps.shift()! : this.steps[0]!;
    if (step !== 'ok') {
      const error =
        step === 'throttle'
          ? new ModelThrottledError('Rate exceeded')
          : step === 'server-error'
            ? Object.assign(new Error(SERVER_ERROR_MESSAGE), { code: 'server_error' })
            : Object.assign(new Error(step === 'bedrock-throttle' ? BEDROCK_THROTTLE_MESSAGE : 'Malformed input'), {
                name: step === 'bedrock-throttle' ? 'ThrottlingException' : 'ValidationException',
              });
      this.thrown.push(error);
      this.failedAt.push(Date.now());
      throw error;
    }
    yield { type: 'modelMessageStartEvent', role: 'assistant' };
    yield { type: 'modelContentBlockStartEvent' };
    yield { type: 'modelContentBlockDeltaEvent', delta: { type: 'textDelta', text: 'recovered' } };
    yield { type: 'modelContentBlockStopEvent' };
    yield { type: 'modelMessageStopEvent', stopReason: 'endTurn' };
  }
}

interface Observed {
  /** Receipt time of each failed `afterModelCallEvent`, in order. */
  failuresSeenAt: number[];
  attempts: number[];
  stopReason: string | undefined;
  error: unknown;
  /** `runtime.retryWait()` sampled when each failed event arrived. */
  waitAtFailure: (RetryWaitState | undefined)[];
  /** `runtime.retryWait()` sampled mid-wait by a timer armed at the first failure. */
  waitMidway: RetryWaitState | undefined;
}

async function drive(runtime: AgentRuntime, prompt: string, onEvent?: (event: AgentStreamEvent) => void): Promise<Observed> {
  const observed: Observed = {
    failuresSeenAt: [],
    attempts: [],
    stopReason: undefined,
    error: undefined,
    waitAtFailure: [],
    waitMidway: undefined,
  };
  try {
    for await (const event of runtime.send(prompt)) {
      if (event.type === 'afterModelCallEvent' && event.error !== undefined) {
        observed.failuresSeenAt.push(Date.now());
        observed.attempts.push(event.attemptCount);
        observed.waitAtFailure.push(runtime.retryWait());
        if (observed.failuresSeenAt.length === 1) {
          setTimeout(() => {
            observed.waitMidway = runtime.retryWait();
          }, WAIT_MS / 2);
        }
      }
      if (event.type === 'agentResultEvent') observed.stopReason = event.result.stopReason;
      onEvent?.(event);
    }
  } catch (error) {
    observed.error = error;
  }
  return observed;
}

const root = await mkdtemp(path.join(os.tmpdir(), 'darwin-model-retry-'));
await writeFile(
  configPath(),
  `${JSON.stringify({ provider: 'bedrock', model: 'fake.model-retry', region: 'us-west-2', contextOffload: false })}\n`,
);

async function withRuntime<T>(model: Model, body: (runtime: AgentRuntime) => Promise<T>): Promise<T> {
  setRuntimeModelFactoryForTest(async () => model);
  const runtime = await AgentRuntime.create({
    projectRoot: root,
    session: { kind: 'new' },
    permissionBridge: allowAllBridge,
  });
  try {
    return await body(runtime);
  } finally {
    await runtime.shutdown();
    setRuntimeModelFactoryForTest(undefined);
  }
}

function shortSchedule(maxAttempts: number, delayMs: number): void {
  setModelRetryScheduleForTest(() => ({ maxAttempts, backoff: new ConstantBackoff({ delayMs }) }));
}

/** Live `setTimeout` handles in this process (Node ≥ 17); a leaked wait timer shows up here. */
function activeTimeouts(): number {
  return process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length;
}

try {
  header('model retry — classifier and production defaults (pure)');
  {
    const schedule = defaultModelRetrySchedule();
    assert(
      'the production schedule is the SDK default: 6 attempts, exponential 4 s base / 240 s cap',
      schedule.maxAttempts === 6 &&
        DEFAULT_MODEL_RETRY_MAX_ATTEMPTS === 6 &&
        DEFAULT_MODEL_RETRY_BASE_MS === 4_000 &&
        DEFAULT_MODEL_RETRY_MAX_MS === 240_000 &&
        schedule.backoff.constructor.name === 'ExponentialBackoff',
    );
    const delays = [1, 2, 3, 4, 5].map((attempt) => schedule.backoff.nextDelay({ attempt, elapsedMs: 0 }));
    assert(
      'full jitter: every default delay lies within [0, min(4000·2^(n−1), 240000)]',
      delays.every((delay, index) => delay >= 0 && delay <= Math.min(4_000 * 2 ** index, 240_000)),
    );
    const bedrock = new ModelError(BEDROCK_THROTTLE_MESSAGE, {
      cause: Object.assign(new Error(BEDROCK_THROTTLE_MESSAGE), { name: 'ThrottlingException' }),
    });
    const validation = new ModelError('Malformed input', {
      cause: Object.assign(new Error('Malformed input'), { name: 'ValidationException' }),
    });
    const interruption = new ModelError('Stream ended without completing a message', {
      cause: Object.assign(new Error('x'), { name: 'ThrottlingException' }),
    });
    const partial = new Message({ role: 'assistant', content: [new TextBlock('partial')] });
    assert('ModelThrottledError is retryable', isRetryableModelError(new ModelThrottledError('Rate exceeded')));
    assert('a ModelError caused by an AWS ThrottlingException is retryable', isRetryableModelError(bedrock));
    assert('a ModelError with another cause is not', !isRetryableModelError(validation));
    assert('a ModelError without a cause is not', !isRetryableModelError(new ModelError('opaque')));
    const providerError = (fields: Record<string, unknown>, message = SERVER_ERROR_MESSAGE): ModelError =>
      new ModelError(message, { cause: Object.assign(new Error(message), fields) });
    assert('explicit transient HTTP statuses are retryable',
      [500, 502, 503, 504, 529].every(status => isRetryableModelError(providerError({ status }))));
    assert('a status-less server_error code is retryable', isRetryableModelError(providerError({ code: 'server_error' })));
    assert('documented overload codes are retryable', ['server_is_overloaded', 'service_unavailable']
      .every(code => isRetryableModelError(providerError({ code }))));
    assert('the exact status-less capacity text is retryable when no code is reported',
      [{}, { code: undefined }, { code: null }].every(fields => isRetryableModelError(providerError(fields, CAPACITY_MESSAGE))));
    assert('explicit transient codes remain retryable with the capacity text',
      ['server_error', 'server_is_overloaded', 'service_unavailable']
        .every(code => isRetryableModelError(providerError({ code }, CAPACITY_MESSAGE))));
    assert('permanent, unknown and malformed codes win over the capacity text',
      ['invalid_request_error', 'authentication_error', 'model_capacity_unavailable', '', 42, false]
        .every(code => !isRetryableModelError(providerError({ code }, CAPACITY_MESSAGE))));
    assert('known permanent error types win over capacity text even without a code',
      ['invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error'].every(type =>
        [undefined, null, 'server_error'].every(code => !isRetryableModelError(providerError({ type, code }, CAPACITY_MESSAGE)))));
    assert('a known permanent type also wins over inferred SDK throttling without an HTTP status',
      !isRetryableModelError(new ModelThrottledError(CAPACITY_MESSAGE, {
        cause: Object.assign(new Error(CAPACITY_MESSAGE), { type: 'invalid_request_error', code: 'rate_limit_exceeded' }),
      })));
    assert('capacity text is never matched loosely or over a concrete HTTP status',
      !isRetryableModelError(providerError({}, `${CAPACITY_MESSAGE} Retry later.`)) &&
      !isRetryableModelError(providerError({}, CAPACITY_MESSAGE.toLowerCase())) &&
      !isRetryableModelError(providerError({ status: 400 }, CAPACITY_MESSAGE)));
    assert('permanent HTTP errors win over misleading server_error prose/code',
      [400, 401, 403, 404, 422, 501, 505].every(status => !isRetryableModelError(providerError({ status, code: 'server_error' }))));
    assert('permanent HTTP statuses also win over SDK throttle classification',
      [400, 401, 403, 404, 422].every(status => !isRetryableModelError(new ModelThrottledError(CAPACITY_MESSAGE, {
        cause: Object.assign(new Error(CAPACITY_MESSAGE), { status, code: 'rate_limit_exceeded' }),
      }))));
    assert('HTTP 429 stays retryable when the SDK classifies it as throttling',
      isRetryableModelError(new ModelThrottledError(CAPACITY_MESSAGE, {
        cause: Object.assign(new Error(CAPACITY_MESSAGE), { status: 429, code: 'rate_limit_exceeded' }),
      })));
    assert('message-only, malformed status, transport and unknown codes are not retryable',
      !isRetryableModelError(new ModelError(SERVER_ERROR_MESSAGE)) &&
      [{}, { status: '503', code: 'server_error' }, { code: 'ECONNRESET' }, { code: 'invalid_request_error' }]
        .every(fields => !isRetryableModelError(providerError(fields))));
    assert('server_error metadata never steals exact interruption/overflow/max-token handling',
      !isRetryableModelError(providerError({ code: 'server_error' }, 'Stream ended without completing a message')) &&
      !isRetryableModelError(Object.assign(new ContextWindowOverflowError('too long'), { cause: Object.assign(new Error('x'), { status: 500 }) })) &&
      !isRetryableModelError(Object.assign(new MaxTokensError('cut', partial), { cause: Object.assign(new Error('x'), { code: 'server_error' }) })));
    assert(
      'overflow, max-tokens and the stream-interruption text are never retryable, whatever the cause',
      !isRetryableModelError(new ContextWindowOverflowError('too long')) &&
        !isRetryableModelError(new MaxTokensError('cut', partial)) &&
        !isRetryableModelError(interruption),
    );
    assert('plain errors and non-errors are not retryable', !isRetryableModelError(new Error('x')) && !isRetryableModelError('x'));
    assert(
      'reason names the throttle class and message',
      retryReason(new ModelThrottledError('Rate exceeded')) === 'ModelThrottledError: Rate exceeded' &&
        retryReason(bedrock) === `ThrottlingException: ${BEDROCK_THROTTLE_MESSAGE}`,
    );
    const long = retryReason(new ModelThrottledError('é'.repeat(RETRY_REASON_MAX_CODE_POINTS + 50)));
    assert(
      `reason is bounded at ${RETRY_REASON_MAX_CODE_POINTS} code points with an ellipsis`,
      Array.from(long).length === RETRY_REASON_MAX_CODE_POINTS && long.endsWith('…'),
    );
    let threw = false;
    try {
      installModelRetry(new Agent({ model: new ScriptedModel(['ok']), printer: false, retryStrategy: null }), {
        maxAttempts: 0,
        backoff: new ConstantBackoff({ delayMs: 1 }),
      });
    } catch {
      threw = true;
    }
    assert('an invalid maxAttempts is refused at install time', threw);
  }

  header('model retry — (a) throttled twice, succeeds on attempt 3; failures reach the driver before the wait');
  {
    shortSchedule(6, WAIT_MS);
    const model = new ScriptedModel(['throttle', 'throttle', 'ok']);
    const observed = await withRuntime(model, (runtime) => drive(runtime, 'retry me'));
    assert('the turn ends endTurn', observed.stopReason === 'endTurn' && observed.error === undefined);
    assert('exactly three model calls were made', model.callsAt.length === 3);
    assert(
      'the driver saw attempts 1 and 2 fail, in order',
      JSON.stringify(observed.attempts) === '[1,2]' && observed.failuresSeenAt.length === 2,
    );
    const lateness = observed.failuresSeenAt.map((seen, index) => seen - model.failedAt[index]!);
    assert(
      `each failed afterModelCallEvent reached the driver within ${FAILURE_TO_EVENT_MS} ms of the failure (${lateness.join(', ')} ms)`,
      lateness.every((ms) => ms >= 0 && ms < FAILURE_TO_EVENT_MS),
    );
    const gaps = observed.failuresSeenAt.map((seen, index) => model.callsAt[index + 1]! - seen);
    assert(
      `the next attempt started only after the ${WAIT_MS} ms wait (${gaps.join(', ')} ms after the event)`,
      gaps.every((ms) => ms >= WAIT_MS - 15),
    );
    assert(
      'the driver never saw a failed event for the successful attempt',
      !observed.attempts.includes(3),
    );
  }

  header('model retry — (e) the retry-wait state is published before the wait and cleared after the turn');
  {
    shortSchedule(6, WAIT_MS);
    const model = new ScriptedModel(['throttle', 'ok']);
    let afterTurn: RetryWaitState | undefined | 'unread' = 'unread';
    const observed = await withRuntime(model, async (runtime) => {
      const seen = await drive(runtime, 'state me');
      afterTurn = runtime.retryWait();
      return seen;
    });
    const atFailure = observed.waitAtFailure[0];
    assert(
      'when the failed event arrives, retryWait() already reports the decided wait',
      atFailure !== undefined &&
        atFailure.attempt === 1 &&
        atFailure.maxAttempts === 6 &&
        atFailure.waitMs === WAIT_MS &&
        atFailure.reason === 'ModelThrottledError: Rate exceeded',
    );
    assert(
      'until is the failure time plus the wait, in epoch milliseconds',
      atFailure !== undefined &&
        Math.abs(atFailure.until - (model.failedAt[0]! + WAIT_MS)) < FAILURE_TO_EVENT_MS,
    );
    assert('the state is frozen', atFailure !== undefined && Object.isFrozen(atFailure));
    assert(
      'midway through the wait the same state is still readable',
      observed.waitMidway !== undefined && observed.waitMidway.attempt === 1 && observed.waitMidway.until === atFailure?.until,
    );
    assert('after the turn ends retryWait() is undefined', afterTurn === undefined && observed.stopReason === 'endTurn');
  }

  header('model retry — (c) Bedrock pre-stream ThrottlingException is retried; another cause is not');
  {
    shortSchedule(6, WAIT_MS);
    const model = new ScriptedModel(['bedrock-throttle', 'ok']);
    const observed = await withRuntime(model, (runtime) => drive(runtime, 'bedrock 429'));
    assert(
      'a ModelError wrapping an AWS ThrottlingException is retried and the turn succeeds on attempt 2',
      observed.stopReason === 'endTurn' && model.callsAt.length === 2 && JSON.stringify(observed.attempts) === '[1]',
    );
    assert(
      'the SDK really wrapped the fake provider error as a plain ModelError with the exception as cause',
      observed.waitAtFailure[0]?.reason === `ThrottlingException: ${BEDROCK_THROTTLE_MESSAGE}`,
    );

    const other = new ScriptedModel(['validation', 'ok']);
    let otherOutcome: ModelRetryOutcome | undefined | 'unread' = 'unread';
    const failed = await withRuntime(other, async (runtime) => {
      const seen = await drive(runtime, 'bad input');
      otherOutcome = runtime.retryOutcome();
      return seen;
    });
    assert(
      'a ModelError with a ValidationException cause fails the turn on attempt 1',
      failed.error instanceof ModelError && failed.stopReason === undefined && other.callsAt.length === 1,
    );
    assert(
      'the error reaching send() is the SDK-wrapped ModelError of that attempt, cause intact',
      failed.error instanceof ModelError && failed.error.cause === other.thrown[0] && failed.waitAtFailure[0] === undefined,
    );
    assert(
      'a failure retry played no part in leaves no retry outcome and the plain notice (SER-067)',
      otherOutcome === undefined && retryFailureNotice(otherOutcome, 'Malformed input') === 'turn failed: Malformed input',
    );
  }

  header('model retry — real Responses server failures recover within the same turn');
  for (const failure of [serverFailure('response.failed'), serverFailure('error'), { status: 503 }]) {
    shortSchedule(6, WAIT_MS);
    await withResponses([failure, recoveredReply], async (model, requests, callsAt) => {
      const observed = await withRuntime(model, runtime => drive(runtime, 'recover server error'));
      assert('the real provider error recovers on attempt 2',
        observed.stopReason === 'endTurn' && observed.error === undefined && requests.length === 2);
      assert('the retry resends unchanged history, not another user prompt', requests[0] === requests[1]);
      assert('the wait is published honestly as a server error and honoured',
        observed.waitAtFailure[0]?.kind === 'server-error' &&
        observed.waitAtFailure[0].reason.includes(SERVER_ERROR_MESSAGE) && callsAt[1]! - callsAt[0]! >= WAIT_MS - 15);
    });
  }

  header('model retry — a streamed capacity failure recovers within the same turn');
  for (const failure of [
    { events: [{ type: 'response.failed', response: { error: { message: CAPACITY_MESSAGE } } }] },
    capacityFailure,
    { events: [{ error: { message: CAPACITY_MESSAGE } }] },
    // The installed SDK normalizes falsy Responses codes to absence before classification.
    ...[null, '', false, 0].map(code => ({ events: [{ type: 'error', code, message: CAPACITY_MESSAGE }] })),
    serverFailure('response.failed', 'server_error', CAPACITY_MESSAGE),
    serverFailure('error', 'server_is_overloaded', CAPACITY_MESSAGE),
    serverFailure('error', 'service_unavailable', CAPACITY_MESSAGE),
  ] satisfies ProviderReply[]) {
    shortSchedule(6, WAIT_MS);
    await withResponses([failure, recoveredReply], async (model, requests, callsAt) => {
      const observed = await withRuntime(model, runtime => drive(runtime, 'recover capacity'));
      assert('the streamed capacity/overload failure recovers on attempt 2 against unchanged history',
        observed.stopReason === 'endTurn' && observed.error === undefined && requests.length === 2 &&
        requests[0] === requests[1] && observed.waitAtFailure[0]?.kind === 'server-error');
      assert('capacity recovery honours the published backoff deadline',
        observed.waitAtFailure[0]?.waitMs === WAIT_MS && callsAt[1]! >= observed.waitAtFailure[0].until);
    });
  }

  header('model retry — permanent Responses failures stop immediately');
  for (const failure of [
    { status: 400 }, { status: 401 }, serverFailure('response.failed', 'invalid_request_error'),
    ...[400, 401, 403].map(status => ({ status, error: { code: 'rate_limit_exceeded', message: CAPACITY_MESSAGE } })),
    ...(['response.failed', 'error'] as const).flatMap(type =>
      ['invalid_request_error', 'authentication_error', 'model_capacity_unavailable']
        .map(code => serverFailure(type, code, CAPACITY_MESSAGE))),
    ...['invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error'].flatMap(type =>
      [undefined, null, 'server_error'].map(code => ({ events: [{ error: { type, code, message: CAPACITY_MESSAGE } }] }))),
  ]) {
    await withResponses([failure, recoveredReply], async (model, requests) => {
      const observed = await withRuntime(model, runtime => drive(runtime, 'permanent failure'));
      assert('validation/auth/unknown codes are not retried despite identical server prose',
        observed.error instanceof ModelError && requests.length === 1 && observed.waitAtFailure[0] === undefined);
    });
  }

  header('model retry — real HTTP 429 retains ordinary throttle recovery');
  shortSchedule(6, 10);
  await withResponses([{ status: 429 }, recoveredReply], async (model, requests) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'recover HTTP throttle'));
    assert('HTTP 429 recovers on attempt 2 with the throttle wait kind',
      observed.stopReason === 'endTurn' && requests.length === 2 && observed.waitAtFailure[0]?.kind === 'throttled');
  });

  header('model retry — Chat SSE and HTTP server failures use the same retry boundary');
  const chatRecovered: ProviderReply = { events: [
    { choices: [{ index: 0, delta: { role: 'assistant', content: 'recovered' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
  ] };
  for (const failure of [{ events: [{ error: { code: 'server_error', message: SERVER_ERROR_MESSAGE } }] }, { status: 500 }]) {
    shortSchedule(6, 10);
    await withResponses([failure, chatRecovered], async (model, requests) => {
      const observed = await withRuntime(model, runtime => drive(runtime, 'chat server recovery'));
      assert('Chat nested SSE/HTTP 500 errors recover against unchanged history',
        observed.stopReason === 'endTurn' && requests.length === 2 && requests[0] === requests[1] &&
        observed.waitAtFailure[0]?.kind === 'server-error');
    }, 'chat');
  }

  header('model retry — server exhaustion preserves the last error and trajectory');
  shortSchedule(3, 10);
  await withResponses([serverFailure('response.failed')], async (model, requests) => {
    const sessionId = await withRuntime(model, async runtime => {
      let lastError: Error | undefined;
      const observed = await drive(runtime, 'always server error', event => {
        if (event.type === 'afterModelCallEvent') lastError = event.error;
      });
      assert('server errors stop at the same bounded cap with the last identical error',
        requests.length === 3 && observed.error === lastError &&
        retryFailureNotice(runtime.retryOutcome(), lastError?.message ?? '') === `turn failed after 3 attempts: ${SERVER_ERROR_MESSAGE}`);
      return runtime.info.sessionId;
    });
    // shutdown() settles the asynchronous trajectory append chain before reading it.
    const read = await readTrajectory(trajectoryPath(root, sessionId));
    const ended = read.records.find((record): record is TurnEndedRecord => record.type === 'turnEnded');
    assert('server exhaustion is one failed turn with the original provider message',
      read.records.filter(record => record.type === 'userInput').length === 1 &&
      ended?.failure?.message === SERVER_ERROR_MESSAGE && ended.failure.name === 'ModelError');
  });

  header('model retry — server wait cancellation spends no extra request');
  shortSchedule(6, LONG_WAIT_MS);
  for (const failure of [serverFailure('error'), capacityFailure]) {
    await withResponses([failure, recoveredReply], async (model, requests) => {
      await withRuntime(model, async runtime => {
        let original: Error | undefined;
        let cancelledAt = 0;
        const observed = await drive(runtime, 'cancel server wait', event => {
          if (event.type === 'afterModelCallEvent' && event.error && !original) {
            original = event.error;
            setTimeout(() => { cancelledAt = Date.now(); runtime.cancel(); }, 150);
          }
        });
        assert('cancelling server/capacity backoff is prompt and preserves the original error',
          cancelledAt > 0 && Date.now() - cancelledAt < CANCEL_SETTLE_MS && requests.length === 1 && observed.error === original);
        assert('cancelled server retry names the next attempt and clears the wait',
          runtime.retryOutcome()?.kind === 'cancelled' && runtime.retryWait() === undefined);
      });
    });
  }

  header('model retry — provider Retry-After is honoured or refused above the ceiling');
  shortSchedule(6, 10);
  await withResponses([{ status: 503, retryAfter: '1' }, recoveredReply], async (model, requests, callsAt) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'respect retry-after'));
    assert('HTTP Retry-After is a minimum delay, even when the local backoff is shorter',
      observed.stopReason === 'endTurn' && requests.length === 2 &&
      observed.waitAtFailure[0]?.waitMs === 1000 && callsAt[1]! - callsAt[0]! >= 1000);
  });
  await withResponses([{ status: 503, retryAfterMs: '100', retryAfter: '0' }, recoveredReply], async (model, requests, callsAt) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'respect retry-after-ms'));
    assert('OpenAI Retry-After-Ms takes precedence and is honoured',
      observed.stopReason === 'endTurn' && requests.length === 2 &&
      observed.waitAtFailure[0]?.waitMs === 100 && callsAt[1]! - callsAt[0]! >= 100);
  });
  const retryDate = new Date(Date.now() + 3000).toUTCString();
  await withResponses([{ status: 503, retryAfter: retryDate }, recoveredReply], async (model, requests, callsAt) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'respect retry-after date'));
    assert('HTTP-date Retry-After never calls before the requested deadline',
      observed.stopReason === 'endTurn' && requests.length === 2 && callsAt[1]! >= Date.parse(retryDate));
  });
  await withResponses([{ status: 503, retryAfter: 'invalid' }, recoveredReply], async (model, requests) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'invalid retry-after'));
    assert('malformed Retry-After preserves the ordinary bounded backoff',
      observed.stopReason === 'endTurn' && requests.length === 2 && observed.waitAtFailure[0]?.waitMs === 10);
  });
  await withResponses([{ status: 503, retryAfter: '241' }, recoveredReply], async (model, requests) => {
    const observed = await withRuntime(model, runtime => drive(runtime, 'bounded retry-after'));
    assert('a server wait above 240 s fails without retrying too early or waiting unboundedly',
      requests.length === 1 && observed.error instanceof ModelError && observed.waitAtFailure[0] === undefined);
  });

  header('model retry — completed tools stay completed; failed partial tool calls never execute');
  const callEvents = (id: string): SseEvent[] => [
    { type: 'response.output_item.added', item: { type: 'function_call', id, call_id: id, name: 'count', arguments: '' } },
    { type: 'response.function_call_arguments.done', item_id: id, arguments: '{}' },
  ];
  for (const failure of [serverFailure('response.failed'), capacityFailure]) {
    await withResponses([
      { events: [responseCreated, ...callEvents('completed'), responseCompleted] },
      { events: [responseCreated, { type: 'response.output_text.delta', delta: 'partial failed answer' },
        ...callEvents('failed'), ...failure.events!] },
      recoveredReply,
    ], async (model, requests) => {
      let effects = 0;
      const count = tool({ name: 'count', description: 'Count executions.', inputSchema: z.object({}), callback: () => String(++effects) });
      const agent = new Agent({ model, tools: [count], printer: false, retryStrategy: null });
      installModelRetry(agent, { maxAttempts: 6, backoff: new ConstantBackoff({ delayMs: 10 }) });
      let resultText = '';
      for await (const event of agent.stream('execute once then recover')) {
        if (event.type === 'agentResultEvent') resultText = event.result.toString();
      }
      assert('one completed tool effect, no execution of the failed streamed call', effects === 1 && resultText === 'recovered');
      assert('retry history retains the completed tool result but not failed text/tool/prompt duplication',
        requests.length === 3 && requests[1] === requests[2] && requests[2]!.includes('function_call_output') &&
        !requests[2]!.includes('partial failed answer') && !requests[2]!.includes('"call_id":"failed"') &&
        agent.messages.filter(message => message.role === 'user').length === 2);
    });
  }

  header('model retry — (d) every attempt throttles: exactly maxAttempts calls, original error, failure recorded');
  {
    shortSchedule(3, WAIT_MS);
    const model = new ScriptedModel(['throttle']);
    let sessionId = '';
    let outcome: ModelRetryOutcome | undefined | 'unread' = 'unread';
    let notice = '';
    const observed = await withRuntime(model, async (runtime) => {
      sessionId = runtime.info.sessionId;
      const seen = await drive(runtime, 'always throttled');
      outcome = runtime.retryOutcome();
      notice = retryFailureNotice(runtime.retryOutcome(), (seen.error as Error).message);
      return seen;
    });
    assert('exactly maxAttempts (3) model calls were made', model.callsAt.length === 3);
    assert(
      'send() throws the last attempt\'s own error object',
      observed.error === model.thrown[2] && observed.error instanceof ModelThrottledError,
    );
    assert('the driver saw every failed attempt, including the last', JSON.stringify(observed.attempts) === '[1,2,3]');
    assert('no wait was decided for the last attempt', observed.waitAtFailure[2] === undefined);
    assert(
      'retryOutcome() reports the exhausted budget with the attempts made (SER-067)',
      JSON.stringify(outcome) === JSON.stringify({ kind: 'exhausted', attempts: 3 }),
    );
    assert(
      'the shared failure notice names the attempts before the provider message',
      notice === 'turn failed after 3 attempts: Rate exceeded',
    );
    const read = await readTrajectory(trajectoryPath(root, sessionId));
    const ended = read.records.find((record): record is TurnEndedRecord => record.type === 'turnEnded');
    assert(
      'the trajectory turnEnded carries the failure and no stop reason',
      ended !== undefined &&
        ended.failure?.name === 'ModelThrottledError' &&
        ended.failure.message === 'Rate exceeded' &&
        ended.stopReason === undefined,
    );
    assert(
      'no modelCall record was invented for a failed attempt',
      read.records.every((record) => record.type !== 'modelCall'),
    );
  }

  header('model retry — (b) cancel() during a wait settles promptly with no further model call');
  {
    shortSchedule(6, LONG_WAIT_MS);
    const model = new ScriptedModel(['throttle']);
    let cancelledAt = 0;
    let settledAt = 0;
    let midWait: RetryWaitState | undefined;
    let afterCancel: RetryWaitState | undefined | 'unread' = 'unread';
    let cancelOutcome: ModelRetryOutcome | undefined | 'unread' = 'unread';
    const timeoutsBefore = activeTimeouts();
    const observed = await withRuntime(model, async (runtime) => {
      const seen = await drive(runtime, 'cancel me', (event) => {
        if (event.type === 'afterModelCallEvent' && event.error !== undefined && cancelledAt === 0) {
          setTimeout(() => {
            midWait = runtime.retryWait();
            cancelledAt = Date.now();
            runtime.cancel();
          }, 150);
        }
      });
      settledAt = Date.now();
      afterCancel = runtime.retryWait();
      cancelOutcome = runtime.retryOutcome();
      return seen;
    });
    assert('the cancel landed inside a published wait', midWait !== undefined && midWait.attempt === 1 && midWait.waitMs === LONG_WAIT_MS);
    assert(
      `send() settled within ${CANCEL_SETTLE_MS} ms of cancel() (${settledAt - cancelledAt} ms), not after the ${LONG_WAIT_MS} ms wait`,
      cancelledAt > 0 && settledAt - cancelledAt < CANCEL_SETTLE_MS,
    );
    assert('the fake model recorded no further call after cancel', model.callsAt.length === 1);
    assert(
      'the turn ends with the last attempt\'s own error (the SDK loop settles cancelled only after a provider call)',
      observed.error === model.thrown[0] && observed.stopReason === undefined,
    );
    assert('the retry-wait state is cleared by the cancel', afterCancel === undefined);
    assert(
      'retryOutcome() reports the cancelled wait as the attempt it was leading to (SER-067)',
      JSON.stringify(cancelOutcome) === JSON.stringify({ kind: 'cancelled', attempt: 2, maxAttempts: 6 }),
    );
    assert(
      'the shared failure notice says the wait was cancelled, not a bare turn failed',
      retryFailureNotice(cancelOutcome === 'unread' ? undefined : cancelOutcome, (observed.error as Error).message) ===
        'cancelled during retry wait (attempt 2/6): Rate exceeded',
    );
    assert(
      'the aborted attempt is reported once more and never retried',
      JSON.stringify(observed.attempts) === '[1,2]' && observed.waitAtFailure[1] === undefined,
    );
    const timers = activeTimeouts();
    assert(
      `no wait timer survives the cancel (${timeoutsBefore} live timeouts before, ${timers} after; a leaked one would hold the process ${LONG_WAIT_MS} ms)`,
      timers <= timeoutsBefore,
    );
  }

  header('model retry — a fresh turn after a failed one starts a fresh budget');
  {
    shortSchedule(2, WAIT_MS);
    const model = new ScriptedModel(['throttle', 'throttle', 'throttle', 'ok']);
    const results = await withRuntime(model, async (runtime) => {
      const first = await drive(runtime, 'first');
      const outcomeAfterFirst = runtime.retryOutcome();
      const second = await drive(runtime, 'second');
      const outcomeAfterSecond = runtime.retryOutcome();
      return { first, second, outcomeAfterFirst, outcomeAfterSecond };
    });
    assert(
      'turn 1 fails at the cap (2 calls) and turn 2 retries once more before succeeding (2 calls)',
      results.first.error instanceof ModelThrottledError &&
        results.second.stopReason === 'endTurn' &&
        model.callsAt.length === 4 &&
        JSON.stringify(results.second.attempts) === '[1]',
    );
    assert(
      'the exhausted outcome survives the failed turn and is cleared by the next turn (SER-067)',
      results.outcomeAfterFirst?.kind === 'exhausted' &&
        results.outcomeAfterFirst.attempts === 2 &&
        results.outcomeAfterSecond === undefined,
    );
  }

  header('model retry — (f) a recipe child retries the same way and dispatch cancel is not delayed by its wait');
  {
    const registry: AgentDefinitionRegistry = {
      definitions: [
        { name: 'general', description: 'offline child', systemPrompt: 'offline child', tools: undefined, projectInstructions: true, file: '/tmp/general.md' },
      ],
      problems: [],
    };
    const gate = new PermissionGate({ mode: 'yolo', projectRoot: '/tmp', ask: async () => ({ allowed: true }) });
    const fakeConfig = { model: 'offline', provider: 'bedrock', region: 'us-west-2' } as never;
    const fixture = (models: ScriptedModel[]) => {
      const dispatches = new SubagentDispatchRegistry({ heartbeatIntervalMs: 20 });
      const tool = new SubagentTool({
        registry,
        tools: [],
        intervention: gate,
        projectInstructions: undefined,
        config: fakeConfig,
        createModel: async () => models.shift()!,
        dispatches,
      });
      return { tool, dispatches };
    };
    const host = async (tool: SubagentTool): Promise<Agent> => {
      const agent = new Agent({ model: new ScriptedModel(['ok']), tools: [tool.tool], printer: false, retryStrategy: null });
      await agent.initialize();
      return agent;
    };
    type DirectResult = { status?: string; content?: Array<{ text?: string }> };

    shortSchedule(6, WAIT_MS);
    const childModel = new ScriptedModel(['throttle', 'server-error', 'ok']);
    const ok = fixture([childModel]);
    // Every phase change with its time: the wait must be published as its own closed
    // phase, and `model` must not reappear until the wait has actually elapsed.
    const phases: { phase: SubagentDispatchPhase; at: number; heartbeat: boolean }[] = [];
    ok.dispatches.subscribeProgress((progress) => phases.push({ phase: progress.phase, at: Date.now(), heartbeat: progress.heartbeat }));
    const parent = await host(ok.tool);
    const startedAt = Date.now();
    const result = (await parent.tool[SUBAGENT_TOOL_NAME]!.invoke({ task: 'retry inside' } as never, {
      recordDirectToolCall: false,
    })) as DirectResult;
    const elapsed = Date.now() - startedAt;
    assert(
      'the child retried a throttle and an explicit server_error, then reported',
      result.status === 'success' && childModel.callsAt.length === 3 && (result.content ?? []).some((b) => b.text?.includes('recovered')),
    );
    assert(`the child honoured both waits (${elapsed} ms ≥ ${2 * WAIT_MS} ms)`, elapsed >= 2 * WAIT_MS - 20);
    assert('the child dispatch settled succeeded', ok.dispatches.list().every((entry) => entry.state === 'succeeded'));
    const changes = phases.filter((entry) => !entry.heartbeat);
    const kinds = changes.map((entry) => entry.phase.kind);
    const waits = changes.filter((entry) => entry.phase.kind === 'waiting-on-model');
    assert(
      'the child published waiting-on-model for each wait, naming the attempt about to be made (SER-067)',
      JSON.stringify(waits.map((entry) => entry.phase)) ===
        JSON.stringify([
          { kind: 'waiting-on-model', attempt: 2, maxAttempts: 6 },
          { kind: 'waiting-on-model', attempt: 3, maxAttempts: 6 },
        ]),
    );
    assert(
      'phase order per attempt: model → starting → waiting-on-model → model, ending starting after the answer',
      JSON.stringify(kinds) ===
        JSON.stringify(['model', 'starting', 'waiting-on-model', 'model', 'starting', 'waiting-on-model', 'model', 'starting']),
    );
    const modelAfterWait = waits.map((wait) => changes.find((entry) => entry.at >= wait.at && entry.phase.kind === 'model' && changes.indexOf(entry) > changes.indexOf(wait)));
    assert(
      `the phase returned to model only once each wait had elapsed (${modelAfterWait.map((entry, index) => entry === undefined ? '?' : entry.at - waits[index]!.at).join(', ')} ms)`,
      modelAfterWait.every((entry, index) => entry !== undefined && entry.at - waits[index]!.at >= WAIT_MS - 20),
    );
    assert(
      'heartbeats carry the same closed phases and never the provider reason',
      phases.every((entry) => ['starting', 'model', 'tool', 'waiting-on-model'].includes(entry.phase.kind)) &&
        !JSON.stringify(phases).includes('Rate exceeded') && !JSON.stringify(phases).includes(BEDROCK_THROTTLE_MESSAGE),
    );
    assert(
      'the heartbeat row renders the waiting phase as a bounded fixed text',
      formatDispatchPhase({ kind: 'waiting-on-model', attempt: 3, maxAttempts: 6 }) === 'waiting on model, retry 3/6',
    );

    shortSchedule(6, LONG_WAIT_MS);
    const stuckModel = new ScriptedModel(['throttle']);
    const stuck = fixture([stuckModel]);
    const stuckPhases: SubagentDispatchPhase[] = [];
    stuck.dispatches.subscribeProgress((progress) => { if (!progress.heartbeat) stuckPhases.push(progress.phase); });
    const parent2 = await host(stuck.tool);
    const invocation = parent2.tool[SUBAGENT_TOOL_NAME]!.invoke({ task: 'wait forever' } as never, {
      recordDirectToolCall: false,
    }) as Promise<DirectResult>;
    // Let the child make its one call and enter the wait.
    const deadline = Date.now() + 2_000;
    while (stuckModel.callsAt.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 100));
    const running = stuck.dispatches.list().find((entry) => entry.state === 'running');
    assert(
      'a waiting child\'s live snapshot shows the waiting-on-model phase (what the heartbeat row reads)',
      running?.phase.kind === 'waiting-on-model' && running.phase.attempt === 2 && running.phase.maxAttempts === 6,
    );
    const cancelAt = Date.now();
    const cancelOutcome = running === undefined ? undefined : stuck.dispatches.cancel(running.dispatchId).outcome;
    const settled = await invocation;
    const settleMs = Date.now() - cancelAt;
    assert('the targeted dispatch cancel was accepted while the child waited', cancelOutcome === 'cancelled');
    assert(
      `the dispatch settled within ${CANCEL_SETTLE_MS} ms of the cancel (${settleMs} ms), not after ${LONG_WAIT_MS} ms`,
      settleMs < CANCEL_SETTLE_MS,
    );
    assert('the child model recorded no further call after the cancel', stuckModel.callsAt.length === 1);
    assert(
      'the tool result is an error naming the throttle, and the dispatch is terminal',
      settled.status === 'error' &&
        (settled.content ?? []).some((b) => b.text?.includes('Rate exceeded')) &&
        stuck.dispatches.list().every((entry) => entry.state !== 'running'),
    );
    assert(
      'a cancelled wait leaves the waiting phase for starting, never a model phase in between',
      JSON.stringify(stuckPhases.map((phase) => phase.kind)) === JSON.stringify(['model', 'starting', 'waiting-on-model', 'starting']),
    );
  }
} finally {
  setModelRetryScheduleForTest(undefined);
  setRuntimeModelFactoryForTest(undefined);
  await rm(root, { recursive: true, force: true });
}

report();
