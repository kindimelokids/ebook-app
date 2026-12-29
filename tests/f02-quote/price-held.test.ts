// p6-f02-09 behaviour, written first: the price shown and how long it holds (f02 AC14-AC17).
// Integration over the real catalog and the orders price hold, with an injected clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock, newCatalog, newPriceHold, spec } from './support.ts';

const raise = (c: any) => c.setTier('basic', { maxPages: 50, prices: { INR: 3000, USD: 120 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });

test('f02 AC14: the summary price is catalog.quote for the order, in the user currency, and nothing is charged', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const shown = hold.show(spec());
  assert.deepEqual(shown.price, { minor: 2300, currency: 'INR' });
  assert.equal(c.quoteById(shown.quoteId).userId, 'u1');
});

test('f02 AC15: the summary price is the same for two orders differing only in extras or language', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const a = (await newPriceHold(c, clock)).show(spec({ extras: ['mcq', 'tips'] })).price;
  const b = (await newPriceHold(c, clock)).show(spec({ language: 'hi', topic: 'हिन्दी विषय' })).price;
  assert.deepEqual(a, b);
});

test('f02 AC15: a tier change shows the new price before any payment', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const basic = hold.show(spec({ tier: 'basic', pages: 40 }));
  const premium = hold.show(spec({ tier: 'premium', pages: 40 }));
  assert.notDeepEqual(premium.price, basic.price);
  assert.deepEqual(premium.price, { minor: 12200, currency: 'INR' });
});

test('f02 AC16: the admin changes the price after it was seen; paying with the order unchanged uses the quote seen', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const seen = hold.show(spec());
  clock.advance(120_000);
  assert.ok(raise(c).ok);
  const pay = hold.forPayment(spec());
  assert.equal(pay.reshow, false);
  assert.equal(pay.quote.quoteId, seen.quoteId);
  assert.deepEqual(pay.quote.price, { minor: 2300, currency: 'INR' });
});

test('f02 AC17: the order changed after the price was seen; the current price is shown again before pay', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  const seen = hold.show(spec({ pages: 30 }));
  raise(c);
  const pay = hold.forPayment(spec({ pages: 31 }));
  assert.equal(pay.reshow, true);
  assert.notEqual(pay.quote.quoteId, seen.quoteId);
  assert.deepEqual(pay.quote.price, { minor: 3000, currency: 'INR' });
});

test('f02 AC17: the form was left and reopened; the current price is shown, not the old quote', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock);
  hold.show(spec());
  hold.leave();
  raise(c);
  const again = hold.show(spec());
  assert.deepEqual(again.price, { minor: 3000, currency: 'INR' });
  assert.equal(hold.forPayment(spec()).reshow, true, 'a price seen before leaving must not be paid at after reopening without being shown again');
});

test('f02 AC16: the held quote is still the one seen for a USD user, and refused orders hold nothing', async () => {
  const clock = fakeClock();
  const c = await newCatalog(clock);
  const hold = await newPriceHold(c, clock, 'u2', 'USD');
  assert.deepEqual(hold.show(spec({ tier: 'premium', pages: 300 })).price, { minor: 214, currency: 'USD' });
  const refused = hold.show(spec({ tier: 'standard' }));
  assert.deepEqual(refused, { refused: 'not-for-sale' });
  assert.equal(hold.forPayment(spec({ tier: 'standard' })).reshow, true);
});
