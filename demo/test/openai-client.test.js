import test from 'node:test';
import assert from 'node:assert/strict';
import { OpenAIClient } from '../src/openai-client.js';
import { schemaProblem } from '../src/schema-check.js';

const KEY = 'test-key-not-real';
const config = {
  provider: 'deepseek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: KEY,
  jsonMode: 'json_object', maxTokensField: 'max_tokens', extraBody: { thinking: { type: 'disabled' } },
};
const sse = (chunks) => new Response(chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join(''), { status: 200 });
const reply = (text, finish = 'stop') => sse([
  { choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }], usage: null },
  { choices: [{ index: 0, delta: { content: text.slice(0, 4) }, finish_reason: null }], usage: null },
  { choices: [{ index: 0, delta: { content: text.slice(4) }, finish_reason: finish }], usage: { prompt_tokens: 120, completion_tokens: 60 } },
  '[DONE]',
]);
const client = (responses, calls = [], over = {}) => new OpenAIClient({
  ...config, ...over, wait: async () => {},
  fetch: async (url, init) => { calls.push({ url, init }); return responses.shift(); },
});
const schema = { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false };
const ask = { label: 'outline', system: 'Rules.', prompt: 'p', schema };

test('streamed JSON is joined, checked, parsed and its tokens recorded', async () => {
  const calls = [];
  const c = client([reply('{"title":"Bees"}')], calls);
  assert.deepEqual(await c.json(ask), { title: 'Bees' });
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.stream, true);
  assert.deepEqual(body.stream_options, { include_usage: true });
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.equal(body.max_tokens, 32000);
  // JSON mode needs the word json and the shape in the prompt.
  assert.match(body.messages[0].content, /json/);
  assert.match(body.messages[0].content, /"title"/);
  assert.deepEqual(c.calls, [{ label: 'outline', input: 120, output: 60 }]);
});

test('a provider with real schemas gets the schema itself', async () => {
  const calls = [];
  const c = client([reply('{"title":"Bees"}')], calls, { jsonMode: 'json_schema', maxTokensField: 'max_completion_tokens', extraBody: {} });
  await c.json(ask);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.response_format, { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } });
  assert.equal(body.max_completion_tokens, 32000);
  assert.equal(body.max_tokens, undefined);
});

test('a busy API is retried, a rejected key is not, and the key is never shown', async () => {
  const c = client([new Response('{}', { status: 503 }), reply('{"title":"x"}')]);
  assert.deepEqual(await c.json(ask), { title: 'x' });
  const calls = [];
  const bad = client([new Response('{"error":{"message":"Authentication Fails"}}', { status: 401 })], calls);
  await assert.rejects(bad.json(ask), (e) => /deepseek API error 401: Authentication Fails/.test(e.message) && !e.message.includes(KEY));
  assert.equal(calls.length, 1);
});

test('a cut-off or filtered answer is an error, and is still billed', async () => {
  for (const finish of ['length', 'content_filter']) {
    const c = client([reply('{"title":"x"}', finish)]);
    await assert.rejects(c.json(ask), new RegExp(finish));
    assert.equal(c.calls.length, 1);
  }
});

test('a stream that ends early is an error', async () => {
  const c = client([sse([{ choices: [{ index: 0, delta: { content: '{' }, finish_reason: null }] }])]);
  await assert.rejects(c.json(ask), /ended early/);
});

test('blank, broken or wrongly shaped JSON is an error the writer may retry', async () => {
  for (const text of ['   ', '{"title":', '{"name":"x"}']) {
    const c = client([reply(text)]);
    await assert.rejects(c.json(ask), (e) => e.retryable === true);
    assert.equal(c.calls.length, 1);
  }
});

test('the schema check finds wrong types, missing and extra keys, bad enums', () => {
  const s = {
    type: 'object', additionalProperties: false, required: ['a', 'b', 'c'],
    properties: { a: { type: 'integer' }, b: { type: 'array', items: { type: 'string' } }, c: { type: 'string', enum: ['x', 'y'] } },
  };
  assert.equal(schemaProblem({ a: 1, b: ['q'], c: 'x' }, s), null);
  assert.match(schemaProblem({ a: 1.5, b: [], c: 'x' }, s), /a/);
  assert.match(schemaProblem({ a: 1, b: [3], c: 'x' }, s), /b\[0\]/);
  assert.match(schemaProblem({ a: 1, b: [], c: 'z' }, s), /c/);
  assert.match(schemaProblem({ a: 1, b: [] }, s), /missing c/);
  assert.match(schemaProblem({ a: 1, b: [], c: 'x', d: 0 }, s), /d/);
});
