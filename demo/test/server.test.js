import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createApp } from '../src/server.js';

const serve = async (t, fill) => {
  const server = createApp({ fill });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const order = (body, type = 'application/json') => fetch(`${base}/books`, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });
  return { base, order, port: server.address().port };
};
const good = { topic: 'Bees', pages: 24 };

test('a failure reaches the page in words', async (t) => {
  const { base, order } = await serve(t, async () => { throw new Error('Claude API error 401: invalid x-api-key'); });
  const { id } = await (await order(good)).json();
  const job = await (await fetch(`${base}/books/${id}`)).json();
  assert.equal(job.status, 'failed');
  assert.match(job.error, /401/);
});

test('a bad order is refused before any work', async (t) => {
  let made = 0;
  const { order } = await serve(t, async () => { made++; });
  assert.equal((await order({ topic: '', pages: 24 })).status, 400);
  assert.equal((await order({ topic: 'Bees', pages: 25 })).status, 400);
  assert.equal(made, 0);
});

test('one book at a time', async (t) => {
  const { order } = await serve(t, () => new Promise(() => {}));
  assert.equal((await order(good)).status, 202);
  assert.equal((await order(good)).status, 409);
});

test('another site cannot place an order', async (t) => {
  const { order, port } = await serve(t, () => new Promise(() => {}));
  assert.equal((await order(good, 'text/plain')).status, 415);
  const status = await new Promise((r) => request({ port, host: '127.0.0.1', path: '/', headers: { host: 'evil.example' } }, (res) => { res.resume(); r(res.statusCode); }).end());
  assert.equal(status, 403);
});
