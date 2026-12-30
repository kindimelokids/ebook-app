// billing's own tests: what tests/f02-pay does not reach (npm test runs this file). The jobs port is a recording stub,
// so every publish is read off the call; the runner itself is tests/f02-pay's. The fake provider only: no key, no network.
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import * as db from '../src/modules/db/index.ts';
import { createCatalog, type Quote } from '../src/modules/catalog/index.ts';
import { createBilling, createFakeProvider, setup } from '../src/modules/billing/index.ts';
import type { PaymentProvider } from '../src/modules/billing/index.ts';
import type { Jobs, QueueSettings } from '../src/modules/jobs/index.ts';

let pg: TestPg;
before(async () => {
  pg = await startTestPg();
  db.connect(pg.url);
  await setup();
  await createCatalog({ now: () => 1 }).seedLocal();
});
after(async () => {
  await db.close();
  await pg.stop();
});

type Enqueued = { queue: string; payload: any; key?: string };
async function rig(overrides: { provider?: (fake: ReturnType<typeof createFakeProvider>) => PaymentProvider; catalog?: any; send?: (...args: any[]) => Promise<unknown>; beforeEnqueue?: () => Promise<void> } = {}) {
  const enqueued: Enqueued[] = [];
  let queue: { handler: (p: any) => Promise<void>; settings: QueueSettings } | null = null;
  const jobs = {
    defineQueue: async (_name: string, _owner: string, handler: (p: any) => Promise<void>, settings: QueueSettings) => { queue = { handler, settings }; },
    enqueue: async (name: string, payload: object, options?: { key?: string }) => {
      await overrides.beforeEnqueue?.();
      enqueued.push({ queue: name, payload, key: options?.key });
    },
  } as unknown as Jobs;
  const alerts: any[][] = [];
  const messaging = { send: overrides.send ?? (async (...args: any[]) => { alerts.push(args); return 'sent'; }) };
  const catalog = createCatalog({ now: () => 1 });
  const fake = createFakeProvider({ now: () => 1 });
  const provider = overrides.provider ? overrides.provider(fake) : fake;
  const billing = await createBilling({ now: () => 5, jobs, catalog: overrides.catalog ?? catalog, provider, messaging, config: { OWNER_ALERT_EMAIL: 'owner@example.test' } });
  return { billing, catalog, fake, enqueued, alerts, queue: () => queue! };
}
const spec = { tier: 'basic', pages: 30 };
const item = { topic: 'Beekeeping', tierId: 'basic' };
let ids = 0;
const uid = () => `own-${Date.now().toString(36)}-${ids++}`;
async function quoteOf(r: { catalog: ReturnType<typeof createCatalog> }): Promise<Quote> {
  const q = await r.catalog.quote(uid(), spec, 'INR');
  assert.ok(!('refused' in q), 'catalog refused a valid order');
  return q;
}
const count = async () => (await db.query('select count(*)::int as n from billing_payments'))[0].n as number;

test('an unsendable stored price is refused as amount, and nothing is sent or recorded', async () => {
  const stored = { quoteId: 'q1', userId: 'u1', tierId: 'basic', pageRange: [24, 50] as [number, number], at: 1 };
  for (const price of [{ minor: 0.5, currency: 'INR' }, { minor: 0, currency: 'INR' }, { minor: 2300, currency: 'EUR' }, { minor: Number.MAX_SAFE_INTEGER + 2, currency: 'USD' }]) {
    const quote = { ...stored, price };
    const r = await rig({ catalog: { quoteById: async () => quote } });
    const b = r.billing;
    const rows = await count();
    assert.deepEqual(await b.pay('book', uid(), quote as never, { item }), { refused: 'amount' }, JSON.stringify(price));
    assert.equal(r.fake.orders().length, 0);
    assert.equal(await count(), rows);
  }
});

test('pay refuses what is not a book payment, an empty order ref and an item without a topic or tier, by throwing before anything is read', async () => {
  const r = await rig();
  const b = r.billing;
  const q = await quoteOf(r);
  await assert.rejects(b.pay('pack' as never, uid(), q, { item }), /purpose pack is not built/);
  await assert.rejects(b.pay('book', '', q, { item }), /ref/);
  await assert.rejects(b.pay('book', uid(), q, { item: { topic: 'x' } as never }), /item/);
  await assert.rejects(b.pay('book', uid(), q, undefined as never), /item/);
  assert.equal(r.fake.orders().length, 0);
});

test('createBilling refuses to start without the owner\'s alert address', async () => {
  for (const email of ['', undefined]) {
    await assert.rejects(createBilling({ now: () => 1, jobs: {} as never, catalog: {} as never, provider: {} as never, messaging: {} as never, config: { OWNER_ALERT_EMAIL: email as never } }), /OWNER_ALERT_EMAIL/);
  }
});

test('a provider that fails to make the order leaves the payment created with no provider order, never failed, and the error reaches the caller', async () => {
  const r = await rig({ provider: () => ({ createOrder: async () => { throw new Error('the provider timed out'); }, parseEvent: async () => null }) });
  const b = r.billing;
  const q = await quoteOf(r);
  await assert.rejects(b.pay('book', 'order-timeout', q, { item }), /provider timed out/);
  const rows = await db.query(`select state, provider_order_id from billing_payments where ref = 'order-timeout'`);
  assert.deepEqual(rows, [{ state: 'created', provider_order_id: null }]);
});

test('an event the fake did not sign is refused and moves nothing: another provider\'s key, a swapped body, a cut signature', async () => {
  const r = await rig();
  const b = r.billing;
  const other = createFakeProvider({ now: () => 1 });
  const q = await quoteOf(r);
  const { paymentId } = (await b.pay('book', uid(), q, { item })) as { paymentId: string };
  const order = r.fake.orders().find((o) => o.paymentId === paymentId)!;
  const headers = (req: Request) => Object.fromEntries(req.headers.entries());

  // an event built by another fake instance: same order id, a valid capture of the right amount, signed with another key
  const forged = other.webhook(order.providerOrderId, 'completed', { eventId: 'forged-1', amount: order.amount.minor, currency: order.amount.currency });
  assert.equal((await b.handleProviderEvent(forged)).status, 400);

  // a real signed failure whose body is swapped for a capture of the right amount
  const real = r.fake.webhook(order.providerOrderId, 'failed', { eventId: 'swapped-1' });
  const swapped = new Request(real.url, { method: 'POST', headers: headers(real), body: await r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'swapped-2' }).text() });
  assert.equal((await b.handleProviderEvent(swapped)).status, 400);

  const good = r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'cut-1' });
  const cut = new Request(good.url, { method: 'POST', headers: { ...headers(good), 'x-fake-signature': headers(good)['x-fake-signature'].slice(0, 30) }, body: await good.text() });
  assert.equal((await b.handleProviderEvent(cut)).status, 400);

  assert.equal((await b.payment(paymentId))!.state, 'created');
  assert.deepEqual(r.enqueued, []);
  assert.deepEqual(await db.query(`select 1 from billing_event_ids where payment_id = $1`, [paymentId]), [], 'a refused event spent an id');
});

test('a capture that does not say what it captured is refused, by the fake and by billing itself, and spends no event id', async () => {
  const r = await rig();
  const q = await quoteOf(r);
  const { paymentId } = (await r.billing.pay('book', uid(), q, { item })) as { paymentId: string };
  // signed, valid, and naming no amount: the fake's webhook for an order it never made
  assert.equal((await r.billing.handleProviderEvent(r.fake.webhook('order_fake_unmade', 'completed', { eventId: 'noamount-1' }))).status, 400);
  // a provider whose parse lets one through: billing refuses it before it reads the payment
  const order = r.fake.orders().find((o) => o.paymentId === paymentId)!;
  const lax = await rig({ provider: () => ({ createOrder: async () => ({ providerOrderId: 'x' }), parseEvent: async () => ({ eventId: 'noamount-2', providerOrderId: order.providerOrderId, outcome: 'completed' as const }) }) });
  const res = await lax.billing.handleProviderEvent(new Request('http://localhost/e', { method: 'POST' }));
  assert.equal(res.status, 400);
  assert.equal((await r.billing.payment(paymentId))!.state, 'created');
  assert.deepEqual(await db.query(`select 1 from billing_event_ids where event_id = 'noamount-2'`), []);
  assert.deepEqual(r.enqueued.concat(lax.enqueued), []);
});

test('a confirmed payment is published with its key, once, and a held capture publishes nothing and alerts under the payment\'s own key', async () => {
  const r = await rig();
  const b = r.billing;
  const q = await quoteOf(r);
  const ok = (await b.pay('book', 'order-ok', q, { item })) as { paymentId: string };
  const held = (await b.pay('book', 'order-held', q, { item })) as { paymentId: string };
  const [okOrder, heldOrder] = [ok, held].map((p) => r.fake.orders().find((o) => o.paymentId === p.paymentId)!);
  await b.handleProviderEvent(r.fake.webhook(okOrder.providerOrderId, 'completed', { eventId: 'pub-1' }));
  await b.handleProviderEvent(r.fake.webhook(heldOrder.providerOrderId, 'completed', { eventId: 'pub-2', amount: 1 }));
  assert.deepEqual(r.enqueued, [{ queue: 'billing.events', payload: { event: 'PaymentConfirmed', paymentId: ok.paymentId, ref: 'order-ok' }, key: `billing:PaymentConfirmed:${ok.paymentId}` }]);
  assert.equal(r.alerts.length, 1);
  assert.deepEqual(r.alerts[0].slice(0, 3), ['owner@example.test', 'en', 'owner-alert']);
  assert.deepEqual(r.alerts[0][3], { reason: 'capture-mismatch', paymentId: held.paymentId, providerPaymentId: 'pay_fake_pub-2', rowState: 'captured' });
  assert.deepEqual(r.alerts[0][4], { key: `alert:${held.paymentId}:capture-mismatch` });
});

test('a capture of another amount after the payment was confirmed moves nothing and alerts nobody', async () => {
  const r = await rig();
  const b = r.billing;
  const q = await quoteOf(r);
  const { paymentId } = (await b.pay('book', uid(), q, { item })) as { paymentId: string };
  const order = r.fake.orders().find((o) => o.paymentId === paymentId)!;
  await b.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'twice-1' }));
  await b.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'twice-2', amount: 5 }));
  assert.equal((await b.payment(paymentId))!.state, 'unclaimed');
  assert.deepEqual(r.alerts, []);
  assert.equal(r.enqueued.length, 1);
});

test('a capture or a failure that arrives after the payment was claimed moves nothing: it stays delivered, is not published again and cannot be claimed again', async () => {
  const r = await rig();
  const q = await quoteOf(r);
  const { paymentId } = (await r.billing.pay('book', uid(), q, { item })) as { paymentId: string };
  const order = r.fake.orders().find((o) => o.paymentId === paymentId)!;
  await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'late-1' }));
  assert.equal(await r.billing.claim(paymentId), true);
  for (const [id, outcome] of [['late-2', 'completed'], ['late-3', 'failed'], ['late-4', 'cancelled']] as const) {
    assert.equal((await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, outcome, { eventId: id }))).status, 200);
  }
  assert.equal((await r.billing.payment(paymentId))!.state, 'delivered');
  assert.equal(await r.billing.claim(paymentId), false);
  assert.equal(r.enqueued.length, 1);
  assert.deepEqual(r.alerts, []);
});

test('the queue billing defines carries ADR 0002\'s numbers, runs each subscriber in order, and refuses an event it does not publish', async () => {
  const r = await rig();
  const b = r.billing;
  const { settings, handler } = r.queue();
  assert.deepEqual({ ...settings, giveUp: typeof settings.giveUp }, { retryLimit: 5000, retryDelaySeconds: 60, retryBackoff: true, retryDelayMaxSeconds: 540, concurrency: 2, giveUp: 'function' });
  const seen: string[] = [];
  b.on('PaymentConfirmed', async (e) => { seen.push(`a:${e.paymentId}:${e.ref}`); });
  b.on('PaymentConfirmed', async (e) => { seen.push(`b:${e.paymentId}`); });
  b.on('PaymentFailed', async () => { seen.push('failed'); });
  await handler({ event: 'PaymentConfirmed', paymentId: 'p1', ref: 'r1' });
  assert.deepEqual(seen, ['a:p1:r1', 'b:p1']);
  await assert.rejects(handler({ event: 'PaymentRefunded', paymentId: 'p1', ref: 'r1' }), /does not publish/);
  assert.throws(() => b.on('PaymentRefunded' as never, async () => {}), /not an event billing publishes/);
});

test('the last step of billing.events alerts the owner under a key naming the event and the payment', async () => {
  const r = await rig();
  const b = r.billing;
  const q = await quoteOf(r);
  const { paymentId } = (await b.pay('book', uid(), q, { item })) as { paymentId: string };
  await r.queue().settings.giveUp!({ event: 'PaymentConfirmed', paymentId, ref: 'r' });
  assert.deepEqual(r.alerts[0][3], { reason: 'PaymentConfirmed-given-up', paymentId, providerPaymentId: null, rowState: 'created' });
  assert.deepEqual(r.alerts[0][4], { key: `alert:${paymentId}:PaymentConfirmed-given-up` });
});

const stateOf = async (r: { billing: { payment: (id: string) => Promise<{ state: string } | null> } }, paymentId: string) => (await r.billing.payment(paymentId))!.state;
async function openPayment(r: Awaited<ReturnType<typeof rig>>) {
  const { paymentId } = (await r.billing.pay('book', uid(), await quoteOf(r), { item })) as { paymentId: string };
  return { paymentId, order: r.fake.orders().find((o) => o.paymentId === paymentId)! };
}

// Finding 5 (AC3): the amount check still holds once a payment has failed (Razorpay's late authorization).
test('a capture of another amount after the payment failed is held, alerted and not confirmed; one of the right amount confirms it', async () => {
  const r = await rig();
  const { paymentId, order } = await openPayment(r);
  await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'failed', { eventId: 'late-f-1' }));
  assert.equal(await stateOf(r, paymentId), 'failed');
  const res = await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'late-f-2', amount: order.amount.minor - 1 }));
  assert.equal(res.status, 200);
  assert.equal(await stateOf(r, paymentId), 'captured', 'an underpaid late capture was not held');
  assert.deepEqual(r.enqueued.map((e) => e.payload.event), ['PaymentFailed'], 'PaymentConfirmed was published for an underpayment');
  assert.deepEqual(r.alerts.map((a) => a[3].reason), ['capture-mismatch']);

  const ok = await openPayment(r);
  await r.billing.handleProviderEvent(r.fake.webhook(ok.order.providerOrderId, 'failed', { eventId: 'late-f-3' }));
  await r.billing.handleProviderEvent(r.fake.webhook(ok.order.providerOrderId, 'completed', { eventId: 'late-f-4' }));
  assert.equal(await stateOf(r, ok.paymentId), 'unclaimed');
  assert.deepEqual(r.enqueued.map((e) => e.payload.event), ['PaymentFailed', 'PaymentFailed', 'PaymentConfirmed']);
});

// Finding 6 (AC4): a held capture is the owner's to settle (HANDOFF §Decisions 2026-12-29); no later event confirms it.
test('a second capture event, of the right amount, to a held payment moves nothing and publishes nothing', async () => {
  const r = await rig();
  const { paymentId, order } = await openPayment(r);
  await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'held-1', amount: 1 }));
  assert.equal(await stateOf(r, paymentId), 'captured');
  const res = await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'held-2' }));
  assert.equal(res.status, 200);
  assert.equal(await stateOf(r, paymentId), 'captured', 'a held capture was confirmed by a later event');
  assert.deepEqual(r.enqueued, []);
  assert.equal(r.alerts.length, 1);
});

// Finding 4 (AC2): inside a caller's db.tx the answer cannot be "500" while the writes stand.
test('inside a caller\'s db.tx, an owner alert that rejects throws out of the call and leaves no event id, no state change and no entry', async () => {
  const r = await rig({ send: async () => { throw new Error('the owner alert could not be sent'); } });
  const { paymentId, order } = await openPayment(r);
  const event = r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'intx-1', amount: 1 });
  await assert.rejects(db.tx(async () => { await r.billing.handleProviderEvent(event); }), /the owner alert could not be sent/);
  assert.equal(await stateOf(r, paymentId), 'created');
  assert.deepEqual(await db.query(`select 1 from billing_event_ids where event_id = 'intx-1'`), []);
  assert.deepEqual(r.enqueued, []);
});

test('outside a transaction, the same failing alert is answered 500 and leaves nothing, and a retry with the alert back is handled', async () => {
  let broken = true;
  const alerts: any[][] = [];
  const r = await rig({ send: async (...args: any[]) => { if (broken) throw new Error('the owner alert could not be sent'); alerts.push(args); } });
  const { paymentId, order } = await openPayment(r);
  const res = await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'outtx-1', amount: 1 }));
  assert.equal(res.status, 500);
  assert.equal(await stateOf(r, paymentId), 'created');
  broken = false;
  assert.equal((await r.billing.handleProviderEvent(r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'outtx-1', amount: 1 }))).status, 200);
  assert.equal(await stateOf(r, paymentId), 'captured');
  assert.equal(alerts.length, 1);
});

// The Next bundler (Turbopack) cannot resolve `new URL('<folder>', import.meta.url)`: a folder is no asset, and every page
// that reaches the module answers 500. The form `orders` uses bundles (p6-f02-migrations-path-bundles; proved by a scratch route
// under `next build`, recorded in the card's Pre-flight).
test('billing finds its migrations folder in a form the bundler resolves', () => {
  const text = readFileSync(new URL('../src/modules/billing/index.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(text, /new URL\(\s*['"][^'"]*migrations['"]/, 'a migrations folder named by new URL(...) cannot be bundled');
  assert.match(text, /join\(dirname\(fileURLToPath\(import\.meta\.url\)\)/);
});

// Finding 6 (AC2): an event that arrives while no pool is open is answered 500, as before the transaction marker, not thrown.
test('outside a transaction, an event that arrives while the database is not connected is answered 500, so the provider sends it again', async () => {
  const r = await rig();
  const { paymentId, order } = await openPayment(r);
  const event = r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'closed-1', amount: 1 });
  const quiet = console.error;
  console.error = () => {};
  await db.close();
  let res: Response;
  try {
    res = await r.billing.handleProviderEvent(event);
  } finally {
    console.error = quiet;
    db.connect(pg.url);
  }
  assert.equal(res.status, 500);
  assert.equal(await stateOf(r, paymentId), 'created');
  assert.deepEqual(await db.query(`select 1 from billing_event_ids where event_id = 'closed-1'`), []);
});

// m4 finding 1 (AC1): the pool closing inside a caller's db.tx does not turn the caller's transaction into "no transaction".
// `db.close()` drops the pool at once, but the caller's tx keeps its client until it ends: a 500 there would let it commit
// the event id and the state move with no event published, and the provider's resend would be "already recorded".
test('inside a caller\'s db.tx, a pool closed between the state move and the publish throws, rolls back, and the resend confirms', async () => {
  let closing: Promise<void> | null = null;
  let closeOnEnqueue = false;
  const r = await rig({
    // jobs.enqueue's own first act is db.tx(...), which throws once the pool is closed: the same throw, by the same path.
    beforeEnqueue: async () => {
      if (!closeOnEnqueue) return;
      closeOnEnqueue = false;
      closing = db.close();
      await db.query('select 1');
    },
  });
  const { paymentId, order } = await openPayment(r);
  const event = () => r.fake.webhook(order.providerOrderId, 'completed', { eventId: 'intx-closed-1' });
  const quiet = console.error;
  console.error = () => {};
  closeOnEnqueue = true;
  try {
    await assert.rejects(db.tx(async () => r.billing.handleProviderEvent(event())), /not connected/);
  } finally {
    console.error = quiet;
    await closing;
    db.connect(pg.url);
  }
  assert.equal(await stateOf(r, paymentId), 'created');
  assert.deepEqual(await db.query(`select 1 from billing_event_ids where event_id = 'intx-closed-1'`), []);
  assert.equal(r.enqueued.length, 0);

  const again = await r.billing.handleProviderEvent(event());
  assert.equal(again.status, 200);
  assert.equal((await again.json()).what, 'captured');
  assert.equal(await stateOf(r, paymentId), 'unclaimed');
  assert.deepEqual(r.enqueued.map((e) => e.payload.event), ['PaymentConfirmed']);
});
