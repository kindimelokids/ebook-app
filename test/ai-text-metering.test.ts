import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { setup } from '../src/modules/metering/index.ts';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let pg: TestPg;
before(async () => {
  pg = await startTestPg();
  connect(pg.url);
  await setup();
});
after(async () => {
  await close();
  await pg.stop();
});

test('createAiText with no record of its own writes each call to metering_usage, against the costRef', async () => {
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }), adapter: fakeAdapter(() => ({ ok: true })) });
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
  await ai.complete({ purpose: 'topic-check', tier: 'basic', prompt: 'hello', schema, costRef: { orderRef: 'order-77' } });
  const rows = await query("select kind, units, cost_minor, cost_ref from metering_usage where cost_ref->>'orderRef' = 'order-77'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kind, 'ai-text');
  assert.deepEqual(rows[0].cost_ref, { orderRef: 'order-77' });
  assert.deepEqual((rows[0].units as { input: object }).input, { cacheHit: 0, cacheMiss: 5 });
  assert.equal(rows[0].cost_minor, 1);
});

test('a paid answer that fails the schema is metered by the default recorder too', async () => {
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }), adapter: fakeAdapter(() => ({ ok: 'no' })) });
  const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
  await assert.rejects(ai.complete({ purpose: 'topic-check', tier: 'basic', prompt: 'hello', schema, costRef: { orderRef: 'order-78' } }), { kind: 'invalid-answer' });
  const rows = await query("select 1 from metering_usage where cost_ref->>'orderRef' = 'order-78'");
  assert.equal(rows.length, 1);
});
