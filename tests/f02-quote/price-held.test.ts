// p6-f02-09 behaviour, written first: the price shown and how long it holds (f02 AC14-AC17).
// Integration over the real catalog and orders (no billing) on a real Postgres, with an injected clock.
// Money is in rupees: no currency argument (known-issues-architecture p6-f02-map-sync row 2).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeClock, formOf, newCatalog, newOrders, spec, stopDb, type Spec } from './support.ts';

after(stopDb);

const raise = (c: any) => c.setTier('basic', { maxPages: 50, prices: { INR: 3000, USD: 120 }, imageCount: 5, chapterCap: 7 }, { by: 'admin1' });
const RS23 = { minor: 2300, currency: 'INR' };
const RS30 = { minor: 3000, currency: 'INR' };

async function setup() {
  const clock = fakeClock();
  const catalog = await newCatalog(clock);
  const orders = await newOrders(catalog, clock);
  return { clock, catalog, orders };
}
/** The user opens the summary for an order: draft, then summary. */
async function show(orders: any, s: Spec, userId = 'u1', orderId?: string) {
  const d = await orders.draft(formOf(s), { userId, orderId });
  assert.ok(d.orderId, `draft refused: ${JSON.stringify(d)}`);
  return { orderId: d.orderId as string, summary: await orders.summary(d.orderId) };
}
/** The user goes on to pay: the same order is drafted again as it stands, then the held quote is read. */
async function toPay(orders: any, s: Spec, orderId: string, userId = 'u1') {
  const d = await orders.draft(formOf(s), { userId, orderId });
  assert.equal(d.orderId, orderId);
  return orders.held(orderId);
}

test('f02 AC14: the summary shows the order and the price from catalog.quote, in rupees, stored for the user', async () => {
  const { catalog, orders } = await setup();
  const { summary } = await show(orders, spec());
  assert.deepEqual(summary.quote.price, RS23);
  assert.equal(summary.form.topic, 'Beekeeping for beginners');
  assert.equal((await catalog.quoteById(summary.quote.quoteId)).userId, 'u1');
});

test('f02 AC15: the summary price is the same for two orders differing only in extras or language', async () => {
  const { orders } = await setup();
  const a = (await show(orders, spec({ extras: ['mcq', 'tips'] }), 'u1')).summary.quote.price;
  const b = (await show(orders, spec({ language: 'hi', topic: 'हिन्दी विषय' }), 'u2')).summary.quote.price;
  assert.deepEqual(a, RS23);
  assert.deepEqual(b, a);
});

test('f02 AC15: a tier change shows the new price before any payment', async () => {
  const { orders } = await setup();
  const first = await show(orders, spec({ tier: 'basic', pages: 40 }));
  const second = await show(orders, spec({ tier: 'premium', pages: 40 }), 'u1', first.orderId);
  assert.deepEqual(first.summary.quote.price, RS23);
  assert.deepEqual(second.summary.quote.price, { minor: 12200, currency: 'INR' });
});

test('f02 AC16: the admin changes the price after it was seen; paying with the order unchanged holds the quote seen, however long after', async () => {
  const { clock, catalog, orders } = await setup();
  const { orderId, summary } = await show(orders, spec());
  clock.advance(3 * 3_600_000); // Q6 sets no time limit: an open, unchanged order holds
  assert.ok((await raise(catalog)).ok);
  const held = await toPay(orders, spec(), orderId);
  assert.ok(held, 'the quote seen was dropped');
  assert.equal(held.quoteId, summary.quote.quoteId);
  assert.deepEqual(held.price, RS23);
});

test('f02 AC17: nothing is held before a price has been shown', async () => {
  const { orders } = await setup();
  const d = await orders.draft(formOf(spec()), { userId: 'u1' });
  assert.equal(await orders.held(d.orderId), null);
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
    const { catalog, orders } = await setup();
    const { orderId, summary } = await show(orders, spec());
    await raise(catalog);
    const changed = spec(change);
    assert.equal(await toPay(orders, changed, orderId), null, `a changed ${what} must drop the held quote`);
    const again = await orders.summary(orderId);
    assert.notEqual(again.quote.quoteId, summary.quote.quoteId);
    if (what !== 'tier') assert.deepEqual(again.quote.price, RS30);
    assert.equal((await orders.held(orderId)).quoteId, again.quote.quoteId, 'the price just shown is the one held');
  });
}

test('f02 AC17 then AC16: the form left and reopened shows the current price; paying that order then charges the price shown, with no second showing', async () => {
  const { catalog, orders } = await setup();
  const { orderId, summary: old } = await show(orders, spec());
  await orders.reopen(orderId);
  await raise(catalog);
  const { summary: again } = await show(orders, spec(), 'u1', orderId);
  assert.deepEqual(again.quote.price, RS30);
  assert.notEqual(again.quote.quoteId, old.quote.quoteId);
  const held = await toPay(orders, spec(), orderId);
  assert.ok(held, 'the user has just seen this price: it must be held');
  assert.equal(held.quoteId, again.quote.quoteId);
});

test('f02 AC17: the form left and not shown again holds nothing: the price is shown first', async () => {
  const { catalog, orders } = await setup();
  const { orderId } = await show(orders, spec());
  await orders.reopen(orderId);
  await raise(catalog);
  assert.equal(await orders.held(orderId), null);
  assert.deepEqual((await orders.summary(orderId)).quote.price, RS30);
});

test('plan Risk 2: an order for Standard (not for sale) is refused at the summary and holds nothing', async () => {
  const { orders } = await setup();
  const d = await orders.draft(formOf(spec({ tier: 'standard' })), { userId: 'u1' });
  assert.ok(d.orderId, `draft refused: ${JSON.stringify(d)}`);
  assert.deepEqual(await orders.summary(d.orderId), { refused: 'not-for-sale' });
  assert.equal(await orders.held(d.orderId), null);
});
