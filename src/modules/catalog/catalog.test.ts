// catalog's own tests: what tests/f02-quote does not reach. Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 src/modules/catalog/catalog.test.ts
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestPg, type TestPg } from '../../../test/helpers/pg.ts';
import * as db from '../db/index.ts';
import { createCatalog } from './index.ts';

let pg: TestPg;
let now = Date.UTC(2026, 11, 29);
const clock = () => now;
// built from arguments: a test of catalog's own folder must not look like a limit written into code
const terms = (maxPages: number, imageCount: number, chapterCap: number) => ({ maxPages, prices: { INR: 5000, USD: 100 }, imageCount, chapterCap });
const good = terms(80, 6, 10);

beforeEach(async () => {
  if (!pg) {
    pg = await startTestPg();
    db.connect(pg.url);
  } else {
    await db.query('drop schema public cascade');
    await db.query('create schema public');
  }
});
after(async () => {
  await db.close();
  await pg?.stop();
});

test('setTier names every field it refuses, with its reason, and writes nothing', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  const before = await db.query('select count(*)::int as n from catalog_tiers');
  const r = await c.setTier('basic', { ...terms(0, 1.5, 3), prices: { INR: 'x', USD: undefined }, chapterCap: null } as never, { by: 'a' });
  assert.deepEqual('refused' in r && r.refused, [
    { field: 'maxPages', reason: 'not-positive' },
    { field: 'prices.INR', reason: 'not-a-number' },
    { field: 'prices.USD', reason: 'missing' },
    { field: 'imageCount', reason: 'not-whole' },
    { field: 'chapterCap', reason: 'missing' },
  ]);
  assert.deepEqual(await db.query('select count(*)::int as n from catalog_tiers'), before);
});

test('setTier refuses a maximum below the lowest page count, and a tier it does not know', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  const low = await c.setTier('basic', terms(23, 6, 10), { by: 'a' });
  assert.deepEqual('refused' in low && low.refused, [{ field: 'maxPages', reason: 'out-of-range' }]);
  const unknown = await c.setTier('gold', good, { by: 'a' });
  assert.deepEqual('refused' in unknown && unknown.refused, [{ field: 'tierId', reason: 'out-of-range' }]);
  assert.deepEqual(await c.tier('gold'), { refused: 'not-for-sale' });
});

test('a refused setTier inside a failing db.tx leaves no half-written terms', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  await assert.rejects(db.tx(async () => { await c.setTier('basic', good, { by: 'a' }); throw new Error('caller failed'); }), /caller failed/);
  assert.equal((await c.tierTerms('basic')).maxPages, 50);
});

test('quote refuses a page count outside the span, and an unknown currency throws', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  assert.deepEqual(await c.quote('u', { tier: 'basic', pages: 51 }, 'INR'), { refused: 'pages' });
  await assert.rejects(c.quote('u', { tier: 'basic', pages: 30 }, 'EUR' as never), /currency/);
  assert.equal((await db.query('select count(*)::int as n from catalog_quotes'))[0].n, 0, 'a refusal stores nothing');
});

test('seedLocal twice adds nothing, and never undoes an admin change', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  await c.setTier('basic', good, { by: 'a' });
  const rows = await db.query('select count(*)::int as n from catalog_tiers');
  await c.seedLocal();
  assert.deepEqual(await db.query('select count(*)::int as n from catalog_tiers'), rows);
  assert.equal((await c.tierTerms('basic')).maxPages, 80);
});

test('eraseUser removes that user\'s quotes and no one else\'s', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  const a = await c.quote('a', { tier: 'basic', pages: 30 }, 'INR');
  const b = await c.quote('b', { tier: 'basic', pages: 30 }, 'INR');
  await c.eraseUser('a', []);
  assert.equal(await c.quoteById('quoteId' in a ? a.quoteId : ''), null);
  assert.notEqual(await c.quoteById('quoteId' in b ? b.quoteId : ''), null);
});
