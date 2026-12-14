// A single tool-free call through the pinned Darwin model factory. No workspace,
// session, hidden tests, arbitrary source changes or tool access for the updater.
import { readFileSync } from 'node:fs';
import { createModelFromConfig } from './src/config.ts';
import { Message, TextBlock } from '@strands-agents/sdk';

const { model, region, evidence } = JSON.parse(readFileSync(0, 'utf8'));
const signal = AbortSignal.timeout(90_000);
const provider = await createModelFromConfig(
  { provider: 'bedrock', model, region, maxTokens: 2048, thinkingEffort: 'low', promptCache: false },
  { singleAttempt: true, cancelSignal: signal },
);
const stream = provider.streamAggregated(
  [new Message({ role: 'user', content: [new TextBlock(JSON.stringify(evidence))] })],
  { systemPrompt: 'Choose one next fileEditor guidance variant based on the development observations. Return ONLY its exact key from choices, or none if unsupported. Do not repeat the previous choices.', cancelSignal: signal },
);
let next = await stream.next();
let usage;
while (!next.done) {
  if (next.value.type === 'modelMetadataEvent') usage = next.value.usage;
  next = await stream.next();
}
const { stopReason, message, metadata } = next.value;
if (stopReason !== 'endTurn') throw new Error('incomplete proposal');
const key = message.content.filter(b => b instanceof TextBlock).map(b => b.text).join('').trim();
process.stdout.write(JSON.stringify({ key, usage: metadata?.usage ?? usage }));
