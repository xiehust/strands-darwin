/**
 * Configuration loading and model construction.
 *
 * Switching provider is a config-file change only — nothing else in the codebase
 * names a provider.
 */
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';

import path from 'node:path';

import { DEFAULT_MAX_INSTRUCTIONS_BYTES } from './agent/instructions.js';
import { DEFAULT_STREAM_IDLE_TIMEOUT_SECONDS, MAX_STREAM_IDLE_TIMEOUT_SECONDS, modelStreamMiddleware } from './agent/stream-idle.js';

import { BedrockModel } from '@strands-agents/sdk';
import type { BaseModelConfig, JSONValue, Model } from '@strands-agents/sdk';

import { isValidRule } from './agent/permission-rules.js';
import { BEDROCK_BEARER_TOKEN_ENV, bedrockBearerTokenFor, bedrockBearerTokenRegion } from './bedrock-bearer-token.js';
import { APPROVAL_MODES, isApprovalMode, type ApprovalMode } from './agent/permission.js';
import {
  anthropicCacheConfig,
  bedrockCacheConfig,
  planPromptCache,
  PROMPT_CACHE_TTLS,
  type PromptCacheTtl,
} from './agent/prompt-cache.js';
import {
  claudeThinkingFields,
  DEFAULT_THINKING_EFFORT,
  isThinkingEffort,
  openaiThinkingParams,
  planThinking,
  THINKING_EFFORTS,
  type ThinkingEffort,
  type ThinkingPlan,
} from './agent/thinking.js';
import { decodeCodexHooks, CODEX_HOOK_EVENTS, type CodexHooksConfig } from './hooks/codex-hooks.js';
import type { ToolHookCommand, ToolHookGroup, ToolHooksConfig } from './hooks/tool-hooks.js';
import { darwinDir, hookExtensionRoots, userDarwinDir, userProjectDir, type ExtensionRoot } from './paths.js';
import { passthroughEntryProblem } from './tools/shell-env.js';
import { parseAgentCoreConfig, type AgentCoreConfig } from './agentcore/config.js';
import { readConfigBytes, updateConfigFile } from './config-file.js';
import { effectiveCloudPolicy, parseProjectOverrides, type ProjectOverrides } from './project-overrides.js';
import { createHeadersCommandClient, protectHeadersCommandModel, parseHeadersCommand, headersCommandBaseUrlProblem, type HeadersCommandConfig } from './model-headers-command.js';

/** Raised for malformed or unusable configuration. Always carries a fix hint. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export const PROVIDERS = ['bedrock', 'anthropic', 'openai'] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * Which OpenAI API the `openai` provider speaks. Declared here rather than
 * imported from the SDK's `OpenAIApi`: that module's types pull in the optional
 * `openai` peer dependency, which a Bedrock-only install does not have.
 */
export const OPENAI_API_MODES = ['chat', 'responses'] as const;
export type OpenAIApiMode = (typeof OPENAI_API_MODES)[number];

export interface AppConfig extends ModelFields, SessionFields {
  /**
   * Every model this config offers, in file order, with the enabled one marked —
   * the catalogue `/model` switches between. Always at least one entry: the
   * single-model form describes itself as a lone enabled choice, so the runtime
   * never has to ask which form was used.
   *
   * Neither a model field nor a session field, but derived from the file as a
   * whole, which is why it sits on {@link AppConfig} rather than in either half.
   */
  modelChoices: readonly ModelChoice[];
}

/** One entry of the `models` array, validated and ready to build a model from. */
export interface ModelChoice {
  /** Position in the `models` array; 0 for the single-model form. */
  index: number;
  /** The entry's `name`, falling back to its model id. Used to address it. */
  name: string;
  /** Whether this is the entry in effect. Exactly one choice is enabled. */
  enabled: boolean;
  /** The entry's own model configuration, fully validated. */
  fields: ModelFields;
}

/**
 * The half of {@link AppConfig} that describes one model. In the array form this
 * is exactly what one `models` entry may set; see {@link MODEL_KEYS}.
 */
export interface ModelFields {
  provider: Provider;
  /**
   * Short label for this configuration, for `/model` and the header. Optional;
   * the model id is used when it is absent. Names are compared case-insensitively
   * and must be unique within the file.
   */
  name?: string;
  /**
   * Provider-specific model identifier. For Bedrock this must be a cross-region
   * inference profile (`us.` or `global.` prefix) — a bare `anthropic.*` id is
   * rejected by the service.
   */
  model: string;
  /**
   * Bedrock, and Bedrock Mantle. Falls back to AWS_REGION, then
   * AWS_DEFAULT_REGION, then the region a short-term AWS_BEARER_TOKEN_BEDROCK was
   * minted in, then us-west-2.
   */
  region?: string;
  /** Env var holding the API key, for providers that need one. */
  apiKeyEnv?: string;
  /**
   * Direct Anthropic or OpenAI compatible endpoint. Falls back to the provider's
   * base-URL environment variable, then its client default. Must be an http(s) URL;
   * mutually exclusive with OpenAI's AWS endpoint switches.
   */
  baseUrl?: string;
  /** OpenAI only: bounded user-configured auth-header helper; requires explicit baseUrl. */
  headersCommand?: HeadersCommandConfig;
  /**
   * `openai` provider only: route requests through Amazon Bedrock's
   * OpenAI-compatible "Mantle" endpoint instead of `api.openai.com`, reaching
   * `openai.*` / `xai.*` / `google.gemma-*` models with AWS credentials rather
   * than an API key. The SDK derives the base URL from {@link region} and the
   * model id, and mints a bearer token per request from the standard AWS
   * credential chain — so {@link apiKeyEnv} must not be set alongside it.
   *
   * The model catalog is per-region and does not match Bedrock's own: list it
   * with `pnpm tsx spike/probe-mantle-catalog.ts <region>`.
   */
  bedrockMantle?: boolean;
  /**
   * `openai` provider only: route requests through the OpenAI-compatible surface
   * of Amazon Bedrock's ordinary *runtime* endpoint
   * (`https://bedrock-runtime.{region}.amazonaws.com/openai/v1`) with AWS
   * credentials — the sibling of {@link bedrockMantle} for models Bedrock serves
   * as cross-region inference profiles (`us.openai.*`, `global.openai.*`) rather
   * than in Mantle's per-region catalog. Darwin derives the base URL from
   * {@link region} and mints the same short-term bearer token per request, so
   * {@link apiKeyEnv} must not be set alongside it, and the two Bedrock switches
   * are mutually exclusive. Measured on `global.openai.gpt-6-astra` by
   * `spike/probe-bedrock-runtime-openai.ts`: both `openaiApi` modes work, the
   * Responses `reasoning.effort` ladder is accepted through `max`.
   */
  bedrockRuntime?: boolean;
  /**
   * `openai` provider only: which OpenAI API to speak. `chat` (the default) is
   * Chat Completions; `responses` is the Responses API, which the newest models
   * require — `openai.gpt-5.6-*` on Mantle rejects `/v1/chat/completions`
   * outright. Chosen rather than inferred because the two coexist in one
   * catalog: `openai.gpt-oss-*` is Chat Completions, `openai.gpt-5.6-*` is not.
   *
   * Only the stateless form of `responses` is used: darwin always installs a
   * conversation manager, which the SDK forbids combining with server-managed
   * state.
   */
  openaiApi?: OpenAIApiMode;
  maxTokens: number;
  /**
   * Total context window of the model in tokens, for `/context`, `/status` and the
   * context-pressure advice. Optional: unset, the SDK's built-in per-model table
   * decides (plus darwin's own table for `openai.`-prefixed Mantle ids), and an id
   * neither knows reads `window unknown`. An explicit value always wins over both
   * tables — the SDK never re-resolves a value that was set by hand.
   */
  contextWindowLimit?: number;
  /**
   * Prompt caching, on by default. darwin re-sends a large unchanging prefix every
   * turn (tool schemas, the assembled system prompt, the conversation so far), so
   * the cache-write premium pays for itself almost immediately. Only Claude models
   * can cache; for anything else this is ignored — see `src/agent/prompt-cache.ts`.
   */
  promptCache: boolean;
  /**
   * Lifetime of every cache point: `1h` (darwin's default — a coding session
   * routinely idles past five minutes between turns, and each such gap on a `5m`
   * cache re-writes the whole prefix) or `5m` (the providers' own default; cheaper
   * to write, suits short dense sessions). See `DEFAULT_PROMPT_CACHE_TTL`.
   */
  promptCacheTtl?: PromptCacheTtl;
  /**
   * How hard the model thinks before answering: `low`, `medium`, `high` (the
   * default), `xhigh` or `max`. Claude serves this as *adaptive* thinking — the
   * model decides per request whether to think at all — so a low level is a hint
   * to skip it on easy work, not a hard budget. See `src/agent/thinking.ts`.
   *
   * A level the model cannot serve is clamped rather than sent, so raising this is
   * always safe. On the `openai` provider it becomes a reasoning effort, which
   * only reasoning models accept — a non-reasoning OpenAI model will reject every
   * request, so pair that provider with a reasoning model.
   *
   * Model-scoped on purpose: the levels one model accepts are not the levels
   * another does, so `/effort` persists into the enabled `models` entry.
   */
  thinkingEffort: ThinkingEffort;
  /**
   * Model id for `auto` mode's safety classifier. Optional — each provider has
   * a cheap default. Bedrock ids must be inference profiles, like `model`.
   */
  classifierModel?: string;
  /**
   * Bedrock only: how long one request may go with *no bytes arriving* before it
   * fails with "Stream timed out because of no activity", in milliseconds. An
   * idle timeout, not a total-duration cap — every streamed delta resets it.
   * Unset means {@link DEFAULT_REQUEST_TIMEOUT_MS} (600s).
   */
  requestTimeoutMs?: number;
}

/**
 * The half of {@link AppConfig} that outlives a model switch. These always live
 * at the config root, never inside a `models` entry; see {@link SESSION_KEYS}.
 */
export interface SessionFields {
  /** Fraction of oldest messages summarized on context overflow. */
  summaryRatio: number;
  /** Messages always kept verbatim by the summarizer. */
  preserveRecentMessages: number;
  /**
   * Fraction of the model's context window at which a warning notice fires once.
   * Set to 0 to disable. Default: 0.8.
   */
  contextWarnRatio: number;
  /** Parent model-stream inactivity in seconds; 0 disables. Default: 600. */
  streamIdleTimeoutSeconds?: number;
  /**
   * Offload oversized tool results to session-scoped storage, keeping a preview
   * plus a reference in context. On by default; explicit `false` opts out.
   * See `maxResultTokens`.
   *
   * Storage accumulates by design: offloaded files live under the session's own
   * directory (`~/.darwin/sessions/<project-key>/<session-id>/offload/`) and are
   * never evicted, because a reference held by the conversation must keep
   * resolving across `--resume` and `--session` continuations — a dangling
   * reference is worse than the disk it saves. There is no session GC today;
   * reclaim space by deleting a finished session's two directories under
   * `~/.darwin/sessions/<project-key>/`: `<session-id>/` (background logs and
   * offload files) and `session/<session-id>/` (conversation snapshots).
   */
  contextOffload: boolean;
  /** Token threshold above which a tool result is offloaded. Darwin default: {@link DEFAULT_MAX_RESULT_TOKENS}. */
  maxResultTokens?: number;
  /**
   * Ring the terminal bell (one raw BEL, `\x07`, straight to stdout — never an Ink
   * row) when the interactive TUI publishes a permission prompt and when a turn
   * completes. **Off by default**: an audible/visual signal nobody asked for is an
   * annoyance, and off must stay byte-identical to before the feature existed.
   * Headless drivers and child agents never ring regardless of this value.
   *
   * Optional in the type for hand-built configs; {@link loadConfig} always stores
   * the resolved boolean, so an absent key reads back as `false`.
   */
  terminalBell?: boolean;
  /**
   * Ask the terminal for a desktop notification (one OSC 9 sequence, ST-terminated,
   * straight to stdout — never an Ink row; wrapped in tmux's passthrough DCS inside
   * tmux) reading `darwin · <project> · waiting for approval` when the interactive
   * TUI publishes a permission prompt and `darwin · <project> · turn complete` when
   * a turn completes (SER-078). The terminal decides whether to show it: iTerm2,
   * kitty, Ghostty, WezTerm and foot do; others consume the sequence silently.
   * **Off by default**, and off must stay byte-identical to before the feature
   * existed. Written only when stdout is a TTY. Headless drivers and child agents
   * never notify regardless of this value.
   *
   * Optional in the type for hand-built configs; {@link loadConfig} always stores
   * the resolved boolean, so an absent key reads back as `false`.
   */
  terminalNotify?: boolean;
  /**
   * Set the terminal window/tab title (one OSC 2 sequence, straight to stdout —
   * never an Ink row) to `darwin · <project> · <state>` where state is `idle`,
   * `working` or `waiting for approval`, plus ` · N queued` while prompts wait;
   * written only when it changes and only when stdout is a TTY; the bare project
   * name is restored on exit
   * (SER-073). **On by default**: the title is the one surface visible from another
   * tab. `false` writes nothing at all. Headless drivers and child agents never
   * write a title regardless of this value.
   *
   * Optional in the type for hand-built configs; {@link loadConfig} always stores
   * the resolved boolean.
   */
  terminalTitle?: boolean;
  /**
   * Wake the agent when a background `bash start` job reaches a terminal state
   * (SER-069): the interactive TUI enqueues one bounded `<task-notification>`
   * prompt per finished job into the ordinary prompt queue, drained at idle as one
   * ordinary turn, so the model learns of the completion without polling `wait`.
   * **On by default.** `false` keeps the transcript notice only — the behaviour
   * before the feature existed, byte-identical. Headless drivers have no queue and
   * never wake; child agents never enqueue regardless of this value.
   *
   * Optional in the type for hand-built configs; {@link loadConfig} always stores
   * the resolved boolean.
   */
  backgroundTaskWake?: boolean;
  /** Interactive next-prompt side call; default on, false makes no calls or timers. */
  promptSuggestions?: boolean;
  /** Away/return recap; independent default-on automatic control. /recap stays manual. */
  sessionRecap?: boolean;
  /**
   * Check npm for a newer `strands-darwin` when the interactive TUI starts (at most
   * once per 24h, cached in `~/.darwin/update-check.json`, see `update-check.ts`) and
   * show one info notice with the upgrade command; nothing is installed. **On by
   * default.** `false` makes no request at all. Headless runs, CLI readers and
   * development checkouts never check regardless of this value.
   *
   * Optional in the type for hand-built configs; {@link loadConfig} always stores
   * the resolved boolean.
   */
  updateCheck?: boolean;
  /**
   * Allow `peer_send` after a local permission denial. Peer shell work always
   * takes the ordinary mode/rules/prompt path, regardless of this setting.
   * Policy, config, AGENTS, `.darwin`/`.agents`, memory and collaboration protections, the
   * read-only sender ceiling and causal limits are unchanged. **Off by default**;
   * only `~/.darwin/config.json` can set it. For single-owner setups.
   */
  trustPeers?: boolean;
  /**
   * Model-spawned shells — the persistent `bash` tool shell and `bash start` jobs,
   * for the parent and every child — never inherit credential-shaped environment
   * variables (SER-082): any name containing `KEY`, `SECRET`, `TOKEN`, `PASSWORD` or
   * `CREDENTIAL`, case-insensitively, is withheld (`src/tools/shell-env.ts`). The
   * scrub itself has no off switch; this key's `passthrough` list is the only knob,
   * restoring the named variables — exact names or `PREFIX_*` with one trailing
   * `*`, case-sensitive. User `!` commands, hooks and MCP servers are unaffected.
   * Present only when configured; the runtime reads an absent key as no passthrough.
   */
  shellEnv?: { readonly passthrough: readonly string[] };
  /**
   * Record an append-only trajectory of every turn to
   * `~/.darwin/sessions/<project-key>/<session-id>/trajectory.jsonl`, powering
   * `darwin trajectory search|replay|fork` and `/trajectory`. On by default.
   *
   * Like context offload, recording is on unless explicitly switched off.
   * Recording changes nothing the model sees: it is an observer whose failures
   * degrade to a notice. Snapshots and background logs are likewise written
   * unconditionally.
   * Set `false` to write nothing; the caps are in `src/trajectory/record.ts`.
   */
  trajectory?: boolean;
  /**
   * Write this session's SDK `debug`/`info` output and darwin's own notices to
   * `~/.darwin/sessions/<project-key>/<session-id>/diagnostics.log`. **Off by
   * default**, and the only field here whose default is a privacy decision rather
   * than a cost one.
   *
   * The SDK says several things only at `debug` — that a request was throttled, where
   * it placed its cache points, that native token counting fell back to estimation —
   * so without this a session that was slow because the provider throttled it leaves
   * no evidence at all. Those same lines interpolate provider payloads, which is why
   * diagnostics remains an explicit opt-in even though oversized-result offload is
   * default-on.
   *
   * A boolean rather than a level: every fact worth turning this on for is at `debug`,
   * so an `info` setting would produce a file that exists and is silent about the
   * evidence. Volume is bounded in `src/agent/diagnostics.ts` (8,000 code points per
   * line, 8 MiB per session, 1 MiB of pending writes) rather than by asking the user
   * to guess a level, and reaching any bound is written into the file itself.
   *
   * Nothing evicts it, the same as `offload/` above: delete the session directory.
   */
  diagnostics?: boolean;
  /**
   * Derive bounded project-scoped Markdown memory from eligible durable turns. On by
   * default while trajectory recording is available; explicit `false`, or omitted
   * alongside `trajectory: false`, disables it.
   */
  memory?: boolean;
  /**
   * Generated-memory age limit in days. Default: 28. Set to 0 to deliberately
   * disable age expiry; current-source validation still applies.
   */
  memoryHorizonDays?: number;
  /** Optional cloud memory; independent of model provider and local project memory. */
  agentCoreMemory?: AgentCoreConfig;
  projectOverrides?: ProjectOverrides;
  /**
   * Ceiling on concurrently running child dispatches (`subagent` calls plus
   * `workflow` nodes, counted on the one dispatch registry). A call that would
   * exceed it is refused as a bounded tool error before any model or child
   * exists. Positive integer; default {@link DEFAULT_MAX_CONCURRENT_SUBAGENTS}.
   * Optional on the type like `memoryHorizonDays` (partial fixtures), but
   * `loadConfig` always populates it; readers fall back through `concurrencyCap`.
   */
  maxConcurrentSubagents?: number;
  /** When the permission gate asks for confirmation. See {@link ApprovalMode}. */
  permissionMode: ApprovalMode;
  /** Deprecated policy fields retained on the type for migration fixtures only. */
  permissionRules?: { readonly allow?: readonly string[]; readonly deny?: readonly string[] };
  hooks?: ToolHooksConfig;

  /**
   * Replaces darwin's built-in base system prompt. Optional; for prompts too long
   * to be comfortable in JSON, write `.darwin/system-prompt.md` instead (this
   * field wins over that file). AGENTS.md and the skills catalogue are appended
   * either way — see `src/agent/system-prompt.ts`.
   */
  systemPrompt?: string;
  /** Project instruction preload limit in bytes; positive safe integer, default 64 KiB. */
  maxInstructionsBytes?: number;
}

export const CONFIG_FILENAME = 'config.json';

/**
 * Keys that describe *which model to talk to and how*. In the array form these
 * may only appear inside a `models` entry; at the root they are the single-model
 * form. Listed rather than inferred because the two forms are validated by the
 * same function and the error messages name the key that is in the wrong place.
 *
 * Exported (read-only) so `spike/verify-config.ts` can walk the documented key
 * tables against the schema: with unknown keys refused, a key the docs promise
 * but this list lacks would be a documented setting nobody can write.
 */
export const MODEL_KEYS = [
  'provider',
  'name',
  'model',
  'region',
  'apiKeyEnv',
  'baseUrl',
  'headersCommand',
  'bedrockMantle',
  'bedrockRuntime',
  'openaiApi',
  'maxTokens',
  'contextWindowLimit',
  'thinkingEffort',
  'promptCache',
  'promptCacheTtl',
  'classifierModel',
  'requestTimeoutMs',
] as const;

/**
 * Keys that describe *the session*, not the model: they outlive a model switch
 * and so always live at the root, never in a `models` entry. A permission mode
 * that silently applied to one model and not another would be a security
 * surprise, which is why an entry carrying one is rejected rather than ignored.
 */
export const SESSION_KEYS = [
  'permissionMode',
  'hooks',
  'summaryRatio',
  'preserveRecentMessages',
  'contextWarnRatio',
  'streamIdleTimeoutSeconds',
  'contextOffload',
  'maxResultTokens',
  'terminalBell',
  'terminalNotify',
  'terminalTitle',
  'backgroundTaskWake',
  'promptSuggestions',
  'sessionRecap',
  'updateCheck',
  'trustPeers',
  'shellEnv',
  'trajectory',
  'diagnostics',
  'memory',
  'memoryHorizonDays',
  'agentCoreMemory',
  'projectOverrides',
  'maxConcurrentSubagents',
  'systemPrompt',
  'maxInstructionsBytes',
] as const;

/**
 * `~/.darwin/config.json`, derived and nothing else: no directory is created.
 *
 * The readers (`loadConfig`, the hook-layer loader, `darwin doctor`) resolve the
 * path through this so that *reading* configuration never leaves a `~/.darwin`
 * behind — an offline diagnostic run, or a `--help`-adjacent inspection in a
 * pristine HOME, must be byte-identical before and after.
 */
export function configFilePath(): string {
  return path.join(userDarwinDir(), CONFIG_FILENAME);
}

/** `~/.darwin/config.json`, with its parent directory ensured. The optional argument remains for source compatibility. */
export function configPath(_projectRoot?: string): string {
  const file = configFilePath();
  // Callers historically wrote fixtures directly to this returned path.
  // Ensuring the parent synchronously keeps that API usable after the move home.
  // Writers (`saveThinkingEffort`, `saveEnabledModel`) and fixture-writing spikes
  // use this form; readers use `configFilePath()`.
  mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

/**
 * Default ceiling on concurrently running child dispatches. Equal to the
 * `workflow` tool's `MAX_WORKFLOW_NODES` so the largest permitted DAG still fits
 * an idle registry; `maxConcurrentSubagents` in config overrides it.
 */
export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 8;

const DEFAULTS = {
  provider: 'bedrock',
  model: 'global.anthropic.claude-opus-5',
  maxTokens: 64_000,
  summaryRatio: 0.8,
  preserveRecentMessages: 10,
  permissionMode: 'default',
  promptCache: true,
  thinkingEffort: DEFAULT_THINKING_EFFORT,
  contextWarnRatio: 0.8,
  contextOffload: true,
  terminalBell: false,
  terminalNotify: false,
  terminalTitle: true,
  backgroundTaskWake: true,
  promptSuggestions: true,
  sessionRecap: true,
  updateCheck: true,
  trustPeers: false,
  memory: true,
  memoryHorizonDays: 28,
  maxConcurrentSubagents: DEFAULT_MAX_CONCURRENT_SUBAGENTS,
  maxInstructionsBytes: DEFAULT_MAX_INSTRUCTIONS_BYTES,
} as const satisfies Partial<AppConfig>;

/**
 * The catalogue a run starts with when there is no config file: the same entries a
 * hand-written `models` array would describe, in the same order, so `/model` works
 * out of the box instead of offering the one model the flat defaults imply.
 *
 * Two deliberate departures from a file a user would write. Region is left unset
 * on the Bedrock entries — all of them are `global.` inference profiles, so
 * `AWS_REGION` should still decide where a run talks, which a pinned region here
 * would silently override. And the values an entry shares with {@link DEFAULTS}
 * are referenced rather than restated (`requestTimeoutMs` is omitted outright, as
 * {@link DEFAULT_REQUEST_TIMEOUT_MS} already supplies it): a preset that spells
 * out a default is a second copy of it to keep in sync.
 */
const DEFAULT_MODELS: readonly ModelFields[] = [
  {
    name: 'claude-sonnet-5',
    provider: 'bedrock',
    model: 'global.anthropic.claude-sonnet-5',
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
  {
    name: 'claude-haiku-4.5',
    provider: 'bedrock',
    model: 'global.anthropic.claude-haiku-4-5-20251001-v1:0',
    // The cheap seat, and the one entry that is not a reasoning-first model: a
    // smaller budget and less thinking is the point of reaching for it.
    maxTokens: 16_000,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: 'medium',
  },
  {
    name: 'claude-fable-5',
    provider: 'bedrock',
    model: 'global.anthropic.claude-fable-5',
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
  {
    name: 'claude-fable-5.1',
    provider: 'bedrock',
    model: 'global.anthropic.claude-fable-5-1',
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
  {
    name: 'claude-opus-5',
    // The enabled entry, by construction: {@link defaultConfig} marks whichever
    // entry carries DEFAULTS.model, so the flat fallbacks and the catalogue can
    // never name different models.
    provider: 'bedrock',
    model: DEFAULTS.model,
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
  {
    name: 'gpt-5.6-sol',
    provider: 'openai',
    model: 'openai.gpt-5.6-sol',
    // Pinned, unlike the Bedrock entries: the Mantle catalog is per-region and
    // this model is served in us-east-1 only, so AWS_REGION must not decide it.
    // `responses` is mandatory too — the model refuses Chat Completions outright.
    region: 'us-east-1',
    bedrockMantle: true,
    openaiApi: 'responses',
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
  {
    name: 'gpt-6-astra',
    provider: 'openai',
    model: 'global.openai.gpt-6-astra',
    // The Bedrock *runtime* endpoint rather than Mantle, on purpose: Astra's
    // model card (GA 2026-09-08) prices the Global CRIS profile below Mantle's
    // in-region rate, and the runtime endpoint takes the `global.` profile in
    // every listed region — so, like the Bedrock entries, AWS_REGION decides.
    // `responses` matches the sibling entry; `probe-bedrock-runtime-openai.ts`
    // measured both API modes and the whole effort ladder as accepted.
    bedrockRuntime: true,
    openaiApi: 'responses',
    maxTokens: DEFAULTS.maxTokens,
    promptCache: DEFAULTS.promptCache,
    thinkingEffort: DEFAULTS.thinkingEffort,
  },
];

const DEFAULT_REGION = 'us-west-2';

/**
 * Default idle timeout for one Bedrock streaming request, in milliseconds. The
 * Strands SDK's own default is 120s, which long quiet stretches (deep adaptive
 * thinking, a loaded endpoint) have been seen to exceed. With the default
 * omitted thinking display Bedrock sends no bytes until reasoning ends, so this
 * matches the 600s stream idle watchdog rather than cutting under it.
 * Per-model override: `requestTimeoutMs`.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 600_000;

/**
 * The inline preview the context offloader keeps for each offloaded result, in
 * tokens — the SDK's `DEFAULT_PREVIEW_TOKENS`, mirrored here because darwin never
 * overrides it and `maxResultTokens` has to clear it.
 *
 * Measured, not assumed: the plugin throws `previewTokens must be less than
 * maxResultTokens` on `previewTokens >= maxResultTokens`, so a threshold equal to
 * this value is rejected and this + 1 is the smallest usable one. Threading a
 * `previewTokens` config field is deliberately out of scope: one validated
 * threshold covers the need until someone asks for two.
 */
export const OFFLOAD_PREVIEW_TOKENS = 1_000;

/**
 * Darwin's default offload threshold, above the SDK's own 2500 on purpose.
 *
 * A result between 2500 and this value offloads with poor return: the
 * 1000-token preview stays in context regardless, so offloading saves only the
 * remainder per round, while an agent that needs the content pays one full
 * retrieval round — a complete context replay — to get it back (the issue-#8
 * single-small-tool round pattern). `maxResultTokens` in config still overrides
 * in either direction.
 */
export const DEFAULT_MAX_RESULT_TOKENS = 5_000;

/** Context windows the installed SDK knows only for unprefixed OpenAI IDs. */
const OPENAI_CONTEXT_WINDOW_LIMITS: Readonly<Record<string, number>> = {
  'gpt-6-astra': 1_050_000,
  'gpt-5.6': 1_050_000,
  'gpt-5.6-sol': 1_050_000,
  'gpt-5.6-terra': 1_050_000,
  'gpt-5.6-luna': 1_050_000,
  'gpt-5.5': 1_050_000,
  'gpt-5.5-pro': 1_050_000,
  'gpt-5.4': 1_050_000,
  'gpt-5.4-pro': 1_050_000,
};

/**
 * Bedrock ids carry `openai.`, and runtime-endpoint inference profiles a `us.` /
 * `global.` prefix before that; normalize both before the metadata lookup.
 */
export function openAIContextWindowLimit(modelId: string): number | undefined {
  const unprofiled = BEDROCK_PROFILE_PREFIXES.reduce(
    (id, prefix) => (id.startsWith(prefix) ? id.slice(prefix.length) : id),
    modelId,
  );
  const normalized = unprofiled.startsWith('openai.') ? unprofiled.slice('openai.'.length) : unprofiled;
  return OPENAI_CONTEXT_WINDOW_LIMITS[normalized];
}

/** Bedrock rejects bare model ids; only cross-region inference profiles work. */
const BEDROCK_PROFILE_PREFIXES = ['us.', 'eu.', 'apac.', 'global.'];

export function resolveRegion(configured?: string): string {
  return (
    configured ??
    process.env['AWS_REGION'] ??
    process.env['AWS_DEFAULT_REGION'] ??
    // A short-term AWS_BEARER_TOKEN_BEDROCK only works in the region it was minted in.
    bedrockBearerTokenRegion() ??
    DEFAULT_REGION
  );
}

/**
 * The base URL the `anthropic` provider will talk to: `baseUrl` from the config,
 * else a non-empty `ANTHROPIC_BASE_URL`, else undefined — meaning the Anthropic
 * client's own default (`https://api.anthropic.com`).
 *
 * Resolved here rather than left to the client (which reads the same env var by
 * itself) for the same reason `region` is: one place decides, so a spike can
 * assert the decision without a network and a future status surface can print it.
 */
export function resolveAnthropicBaseUrl(config: Pick<AppConfig, 'baseUrl'>): string | undefined {
  if (config.baseUrl !== undefined) return config.baseUrl;
  const fromEnv = process.env['ANTHROPIC_BASE_URL'];
  return fromEnv === undefined || fromEnv === '' ? undefined : fromEnv;
}

/** Conventional env var the Anthropic client reads when no `apiKeyEnv` is set. */
const ANTHROPIC_API_KEY_ENV = 'ANTHROPIC_API_KEY';

/**
 * Completes a flat config with the one-entry catalogue it implies.
 *
 * The single-model form and a hand-built config both describe exactly one choice,
 * and deriving it here rather than writing it out keeps the catalogue from ever
 * disagreeing with the fields beside it.
 */
export function withSoleChoice<T extends ModelFields & SessionFields>(config: T): T & AppConfig {
  return {
    ...config,
    modelChoices: [{ index: 0, name: config.name ?? config.model, enabled: true, fields: config }],
  };
}

/**
 * The config a run starts with when there is no config file: {@link DEFAULTS} for
 * the session half, {@link DEFAULT_MODELS} for the catalogue, and the entry naming
 * `DEFAULTS.model` in effect.
 *
 * Built the same way {@link validate} builds the array form, so a run with no file
 * and a run with a file describing these entries are the same run — the only
 * difference being which one the *user* can edit.
 */
function defaultConfig(): AppConfig {
  const choices: ModelChoice[] = DEFAULT_MODELS.map((fields, index) => ({
    index,
    name: fields.name ?? fields.model,
    enabled: fields.model === DEFAULTS.model,
    fields,
  }));

  const enabled = choices.find((choice) => choice.enabled);
  // Not a ConfigError: there is no file to fix. Only a bad edit to DEFAULT_MODELS
  // or DEFAULTS.model can reach here, which is why it throws rather than picking
  // an entry — starting on a model nobody chose is worse than failing loudly.
  if (enabled === undefined) {
    throw new Error(`DEFAULT_MODELS has no entry for the default model ${DEFAULTS.model}`);
  }

  return { ...DEFAULTS, ...enabled.fields, modelChoices: choices };
}

/**
 * Rebuilds a config around a different {@link ModelChoice}, keeping the session.
 *
 * Built from the session keys up rather than spread over the old config: spreading
 * would leave the *previous* model's optional fields behind — a switch away from a
 * Mantle entry would keep its `region` and `openaiApi`, silently configuring the
 * new model with the old one's transport. That is the same leak the loader is
 * tested against, so it must not reappear at switch time.
 *
 * The session half is copied through {@link SESSION_KEYS} so this function and the
 * validator cannot disagree about which keys survive a model change.
 */
export function withModelChoice(config: AppConfig, target: ModelChoice): AppConfig {
  const session: Record<string, unknown> = {};
  for (const key of SESSION_KEYS) {
    if (config[key] !== undefined) session[key] = config[key];
  }

  return {
    // Safe: SESSION_KEYS are exactly the keys of SessionFields, and the required
    // ones are always present on a validated AppConfig.
    ...target.fields,
    ...(session as unknown as SessionFields),
    modelChoices: config.modelChoices.map((choice) => ({ ...choice, enabled: choice.index === target.index })),
  };
}

/**
 * Loads `~/.darwin/config.json` from `projectRoot`. A missing file is normal — the
 * defaults are a working Bedrock setup, with the whole {@link DEFAULT_MODELS}
 * catalogue `/model` can switch between. A present but malformed file is an
 * error, since silently ignoring it would hide the user's intent.
 */
export async function loadConfig(projectRoot: string): Promise<AppConfig> {
  // A reader: derive the path without creating `~/.darwin` (see `configFilePath`).
  const file = configFilePath();

  let raw: string;
  try {
    const bytes = await readConfigBytes(file);
    if (bytes === undefined) return defaultConfig();
    raw = bytes;
  } catch (error) {
    if (isFileNotFound(error)) return defaultConfig();
    throw new ConfigError(`Could not read ${file}: ${describe(error)}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON: ${describe(error)}`);
  }

  // Checked here rather than in validate(): rules live in a project-keyed file
  // under ~/.darwin/projects/, so only the caller's projectRoot can name the
  // destination — and "move them somewhere" is not an instruction a user can act on.
  if (isRecord(parsed) && parsed['permissionRules'] !== undefined) {
    throw new ConfigError(
      `${file}: "permissionRules" are project-scoped and are never read from the global config. ` +
        `Move them to ${permissionRulesPath(projectRoot)}.`,
    );
  }

  const embeddedHooksActive = !(await pathExists(globalHooksPath())) && !(await hookDirectoryHasJson(userDarwinDir()));
  const config = validate(parsed, file, embeddedHooksActive);
  const cloud = effectiveCloudPolicy(config.agentCoreMemory, config.projectOverrides, projectRoot);
  if (cloud !== undefined) config.agentCoreMemory = cloud;
  if (config.agentCoreMemory?.upload !== undefined && config.agentCoreMemory.upload !== 'off' && config.trajectory === false) throw new ConfigError('agentCoreMemory uploads require trajectory recording.');
  return config;
}

function validate(parsed: unknown, configPath: string, validateEmbeddedHooks = true): AppConfig {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${configPath} must contain a JSON object.`);
  }
  const input = parsed as Record<string, unknown>;
  const session = validateSessionFields(input, configPath, validateEmbeddedHooks);

  // The array form is a *file* format, not a second runtime shape: the enabled
  // entry is resolved here and the result is the same flat AppConfig the
  // single-model form produces, so nothing downstream knows which form was used.
  //
  // Unknown keys are refused last: every known key has been type-checked and
  // every misplaced known key already named with where it belongs, so those
  // more specific messages keep precedence.
  if (input['models'] === undefined) {
    const fields = validateModelFields(input, configPath);
    refuseUnknownKeys(input, configPath);
    return withSoleChoice({ ...fields, ...session });
  }

  const choices = validateModelChoices(input, configPath);
  refuseUnknownKeys(input, configPath);
  const enabled = choices.find((choice) => choice.enabled) as ModelChoice;
  return { ...enabled.fields, ...session, modelChoices: choices };
}

/** The keys a config root may carry: both halves plus the array form's container. */
const ROOT_KEYS: readonly string[] = [...SESSION_KEYS, ...MODEL_KEYS, 'models'];

/** The keys one `models` entry may carry: the model half plus its switch. */
const ENTRY_KEYS: readonly string[] = [...MODEL_KEYS, 'enable'];

/** Largest edit distance at which a known key is offered as "did you mean". */
const MAX_SUGGESTION_DISTANCE = 2;

/** Unknown keys named per message, so a pasted foreign file cannot flood the terminal. */
const MAX_UNKNOWN_KEYS_NAMED = 10;

/**
 * Refuses every key the schema does not know, at the root and inside `models`
 * entries, in one message.
 *
 * Refused rather than ignored: a key in neither half is never read, so
 * `"thinkingEfort": "high"` would silently keep the default effort and
 * `"promptCahce": false` would silently keep billing cache writes — the user
 * wrote intent and got the opposite with no signal. All unknown keys are
 * reported together so one fix-and-retry cycle covers the file, and the nearest
 * known key is offered when one is within {@link MAX_SUGGESTION_DISTANCE}.
 * There is deliberately no `$schema`/comment escape hatch: the file has one
 * reader, and an accepted-but-ignored key is exactly the class this removes.
 */
function refuseUnknownKeys(root: Record<string, unknown>, configPath: string): void {
  const unknown: string[] = [];
  const collect = (record: Record<string, unknown>, known: readonly string[], where: string): void => {
    for (const key of Object.keys(record)) {
      if (known.includes(key)) continue;
      const suggestion = nearestKnownKey(key, known);
      unknown.push(
        `${JSON.stringify(boundedKey(key))} ${where}` +
          (suggestion === undefined ? '' : ` (did you mean ${JSON.stringify(suggestion)}?)`),
      );
    }
  };

  collect(root, ROOT_KEYS, 'at the top level');
  const models = root['models'];
  if (Array.isArray(models)) {
    models.forEach((entry, index) => {
      if (!isRecord(entry)) return;
      const name = entry['name'];
      const label =
        typeof name === 'string' && name !== '' ? `models[${index}] (${JSON.stringify(name)})` : `models[${index}]`;
      collect(entry, ENTRY_KEYS, `in ${label}`);
    });
  }

  if (unknown.length === 0) return;
  const named = unknown.slice(0, MAX_UNKNOWN_KEYS_NAMED);
  const more = unknown.length - named.length;
  throw new ConfigError(
    `${configPath}: unknown ${unknown.length === 1 ? 'key' : 'keys'} ${named.join(', ')}` +
      `${more > 0 ? `, … and ${more} more` : ''}. ` +
      `Unknown keys are refused rather than ignored, because a misspelled setting would silently ` +
      `leave the default in effect — fix the spelling or remove ${unknown.length === 1 ? 'it' : 'them'}.`,
  );
}

/** The key as the message shows it: long foreign keys are cut so the line stays readable. */
function boundedKey(key: string): string {
  const MAX = 64;
  return key.length > MAX ? `${key.slice(0, MAX - 1)}…` : key;
}

/**
 * The known key closest to `key` within {@link MAX_SUGGESTION_DISTANCE}, compared
 * case-insensitively so `permissionmode` finds `permissionMode`. Ties go to the
 * earlier key in declaration order, so the suggestion is deterministic.
 */
function nearestKnownKey(key: string, known: readonly string[]): string | undefined {
  const needle = key.toLowerCase();
  let best: { key: string; distance: number } | undefined;
  for (const candidate of known) {
    // Length alone rules most candidates out, which also bounds the DP below to
    // strings within two characters of a known key's length.
    if (Math.abs(candidate.length - needle.length) > MAX_SUGGESTION_DISTANCE) continue;
    const distance = editDistance(needle, candidate.toLowerCase());
    if (distance <= MAX_SUGGESTION_DISTANCE && (best === undefined || distance < best.distance)) {
      best = { key: candidate, distance };
    }
  }
  return best?.key;
}

/**
 * Optimal string alignment (restricted Damerau-Levenshtein) distance: insertions,
 * deletions, substitutions and adjacent transpositions each cost one, so the
 * common typos — a dropped letter (`thinkingEfort`), a swapped pair
 * (`promptCahce`) — are one edit away from the key they meant.
 */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0));
  for (let i = 0; i < rows; i++) d[i]![0] = i;
  for (let j = 0; j < cols; j++) d[0]![j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, d[i - 2]![j - 2]! + 1);
      }
      d[i]![j] = value;
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * Validates every entry of a `models` array and marks the enabled one.
 *
 * *Every* entry, not just the enabled one: `/model` switches to a disabled entry
 * without re-reading the file, so a typo in one would otherwise surface as a
 * broken switch mid-session instead of a refusal to start.
 */
function validateModelChoices(input: Record<string, unknown>, configPath: string): ModelChoice[] {
  const entries = modelEntries(input, configPath);
  const enabledIndex = selectEnabledIndex(entries, configPath);

  const choices = entries.map((entry, index) => {
    const fields = validateModelFields(entry, `${configPath} models[${index}]`);
    return { index, name: fields.name ?? fields.model, enabled: index === enabledIndex, fields };
  });

  // Names address entries in `/model`, so a duplicate would make one of them
  // unreachable — refused rather than silently resolved to the first match.
  const seen = new Map<string, number>();
  for (const choice of choices) {
    const key = choice.name.toLowerCase();
    const first = seen.get(key);
    if (first !== undefined) {
      throw new ConfigError(
        `${configPath}: models[${first}] and models[${choice.index}] are both called ` +
          `${JSON.stringify(choice.name)}. Give one of them a distinct "name".`,
      );
    }
    seen.set(key, choice.index);
  }

  return choices;
}

/**
 * Reads and structurally checks the `models` array: every entry an object, in the
 * right half of the file, with a boolean `enable`. No field validation here —
 * that is {@link validateModelFields}, so both file forms share it.
 */
function modelEntries(root: Record<string, unknown>, configPath: string): Record<string, unknown>[] {
  const models = root['models'];
  if (!Array.isArray(models)) {
    throw new ConfigError(
      `${configPath}: "models" must be an array of model configurations, ` +
        `e.g. [{ "enable": true, "provider": "bedrock", "model": "us.anthropic.claude-sonnet-4-6" }].`,
    );
  }
  if (models.length === 0) {
    throw new ConfigError(`${configPath}: "models" is empty — list at least one model configuration.`);
  }

  // Rejected rather than merged: with entries present there is no sensible
  // precedence between a root-level model key and an entry's, and inventing one
  // would mean the file no longer says which model is in effect.
  const strays = MODEL_KEYS.filter((key) => root[key] !== undefined);
  if (strays.length > 0) {
    throw new ConfigError(
      `${configPath}: ${strays.map((key) => JSON.stringify(key)).join(', ')} ` +
        `${strays.length === 1 ? 'belongs' : 'belong'} inside a "models" entry, not next to "models". ` +
        `Move ${strays.length === 1 ? 'it' : 'them'} into the entry you want ${strays.length === 1 ? 'it' : 'them'} to apply to.`,
    );
  }

  return models.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new ConfigError(`${configPath}: models[${index}] must be a JSON object.`);
    }
    const record = entry as Record<string, unknown>;

    const misplaced = SESSION_KEYS.filter((key) => record[key] !== undefined);
    if (misplaced.length > 0) {
      throw new ConfigError(
        `${configPath}: models[${index}] carries ${misplaced.map((key) => JSON.stringify(key)).join(', ')}, ` +
          `which ${misplaced.length === 1 ? 'applies' : 'apply'} to the whole session, not to one model. ` +
          `Move ${misplaced.length === 1 ? 'it' : 'them'} to the top level.`,
      );
    }

    const enable = record['enable'];
    if (enable !== undefined && typeof enable !== 'boolean') {
      throw new ConfigError(`${configPath}: models[${index}]: "enable" must be true or false.`);
    }
    return record;
  });
}

/**
 * Finds the position of the one enabled entry.
 *
 * Exactly one, never "the first one that is enabled": a config with two models
 * switched on is a mistake with a price attached, and quietly picking one would
 * bill the user for a model they did not think they were using. Zero enabled is
 * refused for the same reason — falling back to the built-in default would run a
 * model the file does not even mention.
 */
function selectEnabledIndex(entries: readonly Record<string, unknown>[], configPath: string): number {
  const enabled = entries.filter((entry) => entry['enable'] === true);

  if (enabled.length === 0) {
    throw new ConfigError(
      `${configPath}: no model is enabled — set "enable": true on exactly one of the ` +
        `${entries.length} entries in "models" (${entries.map(labelOf).join(', ')}).`,
    );
  }
  if (enabled.length > 1) {
    throw new ConfigError(
      `${configPath}: ${enabled.length} models are enabled (${enabled.map(labelOf).join(', ')}). ` +
        `Exactly one entry may have "enable": true.`,
    );
  }

  return entries.indexOf(enabled[0] as Record<string, unknown>);
}

/** How an entry is named in an error message: its model id, else its position. */
function labelOf(entry: Record<string, unknown>): string {
  const model = entry['model'];
  return typeof model === 'string' && model !== '' ? JSON.stringify(model) : '<no "model">';
}

/**
 * Validates the model-scoped keys of `input`, which is either the config root
 * (single-model form) or one `models` entry. Shared deliberately: the two forms
 * must accept exactly the same fields, or the array form would quietly be a
 * second, weaker dialect.
 */
function validateModelFields(input: Record<string, unknown>, where: string): ModelFields {
  const provider = input['provider'] ?? DEFAULTS.provider;
  if (!isProvider(provider)) {
    throw new ConfigError(
      `${where}: unknown provider ${JSON.stringify(provider)}. Expected one of ${PROVIDERS.join(', ')}.`,
    );
  }

  // Rejected rather than clamped, unlike an unsupported-but-real level: a typo is
  // not intent, and silently thinking at some other depth than the file says is
  // both a cost and a quality surprise.
  const thinkingEffort = input['thinkingEffort'] ?? DEFAULTS.thinkingEffort;
  if (!isThinkingEffort(thinkingEffort)) {
    throw new ConfigError(
      `${where}: unknown thinkingEffort ${JSON.stringify(thinkingEffort)}. ` +
        `Expected one of ${THINKING_EFFORTS.join(', ')}.`,
    );
  }

  const fields: ModelFields = {
    provider,
    thinkingEffort,
    model: stringField(input, 'model', where) ?? DEFAULTS.model,
    maxTokens: numberField(input, 'maxTokens', where, { min: 1 }) ?? DEFAULTS.maxTokens,
    promptCache: booleanField(input, 'promptCache', where) ?? DEFAULTS.promptCache,
  };

  // Whole tokens only: the SDK divides by it for utilization and the TUI prints it
  // grouped, so a fraction would be both meaningless and ugly.
  const contextWindowLimit = numberField(input, 'contextWindowLimit', where, { min: 1 });
  if (contextWindowLimit !== undefined) {
    if (!Number.isInteger(contextWindowLimit)) {
      throw new ConfigError(`${where}: "contextWindowLimit" must be a whole number of tokens, got ${contextWindowLimit}.`);
    }
    fields.contextWindowLimit = contextWindowLimit;
  }

  // Checked rather than passed through: an unsupported TTL is only rejected once
  // the first request reaches Bedrock, as an opaque ValidationException.
  const promptCacheTtl = input['promptCacheTtl'];
  if (promptCacheTtl !== undefined) {
    if (!isPromptCacheTtl(promptCacheTtl)) {
      throw new ConfigError(
        `${where}: unknown promptCacheTtl ${JSON.stringify(promptCacheTtl)}. ` +
          `Expected one of ${PROMPT_CACHE_TTLS.join(', ')}.`,
      );
    }
    fields.promptCacheTtl = promptCacheTtl;
  }

  const region = stringField(input, 'region', where);
  if (region !== undefined) fields.region = region;

  const name = stringField(input, 'name', where);
  if (name !== undefined) fields.name = name;

  const apiKeyEnv = stringField(input, 'apiKeyEnv', where);
  if (apiKeyEnv !== undefined) fields.apiKeyEnv = apiKeyEnv;

  // Direct-provider endpoint, validated before constructing the client.
  const baseUrl = stringField(input, 'baseUrl', where);
  if (baseUrl !== undefined) {
    if (provider !== 'anthropic' && provider !== 'openai') {
      throw new ConfigError(`${where}: "baseUrl" only applies to provider "anthropic" or "openai".`);
    }
    if (!isHttpUrl(baseUrl)) {
      throw new ConfigError(
        `${where}: "baseUrl" must be an http: or https: URL, got ${JSON.stringify(baseUrl)}.`,
      );
    }
    fields.baseUrl = baseUrl;
  }

  if (input['headersCommand'] !== undefined) {
    if (provider !== 'openai' || baseUrl === undefined) {
      throw new ConfigError(`${where}: "headersCommand" requires provider "openai" and an explicit "baseUrl".`);
    }
    const problem = headersCommandBaseUrlProblem(baseUrl);
    if (problem !== undefined) throw new ConfigError(`${where}: "headersCommand" baseUrl ${problem}.`);
    if (apiKeyEnv !== undefined || input['bedrockMantle'] === true || input['bedrockRuntime'] === true) {
      throw new ConfigError(`${where}: "headersCommand" is mutually exclusive with "apiKeyEnv", "bedrockMantle" and "bedrockRuntime".`);
    }
    try { fields.headersCommand = parseHeadersCommand(input['headersCommand']); }
    catch (error) { throw new ConfigError(`${where}: ${error instanceof Error ? error.message : 'invalid headersCommand'}`); }
  }
  if (baseUrl !== undefined && (input['bedrockMantle'] === true || input['bedrockRuntime'] === true)) {
    throw new ConfigError(`${where}: "baseUrl" is mutually exclusive with "bedrockMantle" and "bedrockRuntime".`);
  }

  // Rejected here rather than left to the SDK, which throws the same conflict as
  // a bare Error naming neither the file nor the two keys the user wrote.
  const bedrockMantle = booleanField(input, 'bedrockMantle', where);
  if (bedrockMantle !== undefined) {
    if (bedrockMantle && provider !== 'openai') {
      throw new ConfigError(
        `${where}: "bedrockMantle" only applies to provider "openai" (this one sets ${JSON.stringify(provider)}). ` +
          `Bedrock's own models are reached with provider "bedrock".`,
      );
    }
    if (bedrockMantle && apiKeyEnv !== undefined) {
      throw new ConfigError(
        `${where}: "bedrockMantle" and "apiKeyEnv" are mutually exclusive — ` +
          `Mantle mints its own bearer token from AWS credentials. Remove "apiKeyEnv".`,
      );
    }
    fields.bedrockMantle = bedrockMantle;
  }

  const bedrockRuntime = booleanField(input, 'bedrockRuntime', where);
  if (bedrockRuntime !== undefined) {
    if (bedrockRuntime && provider !== 'openai') {
      throw new ConfigError(
        `${where}: "bedrockRuntime" only applies to provider "openai" (this one sets ${JSON.stringify(provider)}). ` +
          `Bedrock's own models are reached with provider "bedrock".`,
      );
    }
    if (bedrockRuntime && apiKeyEnv !== undefined) {
      throw new ConfigError(
        `${where}: "bedrockRuntime" and "apiKeyEnv" are mutually exclusive — ` +
          `the Bedrock runtime endpoint mints its own bearer token from AWS credentials. Remove "apiKeyEnv".`,
      );
    }
    if (bedrockRuntime && bedrockMantle === true) {
      throw new ConfigError(
        `${where}: "bedrockRuntime" and "bedrockMantle" are mutually exclusive — ` +
          `they name two different Bedrock endpoints. Keep one.`,
      );
    }
    fields.bedrockRuntime = bedrockRuntime;
  }

  const openaiApi = input['openaiApi'];
  if (openaiApi !== undefined) {
    if (!isOpenAIApiMode(openaiApi)) {
      throw new ConfigError(
        `${where}: unknown openaiApi ${JSON.stringify(openaiApi)}. ` +
          `Expected one of ${OPENAI_API_MODES.join(', ')}.`,
      );
    }
    if (provider !== 'openai') {
      throw new ConfigError(
        `${where}: "openaiApi" only applies to provider "openai" (this one sets ${JSON.stringify(provider)}).`,
      );
    }
    fields.openaiApi = openaiApi;
  }

  const classifierModel = stringField(input, 'classifierModel', where);
  if (classifierModel !== undefined) fields.classifierModel = classifierModel;

  // Bedrock-only, rejected elsewhere rather than ignored: the other providers'
  // clients have their own timeout mechanisms this value never reaches, and a
  // timeout the user believes is in effect but is not would surface exactly like
  // the hang it was written to bound.
  const requestTimeoutMs = numberField(input, 'requestTimeoutMs', where, { min: 1 });
  if (requestTimeoutMs !== undefined) {
    if (provider !== 'bedrock') {
      throw new ConfigError(
        `${where}: "requestTimeoutMs" only applies to provider "bedrock" (this one sets ${JSON.stringify(provider)}).`,
      );
    }
    fields.requestTimeoutMs = requestTimeoutMs;
  }

  return fields;
}

/** Validates the keys that belong to the session rather than to a model. */
function validateSessionFields(
  input: Record<string, unknown>,
  configPath: string,
  validateEmbeddedHooks: boolean,
): SessionFields {
  const permissionMode = input['permissionMode'] ?? DEFAULTS.permissionMode;
  if (!isApprovalMode(permissionMode)) {
    throw new ConfigError(
      `${configPath}: unknown permissionMode ${JSON.stringify(permissionMode)}. ` +
        `Expected one of ${APPROVAL_MODES.join(', ')}.`,
    );
  }

  const fields: SessionFields = {
    permissionMode,
    summaryRatio:
      numberField(input, 'summaryRatio', configPath, { min: 0, max: 1 }) ?? DEFAULTS.summaryRatio,
    preserveRecentMessages:
      numberField(input, 'preserveRecentMessages', configPath, { min: 0 }) ??
      DEFAULTS.preserveRecentMessages,
    contextWarnRatio:
      numberField(input, 'contextWarnRatio', configPath, { min: 0, max: 1 }) ??
      DEFAULTS.contextWarnRatio,
    streamIdleTimeoutSeconds:
      numberField(input, 'streamIdleTimeoutSeconds', configPath, { min: 0, max: MAX_STREAM_IDLE_TIMEOUT_SECONDS }) ??
      DEFAULT_STREAM_IDLE_TIMEOUT_SECONDS,
    contextOffload:
      booleanField(input, 'contextOffload', configPath) ?? DEFAULTS.contextOffload,
    terminalBell:
      booleanField(input, 'terminalBell', configPath) ?? DEFAULTS.terminalBell,
    terminalNotify:
      booleanField(input, 'terminalNotify', configPath) ?? DEFAULTS.terminalNotify,
    terminalTitle:
      booleanField(input, 'terminalTitle', configPath) ?? DEFAULTS.terminalTitle,
    backgroundTaskWake:
      booleanField(input, 'backgroundTaskWake', configPath) ?? DEFAULTS.backgroundTaskWake,
    promptSuggestions:
      booleanField(input, 'promptSuggestions', configPath) ?? DEFAULTS.promptSuggestions,
    sessionRecap:
      booleanField(input, 'sessionRecap', configPath) ?? DEFAULTS.sessionRecap,
    updateCheck:
      booleanField(input, 'updateCheck', configPath) ?? DEFAULTS.updateCheck,
    trustPeers:
      booleanField(input, 'trustPeers', configPath) ?? DEFAULTS.trustPeers,
    memoryHorizonDays:
      integerField(input, 'memoryHorizonDays', configPath, { min: 0, max: 365 }) ??
      DEFAULTS.memoryHorizonDays,
    // Positive whole number, no upper bound: the cap only refuses fan-out, and a
    // user raising it deliberately is not a mistake the loader can recognize.
    maxConcurrentSubagents:
      integerField(input, 'maxConcurrentSubagents', configPath, { min: 1 }) ??
      DEFAULTS.maxConcurrentSubagents,
    maxInstructionsBytes:
      integerField(input, 'maxInstructionsBytes', configPath, { min: 1 }) ??
      DEFAULTS.maxInstructionsBytes,
  };

  // On unless switched off. Recording changes nothing the model sees. Stored rather
  // than defaulted away so `false` stays distinguishable from absent for anything
  // that reports what a run is doing.
  const trajectory = booleanField(input, 'trajectory', configPath);
  if (trajectory !== undefined) fields.trajectory = trajectory;
  try {
    const cloud = parseAgentCoreConfig(input['agentCoreMemory']);
    const overrides = parseProjectOverrides(input['projectOverrides']);
    if (overrides !== undefined) fields.projectOverrides = overrides;
    if (cloud !== undefined) fields.agentCoreMemory = cloud;
  } catch (error) { throw new ConfigError(`${configPath}: ${(error as Error).message}`); }

  // Off unless asked for: unlike default-on oversized-result offload, the SDK's
  // debug output interpolates provider payloads, so a log the user did not ask
  // for could hold conversation-derived material they did not expect on disk. Stored
  // rather than defaulted away so `false` stays distinguishable from absent.
  const diagnostics = booleanField(input, 'diagnostics', configPath);
  if (diagnostics !== undefined) fields.diagnostics = diagnostics;

  // Stored only when written: the scrub is unconditional, so an absent key and an
  // empty passthrough list mean the same thing to the runtime, and `/status` says
  // `passthrough:` only for names the user actually listed.
  const shellEnv = shellEnvField(input['shellEnv'], configPath);
  if (shellEnv !== undefined) fields.shellEnv = shellEnv;

  // On while its durable source is available. An explicit trajectory opt-out also
  // opts out of memory when `memory` is omitted, preserving previously valid private
  // configurations; an explicit request for memory without that source is still an
  // actionable error rather than a silent override.
  const configuredMemory = booleanField(input, 'memory', configPath);
  if (configuredMemory === true && trajectory === false) {
    throw new ConfigError(`${configPath}: "memory" requires trajectory recording; remove "trajectory": false or disable memory.`);
  }
  fields.memory = configuredMemory ?? (trajectory === false ? false : DEFAULTS.memory);

  // Only meaningful with offloading on, and rejected otherwise rather than
  // ignored: a threshold the user believes is in effect but is not would look
  // exactly like the context bloat it was written to bound.
  const maxResultTokens = numberField(input, 'maxResultTokens', configPath, { min: 1 });
  if (maxResultTokens !== undefined) {
    if (!fields.contextOffload) {
      throw new ConfigError(
        `${configPath}: "maxResultTokens" only applies when "contextOffload" is true.`,
      );
    }
    // The offloader keeps an inline preview out of every offloaded result and
    // refuses a threshold that does not leave room for it (measured: the SDK
    // throws when previewTokens >= maxResultTokens, with previewTokens
    // defaulting to OFFLOAD_PREVIEW_TOKENS). Darwin never overrides the preview
    // size, so the floor is fixed — caught here as a ConfigError rather than
    // surfacing later as a raw constructor throw during startup.
    if (maxResultTokens <= OFFLOAD_PREVIEW_TOKENS) {
      throw new ConfigError(
        `${configPath}: "maxResultTokens" must be greater than ${OFFLOAD_PREVIEW_TOKENS} ` +
          `(the inline preview kept for each offloaded result), so the smallest usable value is ` +
          `${OFFLOAD_PREVIEW_TOKENS + 1}.`,
      );
    }
    fields.maxResultTokens = maxResultTokens;
  } else if (fields.contextOffload) {
    // Darwin's own default, deliberately above the SDK's 2500: results between
    // the two thresholds offload poorly — the mandatory 1000-token preview stays
    // in context anyway, so the per-round saving is small, while reading the rest
    // costs a full retrieval round (one complete context replay). Raising the
    // floor trades a few KB of retained context per result for fewer
    // retrieve-round trips (issue #8). Resolved only when offloading is on, so
    // `contextOffload: false` keeps the field absent instead of contradicting it.
    fields.maxResultTokens = DEFAULT_MAX_RESULT_TOKENS;
  }

  // Retained as a deprecated global fallback for ~/.darwin/hooks.json. Runtime
  // policy loading owns execution; carrying it here preserves /model semantics.
  const hooks = input['hooks'];
  if (hooks !== undefined) {
    // A shadowed embedded hook is intentionally not schema-validated, but keep a
    // neutral placeholder in the session shape so /model cannot reactivate the
    // unchecked payload later in this runtime.
    fields.hooks = validateEmbeddedHooks ? hooksField(hooks, configPath) : {};
  }

  // Whitespace-only would pass the non-empty check and silently leave the agent
  // with no instructions at all, which nobody configures on purpose.
  const systemPrompt = stringField(input, 'systemPrompt', configPath);
  if (systemPrompt !== undefined) {
    if (systemPrompt.trim() === '') {
      throw new ConfigError(`${configPath}: "systemPrompt" must not be blank.`);
    }
    fields.systemPrompt = systemPrompt;
  }

  return fields;
}

const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'TurnComplete',
  'PermissionRequest',
] as const;

/**
 * `shellEnv` (SER-082): an object whose only key is `passthrough`, an array of
 * variable names or `PREFIX_*` patterns. Every refusal names `shellEnv` and the
 * offending sub-key or entry, and the entry grammar is the scrub module's own
 * (`passthroughEntryProblem`), so config cannot accept what the scrub ignores.
 */
function shellEnvField(value: unknown, configPath: string): { passthrough: string[] } | undefined {
  if (value === undefined) return undefined;
  const where = `${configPath}: "shellEnv"`;
  if (!isRecord(value)) throw new ConfigError(`${where} must be an object with an optional "passthrough" array.`);
  for (const key of Object.keys(value)) {
    if (key !== 'passthrough') {
      throw new ConfigError(`${where}.${boundedKey(key)} is not supported. Expected passthrough.`);
    }
  }
  const passthrough = value['passthrough'];
  if (passthrough === undefined) return { passthrough: [] };
  if (!Array.isArray(passthrough)) {
    throw new ConfigError(`${where}.passthrough must be an array of environment variable names or PREFIX_* patterns.`);
  }
  const entries: string[] = [];
  passthrough.forEach((entry, index) => {
    if (typeof entry !== 'string') {
      throw new ConfigError(`${where}.passthrough[${index}] must be a string (a variable name or PREFIX_* pattern).`);
    }
    const problem = passthroughEntryProblem(entry);
    if (problem !== undefined) {
      throw new ConfigError(`${where}.passthrough[${index}] (${JSON.stringify(boundedKey(entry))}) ${problem}.`);
    }
    entries.push(entry);
  });
  return { passthrough: entries };
}

type HookEvent = (typeof HOOK_EVENTS)[number];

function hooksField(value: unknown, configPath: string): ToolHooksConfig {
  const where = `${configPath}: "hooks"`;
  if (!isRecord(value)) throw new ConfigError(`${where} must be an object.`);

  for (const key of Object.keys(value)) {
    if (!HOOK_EVENTS.includes(key as HookEvent)) {
      throw new ConfigError(
        `${where}.${key} is not supported. Expected ${HOOK_EVENTS.join(', ')}.`,
      );
    }
  }

  const result: Partial<Record<HookEvent, ToolHookGroup[]>> = {};
  for (const event of HOOK_EVENTS) {
    const groups = value[event];
    if (groups === undefined) continue;
    if (!Array.isArray(groups)) {
      throw new ConfigError(`${where}.${event} must be an array of matcher groups.`);
    }
    result[event] = groups.map((group, index) =>
      hookGroupField(group, `${where}.${event}[${index}]`),
    );
  }
  return result;
}

function hookGroupField(value: unknown, where: string): ToolHookGroup {
  if (!isRecord(value)) throw new ConfigError(`${where} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== 'matcher' && key !== 'hooks') {
      throw new ConfigError(`${where}.${key} is not supported. Expected matcher or hooks.`);
    }
  }

  const matcher = value['matcher'];
  if (typeof matcher !== 'string' || matcher.trim() === '') {
    throw new ConfigError(`${where}.matcher must be a nonblank string.`);
  }

  const hooks = value['hooks'];
  if (!Array.isArray(hooks) || hooks.length === 0) {
    throw new ConfigError(`${where}.hooks must be a nonempty array of command hooks.`);
  }

  return {
    matcher,
    hooks: hooks.map((hook, index) => hookCommandField(hook, `${where}.hooks[${index}]`)),
  };
}

function hookCommandField(value: unknown, where: string): ToolHookCommand {
  if (!isRecord(value)) throw new ConfigError(`${where} must be an object.`);
  for (const key of Object.keys(value)) {
    if (key !== 'type' && key !== 'command') {
      throw new ConfigError(`${where}.${key} is not supported. Expected type or command.`);
    }
  }
  if (value['type'] !== 'command') {
    throw new ConfigError(`${where}.type must be "command".`);
  }
  const command = value['command'];
  if (typeof command !== 'string' || command.trim() === '') {
    throw new ConfigError(`${where}.command must be a nonblank string.`);
  }
  return { type: 'command', command };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validates `permissionRules`. A typo here is not harmless in either direction:
 * an unparseable rule would silently never match (the user believes they are no
 * longer being asked — or, for `deny` (SER-076), that a call is forbidden when
 * it is not), so it is rejected like every other bad config value.
 */
function permissionRulesFields(value: unknown, configPath: string): { allow: string[]; deny: string[] } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ConfigError(
      `${configPath}: "permissionRules" must be an object, e.g. { "allow": ["bash:pnpm *"] }.`,
    );
  }
  const record = value as Record<string, unknown>;
  return {
    allow: ruleListField(record['allow'], 'allow', configPath),
    deny: ruleListField(record['deny'], 'deny', configPath),
  };
}

/** One of the two rule arrays, absent meaning empty; same grammar for both. */
function ruleListField(list: unknown, field: 'allow' | 'deny', configPath: string): string[] {
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    throw new ConfigError(`${configPath}: "permissionRules.${field}" must be an array of rule strings.`);
  }

  for (const entry of list) {
    if (typeof entry !== 'string' || !isValidRule(entry)) {
      throw new ConfigError(
        `${configPath}: ${JSON.stringify(entry)} in "${field}" is not a permission rule. ` +
          `Use "<tool>" for a whole tool or "<tool>:<pattern>" for a wildcard, ` +
          `e.g. "bash:pnpm *" or "fileEditor:src/**".`,
      );
    }
  }
  return [...(list as string[])];
}

export const PERMISSION_RULES_FILENAME = 'permission-rules.json';
export const HOOKS_FILENAME = 'hooks.json';

export function permissionRulesPath(projectRoot: string): string {
  return path.join(userProjectDir(projectRoot), PERMISSION_RULES_FILENAME);
}

export function globalHooksPath(): string {
  return path.join(userDarwinDir(), HOOKS_FILENAME);
}

export function projectHooksPath(projectRoot: string): string {
  return path.join(darwinDir(projectRoot), HOOKS_FILENAME);
}

export interface HookShadowNotice {
  layer: string;
  directory: string;
  shadowed: string[];
}

export type ToolHookPolicyLayer =
  | { readonly dialect: 'native'; readonly file: string; readonly hooks: ToolHooksConfig }
  | { readonly dialect: 'codex'; readonly file: string; readonly hooks: CodexHooksConfig };

export interface ProjectPolicy {
  allowRules: string[];
  /**
   * Configured deny-rules (SER-076), same grammar as {@link allowRules}, from the
   * same file's `deny` array. Absent means empty. Only the file writes them: the
   * grant and revoke writers below carry them through unchanged.
   */
  denyRules: string[];
  hooks: ToolHooksConfig | undefined;
  codexHooks: CodexHooksConfig | undefined;
  toolHookLayers: readonly ToolHookPolicyLayer[];
  hookSources: string[];
  hookShadowNotices: HookShadowNotice[];
  legacyRules: boolean;
}

/**
 * Which repository-supplied layers {@link loadProjectPolicy} arms (SER-090).
 *
 * `armed` (the default, and what every caller before workspace trust got) reads the
 * project hook roots and the legacy `.darwin/config.json` `permissionRules`
 * fallback. `held` skips exactly those — the user-owned global hook roots and the
 * user-owned `permission-rules.json` still load — without reading or validating the
 * skipped files, so an untrusted checkout can neither run a hook command nor fail
 * startup with a malformed one. Nothing is an error here: holding a layer back is a
 * decision the user made, stated by the drivers, not a failure.
 */
export interface ProjectPolicyOptions {
  projectLayers?: 'armed' | 'held';
}

/** Loads project-scoped rules and all executable hook extension layers. */
export async function loadProjectPolicy(
  projectRoot: string,
  options: ProjectPolicyOptions = {},
): Promise<ProjectPolicy> {
  const held = options.projectLayers === 'held';
  const primaryRules = permissionRulesPath(projectRoot);
  const legacyProject = path.join(darwinDir(projectRoot), CONFIG_FILENAME);
  const primaryRecord = await readOptionalRecord(primaryRules);
  const legacyRecord = primaryRecord === undefined && !held ? await readOptionalRecord(legacyProject) : undefined;
  const { allow: allowRules, deny: denyRules } = primaryRecord === undefined
    ? legacyRecord?.['permissionRules'] === undefined
      ? { allow: [], deny: [] }
      : permissionRulesFields(legacyRecord['permissionRules'], legacyProject)
    : permissionRulesFields(primaryRecord, primaryRules);

  // Load in policy order. Besides making failure selection deterministic when
  // several active files are invalid, this keeps diagnostics aligned with the
  // exact Pre wrapper order stated to the user.
  const loaded: LoadedHookLayer[] = [];
  for (const layer of hookExtensionRoots(projectRoot)) {
    if (held && layer.scope === 'project') continue;
    loaded.push(await loadHookLayer(layer, projectRoot));
  }
  const active = loaded.flatMap((layer) => layer.sources);
  const portable = loaded.flatMap((layer) => layer.codexSources);
  const preToolUse = active.flatMap((source) => source.hooks.PreToolUse ?? []);
  const postToolUse = [...active].reverse().flatMap((source) => source.hooks.PostToolUse ?? []);
  const turnComplete = active.flatMap((source) => source.hooks.TurnComplete ?? []);
  const permissionRequest = active.flatMap((source) => source.hooks.PermissionRequest ?? []);
  const hooks = active.length === 0 ? undefined : {
    ...(preToolUse.length === 0 ? {} : { PreToolUse: preToolUse }),
    ...(postToolUse.length === 0 ? {} : { PostToolUse: postToolUse }),
    ...(turnComplete.length === 0 ? {} : { TurnComplete: turnComplete }),
    ...(permissionRequest.length === 0 ? {} : { PermissionRequest: permissionRequest }),
  };
  const codexHooks = portable.length === 0 ? undefined : Object.fromEntries(
    CODEX_HOOK_EVENTS.flatMap((event) => {
      const groups = event === 'PostToolUse'
        ? [...portable].reverse().flatMap((source) => source.hooks[event] ?? [])
        : portable.flatMap((source) => source.hooks[event] ?? []);
      return groups.length === 0 ? [] : [[event, groups]];
    }),
  ) as CodexHooksConfig;
  return {
    allowRules,
    denyRules,
    hooks,
    codexHooks,
    toolHookLayers: loaded.flatMap((layer) => [
      ...layer.codexSources.map((source) => ({ dialect: 'codex', file: source.file, hooks: source.hooks } as const)),
      ...layer.sources.map((source) => ({ dialect: 'native', file: source.file, hooks: source.hooks } as const)),
    ]),
    hookSources: loaded.flatMap((layer) => [
      ...layer.codexSources.map((source) => source.file),
      ...layer.sources.map((source) => source.file),
    ]),
    hookShadowNotices: loaded.flatMap((layer) => layer.notice === undefined ? [] : [layer.notice]),
    legacyRules: primaryRecord === undefined && legacyRecord?.['permissionRules'] !== undefined,
  };
}

interface ActiveHookSource {
  file: string;
  hooks: ToolHooksConfig;
}

interface ActiveCodexHookSource {
  file: string;
  hooks: CodexHooksConfig;
}

interface LoadedHookLayer {
  sources: ActiveHookSource[];
  codexSources: ActiveCodexHookSource[];
  notice?: HookShadowNotice;
}

async function loadHookLayer(layer: ExtensionRoot, projectRoot: string): Promise<LoadedHookLayer> {
  const codexSources: ActiveCodexHookSource[] = [];
  if (layer.kind === 'agents') {
    const portableFile = path.join(layer.root, HOOKS_FILENAME);
    try {
      const portableRecord = await readOptionalRecord(portableFile);
      if (portableRecord !== undefined) {
        codexSources.push({ file: portableFile, hooks: decodeCodexHooks(portableRecord, portableFile) });
      }
    } catch (error) {
      if (error instanceof ConfigError) throw error;
      throw new ConfigError(`${portableFile} could not be loaded: ${describe(error)}`);
    }
  }
  const directory = path.join(layer.root, 'hooks');
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (!isFileNotFound(error)) throw new ConfigError(`${directory} could not be loaded: ${describe(error)}`);
    entries = [];
  }

  const jsonEntries = entries
    .filter((entry) => path.extname(entry.name).toLowerCase() === '.json')
    .sort((left, right) => left.name.localeCompare(right.name));
  const sources: ActiveHookSource[] = [];
  for (const entry of jsonEntries) {
    const discovered = path.join(directory, entry.name);
    try {
      if (!entry.isFile() && !entry.isSymbolicLink()) {
        throw new Error('hook JSON entry is not a regular file or a symbolic link');
      }
      if (entry.isSymbolicLink()) {
        const target = await realpath(discovered);
        if (!(await lstat(target)).isFile()) throw new Error(`symlink target is not a regular file: ${target}`);
      }
      // Validate and report the configured direct-child path, not only its current
      // target. This also avoids pinning a later policy read to a stale symlink.
      const record = await readRequiredRecord(discovered);
      sources.push({ file: discovered, hooks: hooksField(record, discovered) });
    } catch (error) {
      if (error instanceof ConfigError) {
        throw new ConfigError(`${discovered} could not be loaded: ${error.message}`);
      }
      throw new ConfigError(`${discovered} could not be loaded: ${describe(error)}`);
    }
  }

  if (layer.kind === 'agents') return { sources, codexSources };
  const legacyFile = layer.scope === 'global' ? globalHooksPath() : projectHooksPath(projectRoot);
  // Read-only inspection: never create `~/.darwin` on the policy path either.
  const configFile = layer.scope === 'global' ? configFilePath() : path.join(darwinDir(projectRoot), CONFIG_FILENAME);
  const legacyFileExists = await pathExists(legacyFile);
  if (sources.length > 0) {
    // Shadowed legacy input is notice-only. In particular, an invalid project
    // migration file cannot veto the authoritative directory policy. The global
    // config has already been parsed by loadConfig(), so it is safe to inspect;
    // the project migration file may be malformed and remains notice-only.
    const embeddedExists = layer.scope === 'global'
      ? (await readOptionalRecord(configFile))?.['hooks'] !== undefined
      : await readOptionalRecord(configFile)
        .then((record) => record?.['hooks'] !== undefined)
        .catch(() => false);
    const shadowed = [legacyFileExists ? legacyFile : undefined, embeddedExists ? `${configFile}: hooks` : undefined]
      .filter((value): value is string => value !== undefined);
    return {
      sources,
      codexSources,
      ...(shadowed.length === 0 ? {} : {
        notice: { layer: `${layer.scope} .darwin`, directory, shadowed },
      }),
    };
  }

  if (legacyFileExists) {
    const record = await readRequiredRecord(legacyFile);
    return { sources: [{ file: legacyFile, hooks: hooksField(record, legacyFile) }], codexSources };
  }
  const configRecord = await readOptionalRecord(configFile);
  const embedded = hooksFromRecord(configRecord, configFile);
  return embedded === undefined
    ? { sources: [], codexSources }
    : { sources: [{ file: configFile, hooks: embedded }], codexSources };
}

async function readRequiredRecord(file: string): Promise<Record<string, unknown>> {
  const record = await readOptionalRecord(file);
  if (record === undefined) throw new ConfigError(`${file} does not exist.`);
  return record;
}

/** One repository-supplied hook source as the workspace-trust inventory lists it (SER-090). */
export interface ProjectHookSourceInventory {
  file: string;
  dialect: 'native' | 'codex';
  /** Command hooks per event, in the file's own dialect vocabulary; events with none are absent. */
  eventCounts: Record<string, number>;
}

/**
 * What a checkout's `.darwin`/`.agents` roots would arm if the project were trusted
 * (SER-090): the same `loadHookLayer` parse `loadProjectPolicy` activates from, over
 * the *project* roots only, with nothing activated — no runner is built and no
 * command runs. One grammar: a file this lists is exactly a file the policy would
 * load, and a file the policy rejects is listed under `problems` with the loader's own
 * message, because a checkout that carries an unparseable hook file still carries
 * executable configuration the user should see before trusting it. The legacy
 * `.darwin/config.json` rule fallback is inventoried only when it would be *in force*
 * — the user-owned `permission-rules.json` makes it inert, and an inert layer grants
 * nothing to consent to.
 */
export interface ProjectPolicyInventory {
  hookSources: ProjectHookSourceInventory[];
  /** Project hook layers the loader refused, by root: still repository-supplied, stated as unreadable. */
  problems: { file: string; problem: string }[];
  legacyRules: { file: string; allow: number; deny: number } | undefined;
}

export async function inventoryProjectPolicy(projectRoot: string): Promise<ProjectPolicyInventory> {
  const hookSources: ProjectHookSourceInventory[] = [];
  const problems: { file: string; problem: string }[] = [];
  for (const layer of hookExtensionRoots(projectRoot)) {
    if (layer.scope !== 'project') continue;
    try {
      const loaded = await loadHookLayer(layer, projectRoot);
      for (const source of loaded.codexSources) {
        hookSources.push({ file: source.file, dialect: 'codex', eventCounts: countHooks(source.hooks) });
      }
      for (const source of loaded.sources) {
        hookSources.push({ file: source.file, dialect: 'native', eventCounts: countHooks(source.hooks) });
      }
    } catch (error) {
      problems.push({ file: layer.root, problem: describe(error) });
    }
  }

  let legacyRules: ProjectPolicyInventory['legacyRules'];
  const legacyProject = path.join(darwinDir(projectRoot), CONFIG_FILENAME);
  try {
    const primaryRecord = await readOptionalRecord(permissionRulesPath(projectRoot));
    const legacyRecord = primaryRecord === undefined ? await readOptionalRecord(legacyProject) : undefined;
    if (legacyRecord?.['permissionRules'] !== undefined) {
      const { allow, deny } = permissionRulesFields(legacyRecord['permissionRules'], legacyProject);
      legacyRules = { file: legacyProject, allow: allow.length, deny: deny.length };
    }
  } catch (error) {
    problems.push({ file: legacyProject, problem: describe(error) });
  }
  return { hookSources, problems, legacyRules };
}

/** Command hooks per event — the count the inventory shows, never the commands themselves. */
function countHooks(hooks: ToolHooksConfig | CodexHooksConfig): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const [event, groups] of Object.entries(hooks) as [string, readonly { readonly hooks: readonly unknown[] }[] | undefined][]) {
    if (groups === undefined) continue;
    const total = groups.reduce((sum, group) => sum + group.hooks.length, 0);
    if (total > 0) counts[event] = total;
  }
  return counts;
}

async function pathExists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (isFileNotFound(error)) return false;
    throw new ConfigError(`${file} could not be inspected: ${describe(error)}`);
  }
}

async function hookDirectoryHasJson(extensionRoot: string): Promise<boolean> {
  try {
    const entries = await readdir(path.join(extensionRoot, 'hooks'), { withFileTypes: true });
    // Any direct *.json entry makes the directory authoritative. loadHookLayer()
    // then validates its type/target and fails closed instead of reviving legacy
    // policy because the malformed entry happened not to be a regular file.
    return entries.some((entry) => path.extname(entry.name).toLowerCase() === '.json');
  } catch (error) {
    if (isFileNotFound(error)) return false;
    throw new ConfigError(`${path.join(extensionRoot, 'hooks')} could not be loaded: ${describe(error)}`);
  }
}

/**
 * Adds one project-scoped allow rule, promoting legacy rules on first write.
 *
 * `options.projectLayers: 'held'` (SER-090) keeps the promotion from ever copying a
 * *committed* `.darwin/config.json` rule set into the user-owned file: in an untrusted
 * project the legacy fallback was never in force, so the first write starts from the
 * empty list — exactly what the gate was honouring.
 */
export async function appendAllowRule(
  projectRoot: string,
  rule: string,
  options: ProjectPolicyOptions = {},
): Promise<void> {
  if (!isValidRule(rule)) {
    throw new ConfigError(`Refusing to save ${JSON.stringify(rule)}: it is not a permission rule.`);
  }
  const policy = await loadProjectPolicy(projectRoot, options);
  const allow = [...policy.allowRules];
  if (!allow.includes(rule)) allow.push(rule);
  await writeConfigRecord(permissionRulesPath(projectRoot), rulesRecord(allow, policy.denyRules));
}

/**
 * Persists a revocation: removes the given rules from the project-scoped file,
 * promoting legacy rules on first write exactly like {@link appendAllowRule}.
 *
 * Filter-only by construction — what is written is the set the loader already
 * reported as in force, minus the revoked rules. There is no path through here
 * that can add or rewrite a rule, so a bug in a caller costs at most an extra
 * prompt, never a silent widening. Deny-rules (SER-076) pass through untouched:
 * this writer never sees them as a target.
 */
export async function removeAllowRules(
  projectRoot: string,
  rules: readonly string[],
  options: ProjectPolicyOptions = {},
): Promise<void> {
  const policy = await loadProjectPolicy(projectRoot, options);
  const allow = policy.allowRules.filter((rule) => !rules.includes(rule));
  await writeConfigRecord(permissionRulesPath(projectRoot), rulesRecord(allow, policy.denyRules));
}

/**
 * The rules file as written by the two session writers: the allow list, plus
 * the loaded deny list when there is one. Omitted when empty so a file that never
 * had a `deny` key is rewritten byte for byte as before SER-076.
 */
function rulesRecord(allow: readonly string[], deny: readonly string[]): Record<string, unknown> {
  return deny.length === 0 ? { allow } : { allow, deny };
}

function hooksFromRecord(record: Record<string, unknown> | undefined, file: string): ToolHooksConfig | undefined {
  return record?.['hooks'] === undefined ? undefined : hooksField(record['hooks'], file);
}

async function readOptionalRecord(file: string): Promise<Record<string, unknown> | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!isRecord(parsed)) throw new Error('top-level value must be an object');
    return parsed;
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw new ConfigError(`${file} could not be loaded: ${describe(error)}`);
  }
}

/**
 * Persists `thinkingEffort` in `~/.darwin/config.json`, so a level chosen with
 * `/effort` is still in effect next session.
 *
 * In the array form the level is written into the *enabled* entry, not the root:
 * `thinkingEffort` is model-scoped, and a root-level copy would be rejected on
 * the next load as a stray model key — turning a convenience into a config that
 * refuses to start.
 *
 * Merged into the raw JSON for the same reason as {@link appendAllowRule}: writing
 * back a loaded {@link AppConfig} would freeze today's defaults into the user's
 * file and drop any key this version does not know about. The caller has already
 * applied the level to the running model, so a failed write costs the memory of
 * the choice and nothing else — which is why this throws rather than swallowing.
 */
export async function saveThinkingEffort(projectRoot: string, effort: ThinkingEffort): Promise<void> {
  if (!isThinkingEffort(effort)) {
    throw new ConfigError(`Refusing to save ${JSON.stringify(effort)}: it is not a thinking effort level.`);
  }

  const file = configFilePath();
  await updateConfigFile(file, (record) => {
    // Reuses the loader's own selection so the level cannot land on a different
    // entry than the session is running: one rule for "which model is enabled".
    const entries = record['models'] === undefined ? undefined : modelEntries(record, file);
    const target = entries === undefined ? record : entries[selectEnabledIndex(entries, file)];
    (target as Record<string, unknown>)['thinkingEffort'] = effort;
  });
}

/**
 * Moves `enable: true` to the entry at `index`, switching every other entry off,
 * so a `/model` change is still in effect next session.
 *
 * Writes `false` explicitly rather than deleting the key: an entry that visibly
 * says `"enable": false` is the switch this format is built around, and a file
 * where the off entries simply lack the key reads as if they were never
 * considered.
 *
 * With no config file, `/model` is switching the built-in catalogue, so the first
 * switch materializes that catalogue as a `models` array. A present flat or empty
 * file remains explicit user configuration and is never converted implicitly.
 *
 * Raw-JSON merge and throw-don't-swallow for the same reasons as
 * {@link saveThinkingEffort}: the caller has already switched the live model, so a
 * failed write costs only the memory of the choice.
 */
export async function saveEnabledModel(projectRoot: string, index: number): Promise<void> {
  const file = configFilePath();
  await updateConfigFile(file, (record, existed) => {
    if (record['models'] === undefined) {
      if (existed) {
        throw new ConfigError(
          `${file} configures a single model, so there is nothing to switch between. ` +
            `Move it into a "models" array to keep more than one configuration.`,
        );
      }
      record['models'] = DEFAULT_MODELS.map((fields, choiceIndex) => ({
        ...fields,
        enable: choiceIndex === index,
      }));
    }

    const entries = modelEntries(record, file);
    const target = entries[index];
    if (target === undefined) {
      throw new ConfigError(`${file}: there is no models[${index}] to enable (${entries.length} entries).`);
    }

    for (const entry of entries) entry['enable'] = entry === target;
  });
}

/** Writes the config file back, creating `.darwin/` when this is the first write. */
async function writeConfigRecord(file: string, record: Record<string, unknown>): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
}

/** The config file as a plain object, plus whether a user-owned file existed. */
async function readConfigRecord(
  file: string,
): Promise<{ record: Record<string, unknown>; existed: boolean }> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (error) {
    if (isFileNotFound(error)) return { record: {}, existed: false };
    throw new ConfigError(`Could not read ${file}: ${describe(error)}`);
  }

  if (raw.trim() === '') return { record: {}, existed: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new ConfigError(`${file} is not valid JSON: ${describe(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`${file} must contain a JSON object.`);
  }
  return { record: parsed as Record<string, unknown>, existed: true };
}

/**
 * Builds the SDK model for the configured provider.
 *
 * Anthropic and OpenAI live behind dynamic imports because their model modules
 * require peer dependencies (`@anthropic-ai/sdk`, `openai`) that a Bedrock-only
 * install does not have. A static import would break the default setup.
 */
/** Internal side-call transport policy, never a user config or an Agent retry policy. */
export interface ModelCallOptions {
  readonly singleAttempt?: boolean;
  readonly cancelSignal?: AbortSignal;
}

export async function createModelFromConfig(config: AppConfig, call: ModelCallOptions = {}): Promise<Model> {
  switch (config.provider) {
    case 'bedrock':
      return createBedrockModel(config, call);
    case 'anthropic':
      return createAnthropicModel(config, call);
    case 'openai':
      return createOpenAIModel(config, call);
  }
}

function createBedrockModel(config: AppConfig, call: ModelCallOptions): Model {
  if (!BEDROCK_PROFILE_PREFIXES.some((prefix) => config.model.startsWith(prefix))) {
    throw new ConfigError(
      `Bedrock model ${JSON.stringify(config.model)} is not a cross-region inference profile. ` +
        `Prefix it with one of ${BEDROCK_PROFILE_PREFIXES.join(', ')} ` +
        `(e.g. "us.anthropic.claude-sonnet-4-6"). List yours with: ` +
        `aws bedrock list-inference-profiles --region ${resolveRegion(config.region)}`,
    );
  }
  const cacheConfig = bedrockCacheConfig(planPromptCache(config));
  const thinking = claudeThinkingFields(planThinking(config));
  const region = resolveRegion(config.region);
  return new BedrockModel({
    region,
    modelId: config.model,
    maxTokens: config.maxTokens,
    ...configuredContextWindow(config),
    // `/context` and proactive context management use Bedrock's native
    // CountTokensCommand. The SDK caches unsupported/IAM failures and falls back
    // to its character heuristic, so enabling this cannot break later turns.
    useNativeTokenCount: true,
    // Idle timeout for the response stream: no bytes for this long fails the
    // request as a TimeoutError. Always passed explicitly — the SDK's own 120s
    // default has been outlived by real turns, so darwin owns the number.
    clientConfig: {
      requestHandler: { requestTimeout: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS },
      ...(call.singleAttempt && { maxAttempts: 1 }),
      // With AWS_BEARER_TOKEN_BEDROCK present the AWS SDK itself prefers the bearer
      // scheme. Darwin only steers it, per request, back to SigV4 while the token is a
      // short-term key that is expired or bound to another region (a certain 403).
      // Absent the variable nothing is passed, so AWS_AUTH_SCHEME_PREFERENCE applies.
      ...(BEDROCK_BEARER_TOKEN_ENV in process.env && {
        authSchemePreference: async () => (bedrockBearerTokenFor(region) === undefined ? ['sigv4'] : ['httpBearerAuth']),
      }),
    },
    // Appends a cache point after the tool schemas and to the last user message on
    // every request. Omitted entirely when caching is off, since `strategy: 'auto'`
    // on a model that cannot cache makes the SDK warn straight to the console.
    ...(cacheConfig !== undefined && { cacheConfig }),
    // Adaptive thinking plus its effort level. The SDK drops the `thinking` key by
    // itself when a request forces tool use, which Bedrock refuses to combine with
    // thinking — so this is safe to set once for the whole session.
    ...(thinking !== undefined && { additionalRequestFields: thinking }),
  });
}

async function createAnthropicModel(config: AppConfig, call: ModelCallOptions): Promise<Model> {
  // Config is validated before the import: a mistake in the user's own file is
  // reported whether or not the optional peer dependency happens to be installed.
  const apiKey = readApiKey(config);
  // Without `apiKeyEnv` the client falls back to ANTHROPIC_API_KEY on its own, but
  // when that is empty too it throws a bare Error from the constructor; refusing
  // here keeps a missing credential inside the ConfigError boundary.
  if (apiKey === undefined) {
    const conventional = process.env[ANTHROPIC_API_KEY_ENV];
    if (conventional === undefined || conventional === '') {
      throw new ConfigError(
        `Provider "anthropic" needs an API key: set ${ANTHROPIC_API_KEY_ENV} or name another environment variable with "apiKeyEnv".`,
      );
    }
  }
  const baseURL = resolveAnthropicBaseUrl(config);
  const { AnthropicModel } = await importProviderModule<typeof import('@strands-agents/sdk/models/anthropic')>(
    '@strands-agents/sdk/models/anthropic',
    'anthropic',
    '@anthropic-ai/sdk',
  );
  // `params` is merged into the request body verbatim, which is how the same two
  // adaptive-thinking fields reach the native API — it has no dedicated option.
  const thinking = claudeThinkingFields(planThinking(config));
  const cacheConfig = anthropicCacheConfig(planPromptCache(config));
  return new AnthropicModel({
    modelId: config.model,
    maxTokens: config.maxTokens,
    ...configuredContextWindow(config),
    ...(apiKey !== undefined && { apiKey }),
    // Tools, system prompt and last user message, one TTL — the same three cache
    // points Bedrock gets; omitted entirely when caching is off.
    ...(cacheConfig !== undefined && { cacheConfig }),
    // The pinned provider does not forward StreamOptions.cancelSignal. The
    // client's supported middleware carries only the scoped parent stream
    // signal; outside that scope (children/counting) it delegates unchanged.
    clientConfig: {
      ...(baseURL !== undefined && { baseURL }),
      ...(call.singleAttempt && { maxRetries: 0 }),
      middleware: [call.cancelSignal === undefined ? modelStreamMiddleware : (request, next, context) => {
        const signal = AbortSignal.any([call.cancelSignal!, ...(request.signal ? [request.signal] : [])]);
        if (context.options !== undefined) context.options.signal = signal;
        return next({ ...request, signal });
      }],
    },
    ...(thinking !== undefined && { params: thinking as Record<string, unknown> }),
  });
}

async function createOpenAIModel(config: AppConfig, call: ModelCallOptions): Promise<Model> {
  const { OpenAIModel } = await importProviderModule<typeof import('@strands-agents/sdk/models/openai')>(
    '@strands-agents/sdk/models/openai',
    'openai',
    'openai',
  );
  const api = openaiApiMode(config);
  const params = openaiThinkingParams(planThinking(config), api);

  // Mantle derives both the base URL and the credential, so it replaces the API
  // key rather than joining it — the SDK rejects being given both. The region is
  // resolved here rather than left to the SDK's own env lookup so a run cannot
  // use a different region than the rest of darwin reports: the Mantle catalog is
  // per-region (`openai.gpt-5.6-sol` is us-east-1 only) and a wrong region shows
  // up as a 404 naming the model, never the region. The runtime endpoint is the
  // same shape built by darwin (the SDK has no switch for it): the region names
  // the host, the credential is the same minted bearer token.
  const client =
    config.bedrockMantle === true
      ? { bedrockMantleConfig: { region: resolveRegion(config.region) } }
      : config.bedrockRuntime === true
        ? await bedrockRuntimeClient(resolveRegion(config.region))
        : config.headersCommand !== undefined
          ? createHeadersCommandClient(config.headersCommand, config.baseUrl!, call.cancelSignal)
          : { ...optionalApiKey(readApiKey(config)), ...(config.baseUrl === undefined ? {} : { clientConfig: { baseURL: config.baseUrl } }) };

  // The user's window beats darwin's Mantle table, which beats the SDK's own.
  const contextWindowLimit = config.contextWindowLimit ?? openAIContextWindowLimit(config.model);
  const options = {
    modelId: config.model,
    maxTokens: config.maxTokens,
    ...(contextWindowLimit === undefined ? {} : { contextWindowLimit }),
    ...client,
    ...(call.singleAttempt && { clientConfig: { ...('clientConfig' in client ? client.clientConfig : {}), maxRetries: 0 } }),
    ...(params !== undefined && { params }),
  };

  // Branched on the literal rather than passing `api` through: `OpenAIModelOptions`
  // is discriminated on it, and a union-typed `api` would widen the options to the
  // point where a chat-only field on a responses config no longer fails to compile.
  const model = api === 'responses' ? new OpenAIModel({ api: 'responses', ...options }) : new OpenAIModel({ api: 'chat', ...options });
  return config.headersCommand === undefined ? model : protectHeadersCommandModel(model);
}

/** Which OpenAI API this config speaks. Chat Completions unless asked otherwise. */
function openaiApiMode(config: AppConfig): OpenAIApiMode {
  return config.openaiApi ?? 'chat';
}

/** The `apiKey` option, or nothing — each provider SDK has its own env fallback. */
function optionalApiKey(apiKey: string | undefined): { apiKey?: string } {
  return apiKey === undefined ? {} : { apiKey };
}

/**
 * AWS region identifiers such as `us-east-1`, `ap-southeast-1`, `us-gov-east-1`.
 * Anchored so a malformed region (`@`, `:`, `/`, `#`) cannot re-point the runtime
 * URL below at a non-AWS host and leak the minted bearer token — the same guard
 * the SDK applies to its Mantle URL, mirrored because darwin builds this one.
 */
const VALID_AWS_REGION = /^[a-z]{2}(-[a-z]+)+-[0-9]+$/;

/** The OpenAI-compatible surface of the Bedrock runtime endpoint in `region`. */
export function bedrockRuntimeOpenAIBaseUrl(region: string): string {
  if (!VALID_AWS_REGION.test(region)) {
    throw new ConfigError(`"region" ${JSON.stringify(region)} is not an AWS region identifier (expected e.g. us-west-2).`);
  }
  return `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`;
}

/**
 * The client options for {@link AppConfig.bedrockRuntime}: the runtime base URL
 * plus an `apiKey` *setter* that sends AWS_BEARER_TOKEN_BEDROCK when it is usable
 * for `region`, else mints a fresh short-term Bedrock bearer token per
 * request from the standard AWS credential chain — the same generator the SDK's
 * Mantle path loads, imported lazily for the same reason (a Claude-only install
 * never pays for the credential providers at startup).
 */
async function bedrockRuntimeClient(region: string): Promise<{ apiKey: () => Promise<string>; clientConfig: { baseURL: string } }> {
  const baseURL = bedrockRuntimeOpenAIBaseUrl(region);
  const { getTokenProvider } = await importProviderModule<typeof import('@aws/bedrock-token-generator')>(
    '@aws/bedrock-token-generator',
    'openai',
    '@aws/bedrock-token-generator',
  );
  const provideToken = getTokenProvider({ region });
  return {
    apiKey: async () => {
      // A usable AWS_BEARER_TOKEN_BEDROCK wins over minting; re-checked per request
      // so a short-term key that expires mid-session falls back to the chain.
      const envToken = bedrockBearerTokenFor(region);
      if (envToken !== undefined) return envToken;
      try {
        return await provideToken();
      } catch (cause) {
        throw new Error(
          `failed to mint a Bedrock bearer token for region '${region}' | verify your AWS credentials and network connectivity`,
          { cause },
        );
      }
    },
    clientConfig: { baseURL },
  };
}

/**
 * The `contextWindowLimit` option, or nothing — so an absent field leaves the SDK's
 * own table lookup exactly as it was (`exactOptionalPropertyTypes` forbids passing
 * `undefined` explicitly).
 */
function configuredContextWindow(config: AppConfig): { contextWindowLimit?: number } {
  return config.contextWindowLimit === undefined ? {} : { contextWindowLimit: config.contextWindowLimit };
}

/**
 * Reconfigures a live model to think at `effort`, returning what it will actually
 * do (the level may be clamped — see `src/agent/thinking.ts`).
 *
 * Reconfiguration rather than reconstruction, because the point of `/effort` is to
 * change depth *without* losing the conversation: `Model.updateConfig()` merges
 * into the existing config, so the region, cache config and token budget the model
 * was built with all stay as they were.
 *
 * The provider switch lives here because this file is the only one that names a
 * provider; the fields themselves come from `src/agent/thinking.ts`.
 */
export function applyThinkingEffort(model: Model, config: AppConfig, effort: ThinkingEffort): ThinkingPlan {
  const plan = planThinking(config, effort);
  // Both keys are provider-specific extensions of BaseModelConfig, which is all
  // the abstract `Model` exposes; the cast is safe because the provider is known.
  const updatable = model as Model<ThinkingModelConfig>;

  switch (config.provider) {
    case 'bedrock':
      // Assigning undefined clears it: updateConfig spreads over the old config.
      updatable.updateConfig({ additionalRequestFields: claudeThinkingFields(plan) });
      break;
    case 'anthropic':
      updatable.updateConfig({ params: claudeThinkingFields(plan) as Record<string, unknown> | undefined });
      break;
    case 'openai':
      updatable.updateConfig({ params: openaiThinkingParams(plan, openaiApiMode(config)) });
      break;
  }
  return plan;
}

/**
 * The provider-config fields {@link applyThinkingEffort} writes. Declared here
 * rather than imported: `AnthropicModelConfig` and `OpenAIModelConfig` live in
 * modules whose type declarations pull in the optional peer dependencies, so
 * importing them would break `tsc` on a Bedrock-only install.
 */
interface ThinkingModelConfig extends BaseModelConfig {
  /** Bedrock: merged into the Converse request body. */
  additionalRequestFields?: JSONValue | undefined;
  /** Anthropic / OpenAI: merged into the native request body. */
  params?: Record<string, unknown> | undefined;
}

/** Turns a missing peer dependency into an actionable install instruction. */
async function importProviderModule<T>(specifier: string, provider: Provider, peerDep: string): Promise<T> {
  try {
    return (await import(specifier)) as T;
  } catch (error) {
    throw new ConfigError(
      `Provider "${provider}" needs the ${peerDep} package, which is not installed. ` +
        `Run: pnpm add ${peerDep}\nUnderlying error: ${describe(error)}`,
    );
  }
}

/**
 * Reads the API key from the env var named by `apiKeyEnv`. Returning undefined
 * is fine — each provider SDK falls back to its own conventional env var.
 */
function readApiKey(config: AppConfig): string | undefined {
  if (config.apiKeyEnv === undefined) return undefined;
  const value = process.env[config.apiKeyEnv];
  if (value === undefined || value === '') {
    throw new ConfigError(
      `Config sets apiKeyEnv to ${JSON.stringify(config.apiKeyEnv)} but that environment variable is empty.`,
    );
  }
  return value;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function isOpenAIApiMode(value: unknown): value is OpenAIApiMode {
  return typeof value === 'string' && (OPENAI_API_MODES as readonly string[]).includes(value);
}

function isPromptCacheTtl(value: unknown): value is PromptCacheTtl {
  return typeof value === 'string' && (PROMPT_CACHE_TTLS as readonly string[]).includes(value);
}

function booleanField(
  input: Record<string, unknown>,
  key: string,
  configPath: string,
): boolean | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new ConfigError(`${configPath}: "${key}" must be true or false.`);
  }
  return value;
}

function stringField(input: Record<string, unknown>, key: string, configPath: string): string | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value === '') {
    throw new ConfigError(`${configPath}: "${key}" must be a non-empty string.`);
  }
  return value;
}

/**
 * Range is checked here rather than left to the provider: an out-of-range value
 * either fails much later as an opaque service error (`maxTokens: 0`) or quietly
 * misbehaves (a `summaryRatio` above 1 summarizes more messages than exist).
 */
function numberField(
  input: Record<string, unknown>,
  key: string,
  configPath: string,
  range: { min: number; max?: number },
): number | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ConfigError(`${configPath}: "${key}" must be a finite number.`);
  }
  if (value < range.min || (range.max !== undefined && value > range.max)) {
    const bounds = range.max === undefined ? `at least ${range.min}` : `between ${range.min} and ${range.max}`;
    throw new ConfigError(`${configPath}: "${key}" must be ${bounds}, got ${value}.`);
  }
  return value;
}

function integerField(
  input: Record<string, unknown>,
  key: string,
  configPath: string,
  range: { min: number; max?: number },
): number | undefined {
  const value = numberField(input, key, configPath, range);
  if (value !== undefined && !Number.isSafeInteger(value)) {
    throw new ConfigError(`${configPath}: "${key}" must be a whole number.`);
  }
  return value;
}

function isFileNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT';
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
