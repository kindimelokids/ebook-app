// catalog's own tests: what tests/f02-quote does not reach (npm test runs this file).
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import * as db from '../src/modules/db/index.ts';
import { createCatalog } from '../src/modules/catalog/index.ts';

let pg: TestPg;
let now = Date.UTC(2026, 11, 29);
const clock = () => now;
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

const forSale = terms(50, 5, 7);

test('an unseeded database (only setup() run): setTier takes the five fields of the map and the tier is then quoted', async () => {
  const c = createCatalog({ now: clock });
  await c.setup();
  assert.deepEqual(await c.tier('basic'), { refused: 'not-for-sale' });
  const set = await c.setTier('basic', forSale, { by: 'owner' });
  assert.ok('ok' in set, JSON.stringify(set));
  const q = await c.quote('u', { tier: 'basic', pages: 24 }, 'INR');
  assert.ok('quoteId' in q, JSON.stringify(q));
  assert.deepEqual(q.price, { minor: 5000, currency: 'INR' });
  assert.deepEqual(q.pageRange, [24, 50]);
  assert.deepEqual(await c.quote('u', { tier: 'basic', pages: 23 }, 'INR'), { refused: 'pages' });
});

test('an unseeded database: each of the three tiers can be set, none needing another', async () => {
  const c = createCatalog({ now: clock });
  await c.setup();
  for (const id of ['premium', 'standard', 'basic']) assert.ok('ok' in (await c.setTier(id, forSale, { by: 'owner' })), id);
});

test('a quote carries the exact page range of its tier and reads back from its id equal to what was returned', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  for (const [tier, range] of [['basic', [24, 50]], ['premium', [24, 300]]] as const) {
    for (const currency of ['INR', 'USD'] as const) {
      const q = await c.quote('u', { tier, pages: 30 }, currency);
      assert.ok('quoteId' in q);
      assert.deepEqual(q.pageRange, range);
      assert.deepEqual(await c.quoteById(q.quoteId), q);
    }
  }
  await c.setTier('basic', terms(60, 5, 7), { by: 'a' });
  const wide = await c.quote('u', { tier: 'basic', pages: 59 }, 'USD');
  assert.ok('quoteId' in wide);
  assert.deepEqual(wide.pageRange, [24, 60]);
  assert.deepEqual(await c.quoteById(wide.quoteId), wide);
});

test('eraseUser leaves no user id in the terms the user set', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  await c.setTier('basic', good, { by: 'owner-1' });
  await c.setTier('premium', good, { by: 'owner-2' });
  await c.eraseUser('owner-1', []);
  const by = (await db.query('select tier_id, changed_by from catalog_tiers order by id')).map((r) => `${r.tier_id}:${r.changed_by}`);
  assert.deepEqual(by, ['basic:seed', 'premium:seed', 'basic:null', 'premium:owner-2']);
  assert.equal((await c.tierTerms('basic')).maxPages, 80, 'the terms themselves stay');
});

test('a USD quote carries the USD price, and the top of the page range is accepted', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  const terms = await c.tierTerms('basic');
  assert.ok(terms.prices && terms.prices.INR !== terms.prices.USD, 'the seed gives the two currencies different prices');
  const usd = await c.quote('u', { tier: 'basic', pages: 30 }, 'USD');
  assert.ok('quoteId' in usd);
  assert.deepEqual(usd.price, { minor: terms.prices.USD, currency: 'USD' });
  const inr = await c.quote('u', { tier: 'basic', pages: 30 }, 'INR');
  assert.ok('quoteId' in inr);
  assert.deepEqual(inr.price, { minor: terms.prices.INR, currency: 'INR' });
  const top = await c.quote('u', { tier: 'basic', pages: terms.maxPages as number }, 'INR');
  assert.ok('quoteId' in top, 'a page count equal to the tier maximum is quoted');
  assert.deepEqual(await c.quote('u', { tier: 'basic', pages: (terms.maxPages as number) + 1 }, 'INR'), { refused: 'pages' });
});

test('quoteById keeps the price and range the quote was given, after the tier changes', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  const q = await c.quote('u', { tier: 'basic', pages: 30 }, 'USD');
  assert.ok('quoteId' in q);
  await c.setTier('basic', { maxPages: 90, prices: { INR: 7777, USD: 888 }, imageCount: 6, chapterCap: 10 }, { by: 'a' });
  const back = await c.quoteById(q.quoteId);
  assert.deepEqual(back, q);
  assert.notEqual(back?.price.minor, 888, 'the stored price, not the tier\'s current one');
});

test('setTier accepts a maximum of exactly 24 pages', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  assert.ok('ok' in (await c.setTier('basic', terms(24, 6, 10), { by: 'a' })));
  assert.equal((await c.tierTerms('basic')).maxPages, 24);
  const q = await c.quote('u', { tier: 'basic', pages: 24 }, 'INR');
  assert.ok('quoteId' in q);
  assert.deepEqual(q.pageRange, [24, 24]);
});

test('setTier refuses a price that is not positive, in each currency', async () => {
  const c = createCatalog({ now: clock });
  await c.seedLocal();
  for (const bad of [0, -5]) {
    const inr = await c.setTier('basic', { ...good, prices: { INR: bad, USD: 100 } }, { by: 'a' });
    assert.deepEqual('refused' in inr && inr.refused, [{ field: 'prices.INR', reason: 'not-positive' }]);
    const usd = await c.setTier('basic', { ...good, prices: { INR: 5000, USD: bad } }, { by: 'a' });
    assert.deepEqual('refused' in usd && usd.refused, [{ field: 'prices.USD', reason: 'not-positive' }]);
  }
  assert.equal((await c.tierTerms('basic')).maxPages, 50, 'nothing was written');
});
