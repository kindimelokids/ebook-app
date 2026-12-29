import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { setup, record } from '../src/modules/metering/index.ts';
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

test('record keeps the cost ref, the kind, the units and the cost in paise, with the time', async () => {
  const at = new Date('2026-12-29T10:00:00Z');
  await record({ bookId: 'b1', jobId: 'j1', attempt: 2 }, 'ai-text', { input: 10, output: 5 }, 3, at);
  const rows = await query('select cost_ref, book_id, kind, units, cost_minor, at from metering_usage');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].cost_ref, { bookId: 'b1', jobId: 'j1', attempt: 2 });
  assert.equal(rows[0].book_id, 'b1');
  assert.equal(rows[0].kind, 'ai-text');
  assert.deepEqual(rows[0].units, { input: 10, output: 5 });
  assert.equal(rows[0].cost_minor, 3);
  assert.equal((rows[0].at as Date).toISOString(), at.toISOString());
});

test('record accepts a cost ref with no book (an order-time check) and an unknown cost', async () => {
  await record({ orderRef: 'o1' }, 'ai-text', { input: 1, output: 1 }, null);
  const rows = await query("select book_id, cost_minor from metering_usage where cost_ref->>'orderRef' = 'o1'");
  assert.deepEqual(rows, [{ book_id: null, cost_minor: null }]);
});
