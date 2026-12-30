// p6-f02-07 behaviour, written first. Run: node --test tests/f02-pay/billing-pay.test.ts
// Criteria under test: p6-f02-07 AC2 (events recorded once, capture after failure taken), f02 AC16 (the quote's
// amount), the money edge cases named in VERIFY.md. The fake provider only: no key, no network.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { appRoot, assertQueueSettings, deliver, drain, eventId, lazyWorld, openProbe, pay, paymentState, quoteFor, SEED_PRICES, setPrices, shutdown, uid } from './support.ts';

const world = lazyWorld(['billing', 'jobs', 'catalog', 'db']);
after(() => shutdown([world.peek()]));

/** A payment that was not refunded leaves no refund row, no entry on billing.refunds and no `rf-<id>-<attempt>` key (decision a). */
async function assertNoRefundFor(w: any, paymentId: string, what: string): Promise<void> {
  const like = `%${paymentId}%`;
  const table = (await w.db.query(`select to_regclass('billing_refunds') as t`))[0].t; // `p5-05` builds it; absent here is fine
  if (table) assert.equal((await w.db.query(`select count(*)::int as n from billing_refunds r where to_jsonb(r)::text like $1`, [like]))[0].n, 0, `${what}: a refund row exists for the held payment`);
  assert.equal((await w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.refunds' and data::text like $1`, [like]))[0].n, 0, `${what}: an entry on billing.refunds names the held payment`);
  assert.equal((await w.db.query(`select count(*)::int as n from jobs_keys k where to_jsonb(k)::text like $1`, [`%rf-${paymentId}%`]))[0].n, 0, `${what}: a refund key rf-${paymentId}-… was enqueued`);
}

// ---- p6-f02-07 AC2: completed, failed, cancelled ----
test('p6-f02-07 AC2: a completed checkout records the payment captured then unclaimed and publishes PaymentConfirmed once', async () => {
  const w = await world.get();
  const q = await quoteFor(w);
  const p = await pay(w, q);
  assert.equal(await paymentState(w, p.paymentId), 'created');
  const res = await deliver(w, p.providerOrderId, 'completed');
  assert.ok(res.ok, `a handled capture must answer 2xx, got ${res.status}`);
  await drain(w);
  const rec = await w.billing.payment(p.paymentId);
  assert.equal(rec.state, 'unclaimed');
  assert.ok(rec.capturedAt, 'a captured payment records when it was captured');
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
  assert.equal(w.seen.failed.get(p.paymentId), undefined);
  const e = w.seen.events.find((x) => x.name === 'PaymentConfirmed' && x.paymentId === p.paymentId);
  assert.equal(e.ref, p.ref, 'the event names the order it pays for');
});

test('p6-f02-07 AC2: a failed checkout records the payment failed and publishes PaymentFailed once, never PaymentConfirmed', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  assert.ok((await deliver(w, p.providerOrderId, 'failed')).ok);
  await drain(w);
  const rec = await w.billing.payment(p.paymentId);
  assert.equal(rec.state, 'failed');
  assert.equal(rec.capturedAt, undefined, 'a failed payment captured nothing');
  assert.equal(w.seen.failed.get(p.paymentId), 1);
  assert.equal(w.seen.confirmed.get(p.paymentId), undefined);
  assert.equal(await w.billing.claim(p.paymentId), false, 'nothing is claimable on a failed payment');
});

test('p6-f02-07 AC2: a cancelled checkout is a failed payment: PaymentFailed once, nothing captured, nothing claimable', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  assert.ok((await deliver(w, p.providerOrderId, 'cancelled')).ok);
  await drain(w);
  assert.equal(await paymentState(w, p.paymentId), 'failed');
  assert.equal(w.seen.failed.get(p.paymentId), 1);
  assert.equal(w.seen.confirmed.get(p.paymentId), undefined);
  assert.equal(await w.billing.claim(p.paymentId), false);
});

test('p6-f02-07 AC2: a capture after failed is still taken (Razorpay late authorisation): unclaimed, PaymentConfirmed once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await deliver(w, p.providerOrderId, 'failed');
  await deliver(w, p.providerOrderId, 'completed');
  await drain(w);
  assert.equal(await paymentState(w, p.paymentId), 'unclaimed');
  assert.equal(w.seen.failed.get(p.paymentId), 1);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
  assert.equal(await w.billing.claim(p.paymentId), true);
});

test('p6-f02-07 AC2: a failure after a capture never moves the payment back: still unclaimed, no PaymentFailed', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await deliver(w, p.providerOrderId, 'completed');
  await deliver(w, p.providerOrderId, 'failed');
  await deliver(w, p.providerOrderId, 'cancelled');
  await drain(w);
  assert.equal(await paymentState(w, p.paymentId), 'unclaimed');
  assert.equal(w.seen.failed.get(p.paymentId), undefined, 'a payment that was captured is not announced as failed');
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
});

// ---- p6-f02-07 AC2: an event id already recorded does nothing ----
test('p6-f02-07 AC2: an event id already recorded does nothing, one delivery or many, in turn or at once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  const id = eventId();
  for (let i = 0; i < 3; i++) assert.ok((await deliver(w, p.providerOrderId, 'completed', id)).ok, 'a redelivery is acknowledged, not refused: the provider would retry it for days');
  await Promise.all(Array.from({ length: 10 }, () => deliver(w, p.providerOrderId, 'completed', id)));
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
  assert.equal(await w.billing.claim(p.paymentId), true);
  assert.equal(await w.billing.claim(p.paymentId), false);
});

test('p6-f02-07 AC2: a second capture with a new event id does not move the payment forward: confirmed once, claimed once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await deliver(w, p.providerOrderId, 'completed');
  await deliver(w, p.providerOrderId, 'completed');
  await deliver(w, p.providerOrderId, 'completed');
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
  assert.equal(await w.billing.claim(p.paymentId), true, 'claimed once');
  assert.equal(await w.billing.claim(p.paymentId), false);
});

test('p6-f02-07 AC2: different events racing for one payment end with one confirmation and the payment unclaimed', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await Promise.all([
    deliver(w, p.providerOrderId, 'completed'),
    deliver(w, p.providerOrderId, 'failed'),
    deliver(w, p.providerOrderId, 'completed'),
    deliver(w, p.providerOrderId, 'cancelled'),
    deliver(w, p.providerOrderId, 'completed'),
  ]);
  await drain(w);
  assert.equal(await paymentState(w, p.paymentId), 'unclaimed', 'a capture wins over any failure, whatever the order they arrive in');
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
});

test('p6-f02-07 AC2: an event id reused for another payment is ignored: the second payment is left as it was', async () => {
  const w = await world.get();
  const a = await pay(w, await quoteFor(w));
  const b = await pay(w, await quoteFor(w));
  const id = eventId();
  await deliver(w, a.providerOrderId, 'completed', id);
  await deliver(w, b.providerOrderId, 'completed', id);
  await drain(w);
  assert.equal(await paymentState(w, a.paymentId), 'unclaimed');
  assert.equal(await paymentState(w, b.paymentId), 'created', 'an id is unique per event: the later body under it is not an event');
  assert.equal(w.seen.confirmed.get(b.paymentId), undefined);
});

// ---- the ugly inputs to the event route ----
test('p6-f02-07 AC2: an event for a provider order the app never created changes nothing and confirms nothing', async () => {
  const w = await world.get();
  const before = (await w.db.query('select count(*)::int as n from billing_payments'))[0].n;
  const eventsBefore = w.seen.events.length;
  const res = await deliver(w, 'order_never_created_0001', 'completed');
  assert.ok(res instanceof Response);
  await drain(w);
  assert.equal((await w.db.query('select count(*)::int as n from billing_payments'))[0].n, before, 'no payment row appears from an unknown event');
  assert.equal(w.seen.events.length, eventsBefore, 'an unknown event published something');
});

test('p6-f02-07 AC2: a malformed event is refused and changes nothing (not JSON, empty, no event id, no order)', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  const good = w.fake.webhook(p.providerOrderId, 'completed', { eventId: eventId() });
  const headersOf = (r: Request) => { const h: Record<string, string> = {}; r.headers.forEach((v, k) => (h[k] = v)); return h; };
  const bodyOf = async (r: Request) => await r.clone().text();
  const goodBody = await bodyOf(good);
  const cases: [string, Request][] = [
    ['not JSON', new Request(good.url, { method: 'POST', headers: headersOf(good), body: '{not json' })],
    ['empty body', new Request(good.url, { method: 'POST', headers: headersOf(good), body: '' })],
    ['no event id header', (() => { const h = headersOf(good); delete h['x-fake-event-id']; return new Request(good.url, { method: 'POST', headers: h, body: goodBody }); })()],
    ['empty event id header', (() => { const h = headersOf(good); h['x-fake-event-id'] = ''; return new Request(good.url, { method: 'POST', headers: h, body: goodBody }); })()],
    ['JSON with no payment in it', new Request(good.url, { method: 'POST', headers: headersOf(good), body: '{}' })],
    ['unicode and a very long body', new Request(good.url, { method: 'POST', headers: headersOf(good), body: JSON.stringify({ note: 'भुगतान '.repeat(50_000) }) })],
  ];
  for (const [what, req] of cases) {
    const res = await w.billing.handleProviderEvent(req);
    assert.ok(res instanceof Response, `${what}: must resolve with a Response, not throw`);
    assert.ok(!res.ok, `${what}: must be refused, got ${res.status}`);
  }
  await drain(w);
  assert.equal(await paymentState(w, p.paymentId), 'created', 'a refused event moved the payment');
  assert.equal(w.seen.confirmed.get(p.paymentId), undefined);
  assert.equal(w.seen.failed.get(p.paymentId), undefined);
});

// ---- billing.claim: true once per payment ----
test('p6-f02-07 AC2: billing.claim returns true once per payment, even when many callers race', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await deliver(w, p.providerOrderId, 'completed');
  const answers = await Promise.all(Array.from({ length: 12 }, () => w.billing.claim(p.paymentId)));
  assert.equal(answers.filter((a) => a === true).length, 1, `claims said ${JSON.stringify(answers)}`);
  assert.equal(answers.filter((a) => a === false).length, 11);
  assert.equal(await w.billing.claim(p.paymentId), false);
  assert.notEqual(await paymentState(w, p.paymentId), 'unclaimed', 'a claimed payment has left unclaimed');
});

test('p6-f02-07 AC2: claim is false for a payment not captured, one that failed, and an id that does not exist', async () => {
  const w = await world.get();
  const open = await pay(w, await quoteFor(w));
  const failed = await pay(w, await quoteFor(w));
  await deliver(w, failed.providerOrderId, 'failed');
  assert.equal(await w.billing.claim(open.paymentId), false);
  assert.equal(await w.billing.claim(failed.paymentId), false);
  assert.equal(await w.billing.claim('pay_does_not_exist'), false);
  assert.equal(await w.billing.claim(''), false);
  assert.equal(await paymentState(w, open.paymentId), 'created', 'a refused claim changes nothing');
});

// `billing.refundUnclaimed` is not tested here: plan feature-02 Risk 11 sends it to p5-05, and p6-f02-07, p6-f02-11 and this
// card put refunds out of scope. Its two tests (a claim/refundUnclaimed race; the refund decision: `refund-owed`, a refund
// row `owed` with attempt 1, the entry `rf-<paymentId>-1:decided`) moved to p6-f09-02-duplicate-and-pending-tests AC6.

// ---- f02 AC16 and map rule 5: the amount sent is the quote's ----
test('f02 AC16: the amount sent to the provider is the quote, not the current price, in rupees and in dollars', async () => {
  const w = await world.get();
  for (const currency of ['INR', 'USD'] as const) {
    const q = await quoteFor(w, { currency });
    const seenMinor = q.price.minor;
    await setPrices(w, 'basic', { INR: 3000, USD: 120 }); // the admin changes the price after the user saw it
    try {
      const p = await pay(w, q);
      const sent = w.fake.orders().find((o: any) => o.paymentId === p.paymentId);
      assert.deepEqual(sent.amount, { minor: seenMinor, currency }, 'the provider order carries the quote');
      assert.equal((await w.billing.payment(p.paymentId)).amount.minor, seenMinor);
      await deliver(w, p.providerOrderId, 'completed');
      assert.deepEqual((await w.billing.payment(p.paymentId)).amount, { minor: seenMinor, currency }, 'a capture does not change the amount recorded');
    } finally {
      await setPrices(w, 'basic', SEED_PRICES.basic);
    }
  }
});

test('f02 AC16: a price lowered after the quote is not charged either: the quote is', async () => {
  const w = await world.get();
  const q = await quoteFor(w, { spec: { tier: 'premium', pages: 100 } });
  await setPrices(w, 'premium', { INR: 5000, USD: 100 });
  try {
    const p = await pay(w, q);
    assert.deepEqual(w.fake.orders().find((o: any) => o.paymentId === p.paymentId).amount, { minor: 12200, currency: 'INR' });
  } finally {
    await setPrices(w, 'premium', SEED_PRICES.premium);
  }
});

test('f02 AC16: the amount is whole minor units (paise and cents), never a rupee figure or a float', async () => {
  const w = await world.get();
  for (const [currency, minor] of [['INR', 2300], ['USD', 96]] as const) {
    const p = await pay(w, await quoteFor(w, { currency }));
    const sent = w.fake.orders().find((o: any) => o.paymentId === p.paymentId).amount;
    assert.equal(sent.minor, minor);
    assert.ok(Number.isSafeInteger(sent.minor));
    assert.equal(sent.currency, currency);
  }
});

// pay charges the quote as stored (catalog.quoteById) and refuses a Quote that differs from its stored row: {refused: 'quote'} (map `billing.pay`, A21)
test('p6-f02-07 AC2: a quote that was tampered with is refused as {refused: "quote"}: nothing is sent, nothing recorded', async () => {
  const w = await world.get();
  const q = await quoteFor(w);
  const sent0 = w.fake.orders().length;
  const rows0 = (await w.db.query('select count(*)::int as n from billing_payments'))[0].n;
  const tampered: [string, any][] = [
    ['a cheaper price', { ...q, price: { minor: 1, currency: 'INR' } }],
    ['another currency', { ...q, price: { minor: q.price.minor, currency: 'USD' } }],
    ['another user\'s quote', { ...q, userId: 'someone-else' }],
    ['another tier', { ...q, tierId: 'premium' }],
    ['a quote id nobody issued', { ...q, quoteId: 'quote_nobody_issued' }],
    ['no quote id', { ...q, quoteId: undefined }],
  ];
  for (const [what, bad] of tampered) {
    const r = await w.billing.pay('book', uid('order'), bad, { item: { topic: 't', tierId: q.tierId } });
    assert.deepEqual(r, { refused: 'quote' }, `${what}: pay answered ${JSON.stringify(r)}`);
  }
  assert.equal(w.fake.orders().length, sent0, 'a tampered quote reached the provider');
  assert.equal((await w.db.query('select count(*)::int as n from billing_payments'))[0].n, rows0, 'a refused quote left a payment row');
});

test('p6-f02-07 AC2: a price the caller wrote that is not a whole positive number of INR or USD is refused as "quote", never sent', async () => {
  const w = await world.get();
  const q = await quoteFor(w);
  const bad: [string, any][] = [
    ['zero', { minor: 0, currency: 'INR' }],
    ['negative', { minor: -2300, currency: 'INR' }],
    ['fractional', { minor: 2350.5, currency: 'INR' }],
    ['NaN', { minor: Number.NaN, currency: 'INR' }],
    ['Infinity', { minor: Number.POSITIVE_INFINITY, currency: 'INR' }],
    ['past the safe integers', { minor: Number.MAX_SAFE_INTEGER + 2, currency: 'INR' }],
    ['a string', { minor: '2300', currency: 'INR' }],
    ['an unknown currency', { minor: 2300, currency: 'EUR' }],
    ['no currency', { minor: 2300 }],
    ['no price', undefined],
    ['null price', null],
  ];
  const sent0 = w.fake.orders().length;
  const rows0 = (await w.db.query('select count(*)::int as n from billing_payments'))[0].n;
  for (const [what, price] of bad) {
    const r = await w.billing.pay('book', uid('order'), { ...q, price }, { item: { topic: 't', tierId: q.tierId } });
    assert.deepEqual(r, { refused: 'quote' }, `${what}: pay answered ${JSON.stringify(r)}`);
  }
  assert.equal(w.fake.orders().length, sent0, 'a refused amount reached the provider');
  assert.equal((await w.db.query('select count(*)::int as n from billing_payments'))[0].n, rows0, 'a refused amount left a payment row');
});

// Decision 2026-12-29 (HANDOFF §Decisions, owner-delegated): a capture whose amount or currency is not the payment's
// is never confirmed: billing holds the payment and alerts the owner; it neither auto-confirms nor auto-refunds.
test('p6-f02-07 AC2: a capture for another amount or currency is held captured, never claimable, the owner is alerted (capture-mismatch), and nothing is confirmed or refunded', async () => {
  const w = await world.get();
  const cases: [string, { amount?: number; currency?: string }][] = [
    ['less than the payment', { amount: 1 }],
    ['one paisa less', { amount: 2299 }],
    ['more than the payment', { amount: 230_000 }],
    ['zero', { amount: 0 }],
    ['another currency, same figure', { currency: 'USD' }],
  ];
  const keyOf = new Map<string, string>(); // payment id -> the one key its alerts carry
  for (const [what, more] of cases) {
    const q = await quoteFor(w);
    const p = await pay(w, q);
    const alerts0 = w.alerts.length;
    const id = eventId();
    const first = await deliver(w, p.providerOrderId, 'completed', id, more);
    assert.ok(first instanceof Response);
    await deliver(w, p.providerOrderId, 'completed', id, more); // the provider sends it again
    await drain(w);
    const rec = await w.billing.payment(p.paymentId);
    assert.equal(rec.state, 'captured', `${what}: the payment is ${rec.state}; a held capture is recorded captured, never unclaimed, delivered or refunded (map handleProviderEvent)`);
    assert.deepEqual(rec.amount, q.price, `${what}: the payment's amount is the quote's, whatever the event said`);
    assert.equal(w.seen.confirmed.get(p.paymentId), undefined, `${what}: PaymentConfirmed was published`);
    assert.equal(await w.billing.claim(p.paymentId), false, `${what}: the payment can be claimed`);
    // never auto-refunded: no refund on the record, no refund row anywhere, nothing queued on billing.refunds, no `rf-` key
    assert.equal(rec.refund, undefined, `${what}: the held payment carries a refund (${JSON.stringify(rec.refund)}); a refund worker would return the money unseen`);
    await assertNoRefundFor(w, p.paymentId, what);
    const mine = w.alerts.slice(alerts0).filter((a) => JSON.stringify(a).includes(p.paymentId));
    assert.ok(mine.length >= 1, `${what}: the owner was not alerted`);
    for (const a of mine) {
      assert.equal(a[0], 'owner@example.test', 'the alert goes to OWNER_ALERT_EMAIL');
      assert.equal(a[2], 'owner-alert');
      assert.equal(a[3]?.reason, 'capture-mismatch', `${what}: the alert's reason`);
      assert.equal(a[1], 'en', `${what}: the alert's language (the owner's mail is English)`);
      assert.equal(a[3]?.paymentId, p.paymentId);
      assert.equal(typeof a[3]?.providerPaymentId, 'string', `${what}: the alert carries no providerPaymentId (map billing: {reason, paymentId, providerPaymentId, rowState})`);
      assert.notEqual(a[3]?.providerPaymentId, '', `${what}: the alert's providerPaymentId is empty`);
      assert.equal(a[3]?.rowState, 'captured', `${what}: the alert's rowState is the held payment's state`);
      // `messaging` sends one email per key, so a key shared by two payments silences the second. The map's key is
      // `alert:<provider key>:<reason>`; which provider key (billing's id or the provider's payment id) is p6-f09-03's to
      // define (known-issues-architecture §p6-f02-map-sync), so this suite asks only for a non-empty middle segment and,
      // below, a different key for each payment.
      const key = String(a[4]?.key);
      assert.ok(/^alert:.+:capture-mismatch$/.test(key), `${what}: the key ${JSON.stringify(key)} is not alert:<provider key>:capture-mismatch with a non-empty provider key`); // `.+`: an empty segment (`alert::capture-mismatch`) does not match
    }
    const keys = new Set(mine.map((a) => String(a[4]?.key)));
    assert.equal(keys.size, 1, `${what}: the alert has one key, so a redelivery sends one email`);
    keyOf.set(p.paymentId, [...keys][0]);
  }
  // one key per payment and reason (HANDOFF §Decisions 2026-12-29): two mismatched payments never share a key
  assert.equal(keyOf.size, cases.length);
  assert.equal(new Set(keyOf.values()).size, cases.length, `two mismatched payments share an alert key: ${JSON.stringify([...keyOf.values()])}`);
});

test('p6-f02-07 AC2: a capture of the right amount in the right currency raises no alert', async () => {
  const w = await world.get();
  const alerts0 = w.alerts.length;
  const p = await pay(w, await quoteFor(w));
  await deliver(w, p.providerOrderId, 'completed');
  await drain(w);
  assert.equal(w.alerts.slice(alerts0).filter((a) => JSON.stringify(a).includes(p.paymentId)).length, 0);
});


test('p6-f02-07 AC2: a retry after a failed payment is a new payment on a new provider order, for the same amount', async () => {
  const w = await world.get();
  const q = await quoteFor(w);
  const ref = uid('order');
  const first = await pay(w, q, ref);
  await deliver(w, first.providerOrderId, 'cancelled');
  const second = await pay(w, q, ref);
  assert.notEqual(second.paymentId, first.paymentId);
  assert.notEqual(second.providerOrderId, first.providerOrderId, 'a failed provider order is never reused');
  assert.deepEqual(w.fake.orders().find((o: any) => o.paymentId === second.paymentId).amount, q.price);
  await deliver(w, second.providerOrderId, 'completed');
  await drain(w);
  assert.equal(await paymentState(w, first.paymentId), 'failed');
  assert.equal(await paymentState(w, second.paymentId), 'unclaimed');
  assert.equal(w.seen.failed.get(first.paymentId), 1);
  assert.equal(w.seen.confirmed.get(second.paymentId), 1);
});

test('p6-f02-07 AC2: a payment record has the shape other modules rely on, and belongs to the quote\'s user', async () => {
  const w = await world.get();
  const userId = uid();
  const q = await quoteFor(w, { userId });
  const p = await pay(w, q, 'order-shape-1');
  const rec = await w.billing.payment(p.paymentId);
  assert.equal(rec.paymentId, p.paymentId);
  assert.equal(rec.userId, userId);
  assert.equal(rec.purpose, 'book');
  assert.equal(rec.ref, 'order-shape-1');
  assert.deepEqual(rec.amount, q.price);
  assert.equal(rec.state, 'created');
  assert.equal(await w.billing.payment('pay_does_not_exist'), null);
});

// ---- rule 9 (no provider call inside a db.tx) and the limits of this card ----
test('map rule 9: no provider call is made while a database transaction is open', async () => {
  const w = await world.get();
  const probe = await openProbe(w.pgUrl); // its own connection: `db` joins a caller's transaction, so it cannot see one it holds
  const open: number[] = [];
  const mine = await w.stack({
    role: 'web',
    onProviderCall: async () => {
      const rows = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
      open.push(rows[0].n);
    },
  });
  try {
    const p = await pay(mine, await quoteFor(mine));
    await deliver(mine, p.providerOrderId, 'completed');
    assert.ok(open.length >= 1, 'the fake was never called: pay must go through the provider port');
    assert.deepEqual(open.filter((n) => n > 0), [], 'a provider call ran with a transaction open');
  } finally {
    await mine.stop();
    await probe.close();
  }
});


test('p6-f02-07 AC5: billing.events and jobs.giveup exist, and every ADR 0002 queue that exists reads back the ADR\'s settings', async () => {
  const w = await world.get(); // this file's world sets no test-only timing: the queues are as the app defines them
  await assertQueueSettings(w.db, ['billing.events', 'jobs.giveup']);
});

test('p6-f02-07 AC2: the whole payment path, pay to confirmation, makes no network call', async () => {
  const w = await world.get();
  const calls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => { calls.push(String(input)); throw new Error('no network in this suite'); }) as typeof fetch;
  try {
    const p = await pay(w, await quoteFor(w));
    await deliver(w, p.providerOrderId, 'completed');
    await drain(w);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(calls, [], 'the fake provider path called fetch');
});

test('p6-f02-07 AC2: no vendor type or library reaches billing\'s index.ts or any file outside billing/adapters', () => {
  const src = join(appRoot, 'src');
  const index = join(src, 'modules/billing/index.ts');
  assert.ok(existsSync(index), 'billing is not implemented yet: src/modules/billing/index.ts does not exist (p6-f02-07 makes this pass)');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const offenders: string[] = [];
  for (const f of walk(src).filter((x) => /\.(ts|tsx)$/.test(x))) {
    const rel = relative(src, f).split(sep).join('/');
    const text = readFileSync(f, 'utf8');
    if (!rel.startsWith('modules/billing/adapters/') && /from\s+['"](razorpay|paypal|@paypal)[^'"]*['"]/i.test(text)) offenders.push(`${rel}: imports a payment vendor library`);
  }
  const idx = readFileSync(index, 'utf8');
  if (/from\s+['"]\.\/adapters\/(?!fake\b)/.test(idx)) offenders.push('modules/billing/index.ts: re-exports a vendor adapter (only the port\'s fake is exported, A20)');
  if (/razorpay|paypal/i.test(idx.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ''))) offenders.push('modules/billing/index.ts: names a vendor outside a comment');
  assert.deepEqual(offenders, []);
});
