/**
 * AWS_BEARER_TOKEN_BEDROCK preference — offline.
 *
 * Builds short-term keys locally (`bedrock-api-key-` + base64 of a presigned URL;
 * no real signature needed, only the query shape Bedrock mints) and a long-term
 * key, then asserts: shape parsing, the region/expiry usability rule, the region
 * fallback in `resolveRegion`, the doctor line never echoing the value, and that
 * an absent variable leaves the Bedrock client's auth preference untouched.
 *
 * The live half (the exact env token reaches Bedrock on the native and runtime
 * routes; SigV4/minting on a region mismatch) was checked by hand with a header
 * probe; it needs a valid short-term key, so it is not a standing suite.
 *
 * Run: pnpm tsx spike/verify-bedrock-bearer-token.ts
 */
import {
  BEDROCK_BEARER_TOKEN_ENV,
  bedrockBearerTokenFor,
  bedrockBearerTokenRegion,
  describeBedrockBearerToken,
  parseBedrockBearerToken,
} from '../src/bedrock-bearer-token.js';
import { createModelFromConfig, loadConfig, resolveRegion } from '../src/config.js';
import { assert, header, ownPrivateHome, report } from './shared.js';

ownPrivateHome('bedrock-bearer-token');

const ISSUED = Date.UTC(2026, 11, 14, 8, 38, 16);
function shortTerm(region: string, lifetimeSeconds = 43200): string {
  const url =
    `bedrock.amazonaws.com/?Action=CallWithBearerToken&X-Amz-Algorithm=AWS4-HMAC-SHA256` +
    `&X-Amz-Credential=AKIAEXAMPLE%2F20261214%2F${region}%2Fbedrock%2Faws4_request` +
    `&X-Amz-Date=20261214T083816Z&X-Amz-Expires=${lifetimeSeconds}&X-Amz-SignedHeaders=host&X-Amz-Signature=00&Version=1`;
  return `bedrock-api-key-${Buffer.from(url).toString('base64')}`;
}
const LONG_TERM = 'ABSKQmVkcm9ja0FQSUtleS1leGFtcGxlOnNlY3JldA==';
const EAST = shortTerm('us-east-1');
const during = ISSUED + 60_000;
const after = ISSUED + 43200 * 1000 + 1;

header('parse');
{
  const parsed = parseBedrockBearerToken(EAST);
  assert('short-term key: kind, region and expiry read', parsed.kind === 'short-term' && parsed.region === 'us-east-1' && parsed.expiresAt === ISSUED + 43200 * 1000);
  assert('long-term key: no region, no expiry', JSON.stringify(parseBedrockBearerToken(LONG_TERM)) === '{"kind":"long-term"}');
  assert('garbled short-term key never throws', parseBedrockBearerToken('bedrock-api-key-%%%').kind === 'short-term');
  const hostile = `bedrock-api-key-${Buffer.from('x/?X-Amz-Credential=a%2Fb%2Fevil.com%23%2Fbedrock').toString('base64')}`;
  assert('a non-region credential scope is not adopted as a region', parseBedrockBearerToken(hostile).region === undefined);
}

header('usability');
{
  const env = { [BEDROCK_BEARER_TOKEN_ENV]: EAST };
  assert('short-term key used in its own region', bedrockBearerTokenFor('us-east-1', env, during) === EAST);
  assert('short-term key not used in another region', bedrockBearerTokenFor('us-west-2', env, during) === undefined);
  assert('short-term key not used once expired', bedrockBearerTokenFor('us-east-1', env, after) === undefined);
  assert('long-term key used in any region', bedrockBearerTokenFor('eu-west-1', { [BEDROCK_BEARER_TOKEN_ENV]: LONG_TERM }, after) === LONG_TERM);
  assert('unset or blank variable yields nothing', bedrockBearerTokenFor('us-east-1', {}) === undefined && bedrockBearerTokenFor('us-east-1', { [BEDROCK_BEARER_TOKEN_ENV]: '  ' }) === undefined);
}

header('region fallback');
{
  const saved = { ...process.env };
  try {
    delete process.env['AWS_REGION'];
    delete process.env['AWS_DEFAULT_REGION'];
    process.env[BEDROCK_BEARER_TOKEN_ENV] = EAST;
    assert('token region fills in when nothing names a region', bedrockBearerTokenRegion() === 'us-east-1' && resolveRegion() === 'us-east-1');
    process.env['AWS_DEFAULT_REGION'] = 'eu-west-1';
    assert('AWS_DEFAULT_REGION still beats the token region', resolveRegion() === 'eu-west-1');
    assert('config region still beats everything', resolveRegion('ap-southeast-2') === 'ap-southeast-2');
    delete process.env['AWS_DEFAULT_REGION'];
    process.env[BEDROCK_BEARER_TOKEN_ENV] = LONG_TERM;
    assert('long-term key leaves the us-west-2 default', resolveRegion() === 'us-west-2');
    delete process.env[BEDROCK_BEARER_TOKEN_ENV];
    assert('no token: default unchanged', resolveRegion() === 'us-west-2');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

header('doctor line');
{
  const env = { [BEDROCK_BEARER_TOKEN_ENV]: EAST };
  const used = describeBedrockBearerToken('us-east-1', env, during)!;
  const other = describeBedrockBearerToken('us-west-2', env, during)!;
  const expired = describeBedrockBearerToken('us-east-1', env, after)!;
  assert('states shape, region, expiry and use', used === `${BEDROCK_BEARER_TOKEN_ENV}: set (short-term, us-east-1, expires 2026-12-14T20:38:16Z) — used for us-east-1`);
  assert('states a region mismatch and the fallback', other.endsWith('not used for us-west-2 (minted for us-east-1); AWS credential chain instead'));
  assert('states expiry', expired.includes('(expired)'));
  assert('never echoes the value', ![used, other, expired].some((line) => line.includes(EAST.slice(16, 40))));
  assert('absent variable: no line', describeBedrockBearerToken('us-east-1', {}) === undefined);
}

header('bedrock client auth preference');
{
  const saved = process.env[BEDROCK_BEARER_TOKEN_ENV];
  try {
    const config = await loadConfig('/tmp/darwin-bearer-token-test');
    const bedrock = { ...config, provider: 'bedrock' as const, model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0', region: 'us-west-2' };
    const preference = async (): Promise<string[]> => {
      const model = (await createModelFromConfig(bedrock)) as unknown as { _client: { config: { authSchemePreference: () => Promise<string[]> } } };
      return model._client.config.authSchemePreference();
    };
    delete process.env[BEDROCK_BEARER_TOKEN_ENV];
    assert('absent variable: SDK default preference (none set)', (await preference()).length === 0);
    process.env[BEDROCK_BEARER_TOKEN_ENV] = LONG_TERM;
    assert('usable token: bearer preferred', JSON.stringify(await preference()) === '["httpBearerAuth"]');
    process.env[BEDROCK_BEARER_TOKEN_ENV] = shortTerm('us-east-1', 10 * 365 * 86400);
    assert('token for another region: SigV4 preferred', JSON.stringify(await preference()) === '["sigv4"]');
  } finally {
    if (saved === undefined) delete process.env[BEDROCK_BEARER_TOKEN_ENV];
    else process.env[BEDROCK_BEARER_TOKEN_ENV] = saved;
  }
}

report();
