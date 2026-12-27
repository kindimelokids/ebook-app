import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeClient, costUsd, parseEnv } from '../src/claude.js';

const KEY = 'test-key-not-real';
const sse = (events) => new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { status: 200 });
const reply = (text, stop = 'end_turn') => sse([
  { type: 'message_start', message: { model: 'claude-sonnet-5-5', usage: { input_tokens: 100, output_tokens: 1 } } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'ignored' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(0, 5) } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(5) } },
  { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 50 } },
  { type: 'message_stop' },
]);
const client = (responses, calls = []) => new ClaudeClient({
  apiKey: KEY, wait: async () => {},
  fetch: async (url, init) => { calls.push({ url, init }); return responses.shift(); },
});
const ask = { label: 'outline', system: 's', prompt: 'p', schema: { type: 'object' } };

test('a missing key is refused before any call', () => {
  assert.throws(() => new ClaudeClient({ apiKey: '' }), /ANTHROPIC_API_KEY/);
});

test('streamed JSON is joined, parsed and its tokens recorded', async () => {
  const calls = [];
  const c = client([reply('{"title":"Bees"}')], calls);
  assert.deepEqual(await c.json(ask), { title: 'Bees' });
  assert.equal(JSON.parse(calls[0].init.body).model, 'claude-sonnet-5-5');
  assert.deepEqual(c.calls.map(({ label, input, output }) => ({ label, input, output })), [{ label: 'outline', input: 100, output: 50 }]);
});

test('a busy API is retried, a rejected key is not', async () => {
  const c = client([new Response('{}', { status: 529 }), reply('{"a":1}')]);
  assert.deepEqual(await c.json(ask), { a: 1 });
  const calls = [];
  const bad = client([new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 })], calls);
  await assert.rejects(bad.json(ask), (e) => /401.*invalid x-api-key/.test(e.message) && !e.message.includes(KEY));
  assert.equal(calls.length, 1);
});

test('a cut-off or refused answer is an error, and is still billed in the record', async () => {
  for (const stop of ['max_tokens', 'refusal']) {
    const c = client([reply('{"a":1}', stop)]);
    await assert.rejects(c.json(ask), new RegExp(stop));
    assert.equal(c.calls.length, 1);
  }
});

test('a stream that ends early is an error', async () => {
  const c = client([sse([{ type: 'message_start', message: { usage: { input_tokens: 9 } } }])]);
  await assert.rejects(c.json(ask), /ended early/);
});

test('cost uses $2 in and $10 out per million tokens', () => {
  assert.equal(costUsd([{ input: 1_000_000, output: 0 }]), 2);
  assert.equal(costUsd([{ input: 0, output: 100_000 }, { input: 500_000, output: 0 }]), 2);
});

test('the env file reader takes quotes, comments and export', () => {
  assert.deepEqual(parseEnv('# c\nexport A="x"\nB=y\n\nC=\'z\'\n'), { A: 'x', B: 'y', C: 'z' });
});
