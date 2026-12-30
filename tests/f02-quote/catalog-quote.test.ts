// p6-f02-06 behaviour, written first. Run (ADR 0010): node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f02-quote/*.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { appRoot, fakeClock, newCatalog, rows, spec, stopDb } from './support.ts';

after(stopDb);

const EXTRAS = ['mcq', 'qna', 'checklist', 'tips', 'worksheets'];

// ---- AC15: one price per tier and page range; extras and language never change it ----
test('f02 AC15: two orders differing only in extras get the same price', async () => {
  const c = await newCatalog(fakeClock());
  for (const currency of ['INR', 'USD'] as const) {
    const none = await c.quote('u1', spec({ extras: [] }), currency);
    const all = await c.quote('u1', spec({ extras: EXTRAS }), currency);
    assert.equal(none.price.currency, currency);
    assert.ok(none.price.minor > 0, 'no price given');
    assert.deepEqual(all.price, none.price);
  }
});

test('f02 AC15: two orders differing only in book language get the same price', async () => {
  const c = await newCatalog(fakeClock());
  for (const currency of ['INR', 'USD'] as const) {
    const hi = await c.quote('u1', spec({ language: 'hi', topic: 'मधुमक्खी पालन' }), currency);
    const en = await c.quote('u1', spec({ language: 'en' }), currency);
    assert.ok(en.price.minor > 0, 'no price given');
    assert.deepEqual(hi.price, en.price);
  }
});

test('f02 AC15: Basic prices Rs 23 / $0.96 at its lower bound, upper bound; one past is not Basic', async () => {
  const c = await newCatalog(fakeClock());
  for (const pages of [24, 50]) {
    assert.deepEqual((await c.quote('u1', spec({ pages }), 'INR')).price, { minor: 2300, currency: 'INR' });
    assert.deepEqual((await c.quote('u1', spec({ pages }), 'USD')).price, { minor: 96, currency: 'USD' });
  }
  for (const pages of [23, 51]) {
    const r = await c.quote('u1', spec({ pages }), 'INR');
    assert.ok(r.refused, `Basic with ${pages} pages is outside 24 to 50 and must be refused, got ${JSON.stringify(r)}`);
  }
});

test('f02 AC15: Premium prices Rs 122 / $2.14 at its lower bound (24), upper bound (300); 301 is refused', async () => {
  const c = await newCatalog(fakeClock());
  for (const pages of [24, 300]) {
    assert.deepEqual((await c.quote('u1', spec({ tier: 'premium', pages }), 'INR')).price, { minor: 12200, currency: 'INR' });
    assert.deepEqual((await c.quote('u1', spec({ tier: 'premium', pages }), 'USD')).price, { minor: 214, currency: 'USD' });
  }
  assert.ok((await c.quote('u1', spec({ tier: 'premium', pages: 301 }), 'INR')).refused);
  assert.ok((await c.quote('u1', spec({ tier: 'premium', pages: 23 }), 'INR')).refused, 'one below the lower bound');
});

test('f02 AC15: a tier change gives a new price, a page change inside one tier does not', async () => {
  const c = await newCatalog(fakeClock());
  const basic = (await c.quote('u1', spec({ tier: 'basic', pages: 50 }), 'INR')).price;
  const premium = (await c.quote('u1', spec({ tier: 'premium', pages: 50 }), 'INR')).price;
  assert.notDeepEqual(basic, premium);
  assert.deepEqual((await c.quote('u1', spec({ tier: 'basic', pages: 24 }), 'INR')).price, (await c.quote('u1', spec({ tier: 'basic', pages: 49 }), 'INR')).price);
});

test('f02 AC15: malformed page counts are refused, never priced', async () => {
  const c = await newCatalog(fakeClock());
  for (const pages of [0, -5, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '30' as unknown as number]) {
    assert.ok((await c.quote('u1', spec({ pages }), 'INR')).refused, `pages ${String(pages)} must be refused`);
  }
});

// ---- invariants over every input ----
test('invariant: every quote is {minor, currency} with whole minor units and a price that ignores extras and language', async () => {
  const c = await newCatalog(fakeClock());
  const seen = new Map<string, string>();
  for (const tier of ['basic', 'premium'])
    for (const pages of [24, 25, 50, 51, 120, 300])
      for (const currency of ['INR', 'USD'] as const)
        for (const language of ['en', 'hi'] as const)
          for (const extras of [[], ['mcq'], EXTRAS]) {
            const q = await c.quote('u1', spec({ tier, pages, language, extras }), currency);
            if (q.refused) continue;
            assert.deepEqual(Object.keys(q.price).sort(), ['currency', 'minor']);
            assert.ok(Number.isSafeInteger(q.price.minor) && q.price.minor > 0, `minor ${q.price.minor} is not a whole positive number`);
            assert.equal(q.price.currency, currency);
            const key = `${tier}|${currency}|${pages <= 50 ? 'a' : 'b'}`;
            const price = JSON.stringify(q.price);
            assert.equal(seen.get(key) ?? price, price, `price for ${key} varies with extras or language`);
            seen.set(key, price);
          }
  assert.ok(seen.size > 0, 'no quote was ever given');
});

test('invariant: an admin price with a fractional minor unit is refused as not whole', async () => {
  const c = await newCatalog(fakeClock());
  const r = await c.setTier('basic', { maxPages: 50, prices: { INR: 2350.5, USD: 96 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
  assert.ok(r.refused?.some((x: any) => x.field && x.reason === 'not-whole'), `expected a not-whole refusal, got ${JSON.stringify(r)}`);
});

// ---- AC16: a stored quote never changes ----
test('f02 AC16: a stored quote reads back unchanged by id, after the admin changes the price', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const q = await c.quote('u1', spec(), 'INR');
  assert.deepEqual(q.price, { minor: 2300, currency: 'INR' });
  assert.deepEqual((await c.quoteById(q.quoteId)).price, { minor: 2300, currency: 'INR' });
  clock.advance(60_000);
  const set = await c.setTier('basic', { maxPages: 50, prices: { INR: 3000, USD: 120 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
  assert.ok(set.ok, `setTier refused: ${JSON.stringify(set)}`);
  const back = await c.quoteById(q.quoteId);
  assert.deepEqual(back.price, { minor: 2300, currency: 'INR' }, 'the stored quote changed with the price');
  assert.equal(back.userId, 'u1');
  assert.equal(back.tierId, 'basic');
  assert.deepEqual((await c.quote('u1', spec(), 'INR')).price, { minor: 3000, currency: 'INR' }, 'the next quote must use the new price');
});

test('f02 AC16: a price change adds dated rows and overwrites none: every earlier catalog_tiers and catalog_prices row is still there, unchanged', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const tiersBefore = await rows('catalog_tiers');
  const pricesBefore = await rows('catalog_prices');
  assert.ok(tiersBefore.length > 0 && pricesBefore.length > 0, 'the seed left no rows to keep');
  const before = await c.tierTerms('basic');
  clock.advance(3_600_000);
  const set = await c.setTier('basic', { maxPages: 50, prices: { INR: 2500, USD: 100 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
  assert.ok(set.ok, JSON.stringify(set));
  const after = await c.tierTerms('basic');
  assert.notEqual(after.since, before.since, '`since` must move to the time of the change');
  assert.deepEqual(after.prices, { INR: 2500, USD: 100 });
  for (const [table, was] of [['catalog_tiers', tiersBefore], ['catalog_prices', pricesBefore]] as const) {
    const now = (await rows(table)).map((r) => JSON.stringify(r));
    assert.ok(now.length > was.length, `${table}: a change adds a row, ${now.length} rows after ${was.length}`);
    for (const r of was) assert.ok(now.includes(JSON.stringify(r)), `${table}: an earlier row was changed or removed: ${JSON.stringify(r)}`);
  }
});

test('map rule 5: an admin price with paise (Rs 23.50 = 2350) is quoted, stored and read back exactly, never rounded to whole rupees', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const set = await c.setTier('basic', { maxPages: 50, prices: { INR: 2350, USD: 96 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
  assert.ok(set.ok, JSON.stringify(set));
  assert.deepEqual((await c.tierTerms('basic')).prices, { INR: 2350, USD: 96 }, 'the setter changed the price it was given');
  const q = await c.quote('u1', spec(), 'INR');
  assert.deepEqual(q.price, { minor: 2350, currency: 'INR' });
  assert.deepEqual((await c.quoteById(q.quoteId)).price, { minor: 2350, currency: 'INR' }, 'the stored quote changed the price');
  assert.deepEqual((await c.quote('u1', spec(), 'USD')).price, { minor: 96, currency: 'USD' });
});

test('map rule 5 and f02 AC15: prices that do not survive a float or a round-to-ten (INR 2399, USD 115) are quoted, stored and read back exactly', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const set = await c.setTier('basic', { maxPages: 50, prices: { INR: 2399, USD: 115 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
  assert.ok(set.ok, JSON.stringify(set));
  assert.deepEqual((await c.tierTerms('basic')).prices, { INR: 2399, USD: 115 }, 'the setter changed the price it was given');
  for (const [currency, minor] of [['INR', 2399], ['USD', 115]] as const) {
    const q = await c.quote('u1', spec(), currency);
    assert.deepEqual(q.price, { minor, currency }, `the ${currency} quote is not the price the admin set`);
    assert.deepEqual((await c.quoteById(q.quoteId)).price, { minor, currency }, `the stored ${currency} quote changed the price`);
  }
});

test('a quote is stored with its user: it reads back with the userId it was given', async () => {
  const c = await newCatalog(fakeClock());
  const a = await c.quote('user-a', spec({ topic: '' }), 'INR');
  const b = await c.quote('user-b', spec(), 'USD');
  assert.equal((await c.quoteById(a.quoteId)).userId, 'user-a');
  assert.equal((await c.quoteById(b.quoteId)).userId, 'user-b');
  assert.notEqual(a.quoteId, b.quoteId);
});

test('a stored quote holds the user, tier, page range, price and time', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const given = await c.quote('u1', spec({ tier: 'premium', pages: 300 }), 'USD');
  const q = await c.quoteById(given.quoteId);
  assert.equal(q.tierId, 'premium');
  assert.ok(q.pageRange, 'quote has no page range');
  assert.deepEqual(q.price, { minor: 214, currency: 'USD' });
  // The map gives `at` no type: a number of milliseconds (the clock's `now()`) or a Date of the same instant both hold the time.
  const instant = (label: string, at: unknown): number => {
    assert.ok(typeof at === 'number' || at instanceof Date, `${label}.at must be a number of milliseconds or a Date, got ${typeof at}`);
    return at instanceof Date ? at.getTime() : at;
  };
  assert.equal(instant('stored quote', q.at), clock.now());
  assert.equal(instant('returned quote', given.at), instant('stored quote', q.at), 'quote() returned another instant than the one it stored');
});

// ---- Standard is not for sale ----
test('plan Risk 2: Standard has no quote and no tier terms for sale while no maximum pages or price is set', async () => {
  const c = await newCatalog(fakeClock());
  assert.equal((await c.tierTerms('standard')).forSale, false);
  assert.equal((await c.tierTerms('standard')).prices, null);
  assert.deepEqual(await c.tier('standard'), { refused: 'not-for-sale' });
  assert.deepEqual(await c.quote('u1', spec({ tier: 'standard' }), 'INR'), { refused: 'not-for-sale' });
});

test('plan Risk 2: Standard is for sale once the admin sets both its maximum pages and its prices', async () => {
  const c = await newCatalog(fakeClock());
  const r = await c.setTier('standard', { maxPages: 120, prices: { INR: 6000, USD: 150 }, imageCount: 8, chapterCap: 20 }, { by: 'admin1' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal((await c.tierTerms('standard')).forSale, true);
  assert.deepEqual((await c.quote('u1', spec({ tier: 'standard', pages: 100 }), 'INR')).price, { minor: 6000, currency: 'INR' });
});

// ---- seed: G5's prices, and none in code ----
test('seed: catalog holds Basic 24-50 pages, 5 pictures, 7 chapters; Premium 24-300, 10 pictures, 45 chapters', async () => {
  const c = await newCatalog(fakeClock());
  const b = await c.tierTerms('basic');
  const p = await c.tierTerms('premium');
  assert.deepEqual([b.forSale, b.maxPages, b.imageCount, b.chapterCap, b.prices], [true, 50, 5, 7, { INR: 2300, USD: 96 }]);
  assert.deepEqual([p.forSale, p.maxPages, p.imageCount, p.chapterCap, p.prices], [true, 300, 10, 45, { INR: 12200, USD: 214 }]);
  assert.deepEqual(await c.tier('premium'), { maxPages: 300, imageCount: 10, chapterCap: 45 });
});

test('seed: no app source file outside the seed data file holds a price, page limit, image count or chapter cap', async () => {
  const c = await newCatalog(fakeClock()); // fails first while catalog does not exist: this must not pass vacuously
  assert.deepEqual((await c.tierTerms('basic')).prices, { INR: 2300, USD: 96 });
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|js|mjs)$/.test(n) && files.push(p);
    }
  };
  walk(join(appRoot, 'src'));
  const price = /(\b(2300|12200)\b|\b0\.96\b|\b2\.14\b|₹\s?(23|122)\b|\$\s?(0\.96|2\.14)\b)/;
  const hits = files.filter((f) => price.test(readFileSync(f, 'utf8'))).map((f) => relative(appRoot, f));
  assert.deepEqual(hits, [], 'prices written into code');
  const catalogCode = files.filter((f) => f.includes('/modules/catalog/')).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.doesNotMatch(catalogCode, /\b(maxPages|imageCount|chapterCap)\s*[:=]\s*\d+/, 'a limit is written into catalog code');
});

test('f02 AC16: an admin change to maximum pages, image count and chapter cap is read back, and quotes follow the new page limit', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  assert.ok((await c.quote('u1', spec({ pages: 55 }), 'INR')).refused, '55 pages is over Basic\'s 50');
  clock.advance(1000);
  const set = await c.setTier('basic', { maxPages: 60, prices: { INR: 2300, USD: 96 }, imageCount: 6, chapterCap: 9 }, { by: 'admin1' });
  assert.ok(set.ok, JSON.stringify(set));
  assert.deepEqual(await c.tier('basic'), { maxPages: 60, imageCount: 6, chapterCap: 9 });
  assert.deepEqual((await c.quote('u1', spec({ pages: 55 }), 'INR')).price, { minor: 2300, currency: 'INR' });
  assert.ok((await c.quote('u1', spec({ pages: 61 }), 'INR')).refused);
});
