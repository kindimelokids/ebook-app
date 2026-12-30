import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
  const { base, order } = await serve(t, async () => { throw new Error('API error 401: invalid key'); });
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

test('a finished book shows its result, and its PDF downloads', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'demo-server-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pdf = join(dir, 'book.pdf');
  await writeFile(pdf, '%PDF-1.7 sample');
  const record = { title: 'Bees: a start', check: { ok: true, message: '24 pages, as ordered.' }, seconds: 3, tokens: { input: 10, output: 20 }, costUsd: 0.5 };
  const { base, order } = await serve(t, async () => ({ pdf, record }));
  const { id } = await (await order(good)).json();
  let job;
  for (let i = 0; i < 50 && job?.status !== 'ready'; i++) job = await (await fetch(`${base}/books/${id}`)).json();
  assert.equal(job.status, 'ready');
  assert.equal(job.share, 1);
  assert.deepEqual(job.book, { title: record.title, check: record.check, seconds: 3, tokens: record.tokens, costUsd: 0.5 });
  const res = await fetch(`${base}/books/${id}/pdf`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="Bees-a-start.pdf"');
  assert.equal(await res.text(), '%PDF-1.7 sample');
});

test('the PDF is not offered before the book is ready', async (t) => {
  const { base, order } = await serve(t, () => new Promise(() => {}));
  const { id } = await (await order(good)).json();
  const res = await fetch(`${base}/books/${id}/pdf`);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal((await res.json()).status, 'working');
});

test('the page can find the latest book again after a reload', async (t) => {
  const { base, order } = await serve(t, () => new Promise(() => {}));
  assert.deepEqual(await (await fetch(`${base}/books`)).json(), { id: null });
  const { id } = await (await order(good)).json();
  assert.deepEqual(await (await fetch(`${base}/books`)).json(), { id });
});

test('a server made with no fill is refused, so a test cannot reach the real book maker', () => {
  assert.throws(() => createApp(), /fill/);
  assert.throws(() => createApp({}), /fill/);
});
