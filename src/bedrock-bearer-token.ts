/**
 * `AWS_BEARER_TOKEN_BEDROCK` — a Bedrock API key the user put in the environment.
 *
 * Darwin prefers it over the AWS credential chain on every Bedrock route it owns:
 * the native `bedrock` provider (the AWS SDK already picks the bearer scheme when
 * the variable is present; darwin only steers it away from a token that cannot
 * work) and the `bedrockRuntime` OpenAI-compatible endpoint (darwin sends the token
 * instead of minting one). Bedrock Mantle mints inside the SDK and is unchanged.
 *
 * A *short-term* key (`bedrock-api-key-` + base64 of a SigV4-presigned URL) is bound
 * to the region it was minted in and expires; sent anywhere else, or late, Bedrock
 * answers 403 "Please make sure your API Key is valid". So a short-term key is used
 * only while it is unexpired and its region is the request's, and it also supplies
 * the default region when neither config nor `AWS_REGION`/`AWS_DEFAULT_REGION`
 * names one. A long-term key carries no region and is used everywhere.
 *
 * Pure: no SDK import, no I/O beyond `process.env`. The value is never logged —
 * {@link describeBedrockBearerToken} reports only its shape.
 */

export const BEDROCK_BEARER_TOKEN_ENV = 'AWS_BEARER_TOKEN_BEDROCK';

const SHORT_TERM_PREFIX = 'bedrock-api-key-';
const VALID_AWS_REGION = /^[a-z]{2}(-[a-z]+)+-[0-9]+$/;

export interface BedrockBearerToken {
  readonly kind: 'short-term' | 'long-term';
  /** Signing region of a short-term key; undefined for a long-term key or an unreadable one. */
  readonly region?: string;
  /** Expiry of a short-term key (ms since epoch); undefined when not readable. */
  readonly expiresAt?: number;
}

/** The token text, or undefined when the variable is unset or empty. */
export function bedrockBearerTokenValue(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[BEDROCK_BEARER_TOKEN_ENV];
  return value === undefined || value.trim() === '' ? undefined : value.trim();
}

/** `20261214T083816Z` → ms since epoch. */
function parseAmzDate(value: string | null): number | undefined {
  const match = value?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s] = match.map(Number) as [number, number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** The token's shape. Never throws: an unreadable short-term key has no region/expiry. */
export function parseBedrockBearerToken(token: string): BedrockBearerToken {
  if (!token.startsWith(SHORT_TERM_PREFIX)) return { kind: 'long-term' };
  try {
    const url = new URL(`https://${Buffer.from(token.slice(SHORT_TERM_PREFIX.length), 'base64').toString('utf8')}`);
    const region = url.searchParams.get('X-Amz-Credential')?.split('/')[2];
    const issued = parseAmzDate(url.searchParams.get('X-Amz-Date'));
    const lifetime = Number(url.searchParams.get('X-Amz-Expires'));
    return {
      kind: 'short-term',
      ...(region !== undefined && VALID_AWS_REGION.test(region) && { region }),
      ...(issued !== undefined && Number.isFinite(lifetime) && lifetime > 0 && { expiresAt: issued + lifetime * 1000 }),
    };
  } catch {
    return { kind: 'short-term' };
  }
}

/** Why the token cannot be used for `region` right now, or undefined when it can. */
export function bedrockBearerTokenProblem(token: BedrockBearerToken, region: string, now = Date.now()): string | undefined {
  if (token.expiresAt !== undefined && now >= token.expiresAt) return 'expired';
  if (token.region !== undefined && token.region !== region) return `minted for ${token.region}`;
  return undefined;
}

/**
 * The token to send to Bedrock in `region` now, or undefined when the variable is
 * unset or holds a short-term key that is expired or bound to another region — the
 * caller then falls back to the AWS credential chain.
 */
export function bedrockBearerTokenFor(region: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): string | undefined {
  const value = bedrockBearerTokenValue(env);
  if (value === undefined) return undefined;
  return bedrockBearerTokenProblem(parseBedrockBearerToken(value), region, now) === undefined ? value : undefined;
}

/** The region a short-term key is bound to, for {@link resolveRegion}'s fallback. */
export function bedrockBearerTokenRegion(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = bedrockBearerTokenValue(env);
  return value === undefined ? undefined : parseBedrockBearerToken(value).region;
}

/** One `darwin doctor` line: shape, region, expiry and whether `region` will use it. Never the value. */
export function describeBedrockBearerToken(region: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()): string | undefined {
  const value = bedrockBearerTokenValue(env);
  if (value === undefined) return undefined;
  const token = parseBedrockBearerToken(value);
  const parts: string[] = [token.kind];
  if (token.region !== undefined) parts.push(token.region);
  if (token.expiresAt !== undefined) parts.push(`expires ${new Date(token.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z')}`);
  const problem = bedrockBearerTokenProblem(token, region, now);
  const verdict = problem === undefined ? `used for ${region}` : `not used for ${region} (${problem}); AWS credential chain instead`;
  return `${BEDROCK_BEARER_TOKEN_ENV}: set (${parts.join(', ')}) — ${verdict}`;
}
