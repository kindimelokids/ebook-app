import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fillOrder } from '../src/order.js';
import { SampleWriter } from '../src/sample-writer.js';

const CALL = { input: 10_000, output: 5_000 };
const config = { provider: 'testprovider', model: 'test-model-1', price: { input: 2, output: 10 } };
const fakeRender = (pages) => async (html, { chapters }) => ({ pages, chapters: Array.from({ length: chapters }, () => ({ fill: 0.5 })), pageOf: {} });

// A writer that bills one call to the client for each answer, as the real one does.
const billedWriter = (client, { failChapter, delay = 0 } = {}) => {
  const w = new SampleWriter({ seed: 1 });
  for (const name of ['outline', 'chapter', 'grow', 'shorten']) {
    const answer = w[name].bind(w);
    w[name] = async (...args) => {
      const slow = name === 'chapter' && args[1] !== failChapter && failChapter !== undefined;
      if (slow) await new Promise((r) => setTimeout(r, delay));
      client.calls.push({ label: `${name} ${args[1] ?? ''}`, ...CALL });
      if (name === 'chapter' && args[1] === failChapter) throw new Error('chapter rejected twice');
      return answer(...args);
    };
  }
  return w;
};

const setup = async (t, options) => {
  const outDir = await mkdtemp(join(tmpdir(), 'demo-order-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const client = { calls: [] };
  const deps = { config, client, writer: billedWriter(client, options), render: () => fakeRender(options?.pages ?? 24), outDir };
  const record = async (id) => JSON.parse(await readFile(join(outDir, `${id}.json`), 'utf8'));
  return { client, deps, record, outDir };
};

test('a finished book keeps its tokens, cost, provider and model', async (t) => {
  const { client, deps, record, outDir } = await setup(t);
  const result = await fillOrder({ topic: 'Bees', pages: 24 }, { id: 'ok1', progress: () => {}, deps });
  const kept = await record('ok1');
  const n = client.calls.length;
  assert.equal(n, 4, 'one outline and three chapters');
  assert.deepEqual(kept.tokens, { input: n * CALL.input, output: n * CALL.output });
  assert.equal(kept.costUsd, Number(((n * (CALL.input * 2 + CALL.output * 10)) / 1e6).toFixed(4)));
  assert.equal(kept.provider, 'testprovider');
  assert.equal(kept.model, 'test-model-1');
  assert.equal(kept.calls.length, n);
  assert.equal(kept.error, undefined);
  assert.equal(result.pdf, join(outDir, 'ok1.pdf'));
  assert.equal(result.record.pages, 24);
});

test('a price that is not set gives no cost, not zero', async (t) => {
  const { deps, record } = await setup(t);
  await fillOrder({ topic: 'Bees', pages: 24 }, { id: 'np', progress: () => {}, deps: { ...deps, config: { ...config, price: null } } });
  assert.equal((await record('np')).costUsd, null);
});

test('a failed book keeps its record, with the error and the tokens spent', async (t) => {
  const { client, deps, record } = await setup(t, { failChapter: 1, delay: 5 });
  await assert.rejects(fillOrder({ topic: 'Bees', pages: 24 }, { id: 'bad1', progress: () => {}, deps }), /chapter rejected twice/);
  const kept = await record('bad1');
  assert.equal(kept.error, 'chapter rejected twice');
  assert.equal(kept.provider, 'testprovider');
  assert.deepEqual(kept.tokens, { input: client.calls.length * CALL.input, output: client.calls.length * CALL.output });
});

test('when a chapter fails while others run, every billed call is in the failed book\'s record', async (t) => {
  // 60 pages is 8 chapters, 4 at a time: chapter 1 fails at once while chapters 2 to 4 are still being written.
  const { client, deps, record } = await setup(t, { failChapter: 0, delay: 40, pages: 60 });
  await assert.rejects(fillOrder({ topic: 'Bees', pages: 60 }, { id: 'bad2', progress: () => {}, deps }), /chapter rejected twice/);
  const kept = await record('bad2');
  assert.equal(client.calls.length, 5, 'the outline and chapters 1 to 4; no further call was started');
  assert.equal(kept.calls.length, 5, 'the record was written after the calls in flight ended');
  assert.deepEqual(kept.tokens, { input: 5 * CALL.input, output: 5 * CALL.output });
});

// The seam is all or nothing: a test that hands in some of the pieces must never get the real config, client or writer,
// which would read the key from .env.local and make paid calls.
const spies = () => {
  const calls = [];
  return { calls, live: { loadAiConfig: () => { calls.push('loadAiConfig'); throw new Error('read the real config'); }, makeClient: () => { calls.push('makeClient'); throw new Error('made the real client'); } } };
};

test('deps given in part is refused, naming what is missing, and nothing real is read or made', async (t) => {
  const { deps } = await setup(t);
  const cases = {
    'no pieces': [{}, /config, client, writer, render, outDir/],
    'config null, as if for sample mode': [{ ...deps, config: null }, /config/],
    'a writer alone': [{ writer: deps.writer }, /config, client, render, outDir/],
    'everything but the client': [{ ...deps, client: undefined }, /client/],
    'everything but the writer': [{ ...deps, writer: undefined }, /writer/],
    'everything but the folder': [{ ...deps, outDir: undefined }, /outDir/],
  };
  for (const [name, [partial, missing]] of Object.entries(cases)) {
    const { calls, live } = spies();
    await assert.rejects(fillOrder({ topic: 'Bees', pages: 24 }, { id: 'part', progress: () => {}, deps: partial }, live), missing, name);
    assert.deepEqual(calls, [], `${name}: nothing real was touched`);
  }
  assert.deepEqual(await readdir(deps.outDir), [], 'no file was written');
});
