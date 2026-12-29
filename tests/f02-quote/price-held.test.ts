// p6-f02-09 behaviour, written first: the price shown and how long it holds (f02 AC14-AC17).
// Integration over the real catalog and the orders price hold, with an injected clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock, newCatalog, newPriceHold, spec, type Spec } from './support.ts';

const raise = (c: any) => c.setTier('basic', { maxPages: 50, prices: { INR: 3000, USD: 120 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
const RS23 = { minor: 2300, currency: 'INR' };
const RS30 = { minor: 3000, currency: 'INR' };

test('f02 AC14: the summary price is catalog.quote for the order, in the user currency', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const shown = await (await newPriceHold(c, clock)).show(spec());
  assert.deepEqual(shown.price, RS23);
  assert.equal((await c.quoteById(shown.quoteId)).userId, 'u1');
});

test('f02 AC15: the summary price is the same for two orders differing only in extras or language', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const a = (await (await newPriceHold(c, clock)).show(spec({ extras: ['mcq', 'tips'] }))).price;
  const b = (await (await newPriceHold(c, clock)).show(spec({ language: 'hi', topic: 'हिन्दी विषय' }))).price;
  assert.deepEqual(a, RS23);
  assert.deepEqual(b, a);
});

test('f02 AC15: a tier change shows the new price before any payment', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const basic = await hold.show(spec({ tier: 'basic', pages: 40 }));
  const premium = await hold.show(spec({ tier: 'premium', pages: 40 }));
  assert.deepEqual(basic.price, RS23);
  assert.deepEqual(premium.price, { minor: 12200, currency: 'INR' });
});

test('f02 AC16: the admin changes the price after it was seen; paying with the order unchanged uses the quote seen, however long after', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const seen = await hold.show(spec());
  clock.advance(3 * 3_600_000); // Q6 sets no time limit: an open, unchanged order holds
  assert.ok((await raise(c)).ok);
  const pay = await hold.forPayment(spec());
  assert.equal(pay.reshow, false);
  assert.equal(pay.quote.quoteId, seen.quoteId);
  assert.deepEqual(pay.quote.price, RS23);
});

const changes: [string, Partial<Spec>][] = [
  ['pages', { pages: 31 }],
  ['tier', { tier: 'premium' }],
  ['topic', { topic: 'Beekeeping, advanced' }],
  ['extras', { extras: ['mcq'] }],
  ['language', { language: 'hi' }],
];
for (const [what, change] of changes) {
  test(`f02 AC17: the order's ${what} changed after the price was seen; the current price is shown again before pay`, async () => {
    const clock = fakeClock();
    const c = await newCatalog(clock);
    const hold = await newPriceHold(c, clock);
    const seen = await hold.show(spec());
    await raise(c);
    const pay = await hold.forPayment(spec(change));
    assert.equal(pay.reshow, true, `a changed ${what} must show the price again`);
    assert.notEqual(pay.quote.quoteId, seen.quoteId);
    if (what !== 'tier') assert.deepEqual(pay.quote.price, RS30);
  });
}

test('f02 AC17 then AC16: the form left and reopened shows the current price; paying that order then charges the price shown, with no second showing', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const old = await hold.show(spec());
  hold.leave();
  await raise(c);
  const again = await hold.show(spec());
  assert.deepEqual(again.price, RS30);
  assert.notEqual(again.quoteId, old.quoteId);
  const pay = await hold.forPayment(spec());
  assert.equal(pay.reshow, false, 'the user has just seen this price');
  assert.equal(pay.quote.quoteId, again.quoteId);
});

test('f02 AC17: the form left, then paid without being reopened and shown, is shown the price first', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  await hold.show(spec());
  hold.leave();
  await raise(c);
  const pay = await hold.forPayment(spec());
  assert.equal(pay.reshow, true);
  assert.deepEqual(pay.quote.price, RS30);
});

test('f02 AC16: a USD user holds the quote seen, and an order for Standard (not for sale) holds nothing', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock, 'u2', 'USD');
  assert.deepEqual((await hold.show(spec({ tier: 'premium', pages: 300 }))).price, { minor: 214, currency: 'USD' });
  assert.deepEqual(await hold.show(spec({ tier: 'standard' })), { refused: 'not-for-sale' });
  assert.equal((await hold.forPayment(spec({ tier: 'standard' }))).reshow, true);
});
