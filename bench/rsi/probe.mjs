// Execute only the controller-rendered component in a fresh process. Expected
// labels never enter this process. Exercise the intervention, not a reimplementation.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const file = process.argv[2];
const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
const { RepeatedFailureGuard } = await import(pathToFileURL(file).href);
const cases = JSON.parse(readFileSync(0, 'utf8'));
const actions = cases.map(messages => {
  const guard = new RepeatedFailureGuard();
  const context = { agent: {}, invocationState: {} };
  guard.beforeInvocation(context);
  return messages.map(message => {
    guard.afterToolCall({
      ...context, tool: {}, toolUse: { name: 'fileEditor' },
      error: new Error(message), result: { status: 'error' },
    });
    return guard.beforeModelCall(context).type;
  });
});
process.stdout.write(JSON.stringify({ sha256, actions }));
