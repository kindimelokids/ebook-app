// p6-f02-11 behaviour, written first: the order is accepted when its payment is confirmed, kept as entered when it is
// not. Run: node --import ./test/helpers/tsx-register.ts --test tests/f02-pay/orders-pay.test.ts
// The invariant across every case: one accepted order or none, and no payment captured without its order accepted
// or held unclaimed (f02 AC26, AC28). Interfaces: module-map.md rows `orders` (draft, summary, accept, order, listFor)
// and `billing` (A18, A19).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, drain, eventually, eventId, failWrites, lazyWorld, openProbe, pay, SEED_PRICES, setPrices, shutdown, sleep, uid } from './support.ts';

// retryDelaySecondsForTests: a failed delivery is tried again after a second, so a test need not wait out ADR 0002's 60 s.
const world = lazyWorld(['orders', 'billing', 'jobs', 'catalog', 'db'], { orders: true, jobs: { retryDelaySecondsForTests: 1 } });
after(() => shutdown([world.peek()]));

const form = (o: Record<string, unknown> = {}) => ({ topic: 'Beekeeping for beginners', author: 'A. Writer', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [], ...o });

/** A priced, checked order whose payment has been started on the fake provider: draft, then the summary shows the price, then accept. */
async function startedOrder(w: any, o: { userId?: string; form?: Record<string, unknown> } = {}) {
  const userId = o.userId ?? uid();
  const f = form(o.form);
  const d = await w.orders.draft(f, { userId });
  assert.ok(d && !d.refused && d.orderId, `orders.draft refused a complete Basic order: ${JSON.stringify(d)} (p6-f02-11)`);
  const orderId = d.orderId as string;
  const s = await w.orders.summary(orderId);
  assert.ok(s && !s.refused && s.quote, `orders.summary showed no price: ${JSON.stringify(s)}`);
  const a = await w.orders.accept(orderId, 'money');
  assert.ok(a && !a.refused && !a.reshow && a.paymentId, `orders.accept(orderId, 'money') did not start a payment after the price was shown: ${JSON.stringify(a)}`);
  const po = w.fake.orders().find((x: any) => x.paymentId === a.paymentId);
  assert.ok(po, 'orders.accept started no payment at the provider');
  assert.deepEqual(po.amount, s.quote.price, 'the payment is for the quote the user saw');
  return { userId, orderId, form: f, quote: s.quote, providerOrderId: po.providerOrderId as string, paymentId: a.paymentId as string, amount: po.amount };
}

const accepted = async (w: any, userId: string, orderId: string) => (await w.orders.listFor(userId)).filter((x: any) => x.orderId === orderId);

/** f02 AC26/AC28 as one check: every captured payment is the one that accepted its order, or is held unclaimed (or refunded). */
async function assertNoStrayCapture(w: any, ids: string[]) {
  for (const id of ids) {
    const p = await w.billing.payment(id);
    if (!p.capturedAt) continue;
    const view = await w.orders.order(p.ref);
    const heldOrRefunded = p.state === 'unclaimed' || String(p.state).startsWith('refund');
    assert.ok(heldOrRefunded || (view && view.paymentId === id), `payment ${id} (${p.state}) was captured, yet its order ${p.ref} neither carries it nor holds it unclaimed`);
  }
}

// ---- p6-f02-11 AC2 ----
test('p6-f02-11 AC2: on PaymentConfirmed the order is accepted once, on the claimed payment, with no further step asked', async () => {
  const w = await world.get();
  const o = await startedOrder(w);
  assert.equal(await w.orders.order(o.orderId), null, 'an order is not accepted before its payment is confirmed');
  await deliver(w, o.providerOrderId, 'completed');
  const view = await eventually('the order to be accepted', async () => w.orders.order(o.orderId), 30_000);
  assert.equal(view.state, 'accepted');
  assert.equal(view.paymentId, o.paymentId);
  assert.equal(view.record.paidWith, 'money');
  assert.deepEqual(view.record.price, o.amount);
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 1);
  await drain(w);
  assert.equal((await w.billing.payment(o.paymentId)).state, 'delivered', 'the payment that accepted the order was claimed');
  assert.equal(await w.billing.claim(o.paymentId), false, 'nobody can claim it again');
  assert.deepEqual(await w.billing.unclaimed(o.userId), []);
  await assertNoStrayCapture(w, [o.paymentId]);
});

test('p6-f02-11 AC2: the acceptance and the claim are one transaction: when accepting fails after the claim, the claim is undone and the next try accepts once', async () => {
  const w = await world.get();
  const o = await startedOrder(w);
  // the order's own table refuses the write that accepts it, as a crash or a lost connection would at that point
  const off = await failWrites(w.db, 'orders_orders');
  try {
    await deliver(w, o.providerOrderId, 'completed');
    await eventually('the failed acceptance to be tried again (the job retried)', async () => (await w.db.query(`select max(retry_count)::int as n from pgboss.job where name = 'billing.events'`))[0].n >= 1, 30_000);
    await sleep(1500);
    assert.equal(await w.orders.order(o.orderId), null, 'the order was accepted though its write was refused');
    assert.equal((await w.billing.payment(o.paymentId)).state, 'unclaimed', 'the claim survived the failed acceptance: the payment is claimed by an order that was not accepted, and no redelivery will look at it again');
    assert.deepEqual((await w.billing.unclaimed(o.userId)).length, 1, 'billing.unclaimed must still list the payment');
  } finally {
    await off();
  }
  const view = await eventually('the order to be accepted once the write works again', async () => w.orders.order(o.orderId), 45_000);
  assert.equal(view.paymentId, o.paymentId);
  await drain(w);
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 1);
  assert.equal((await w.billing.payment(o.paymentId)).state, 'delivered');
  await assertNoStrayCapture(w, [o.paymentId]);
});

// ---- p6-f02-11 AC3 / f02 AC16, AC17 ----
test('p6-f02-11 AC3: with no price shown since the order changed, accept answers reshow with the price and starts no payment (f02 AC17)', async () => {
  const w = await world.get();
  const d = await w.orders.draft(form(), { userId: uid() });
  const before = w.fake.orders().length;
  const a = await w.orders.accept(d.orderId, 'money');
  assert.ok(a && a.reshow && a.reshow.price, `accept answered ${JSON.stringify(a)}`);
  assert.equal(w.fake.orders().length, before, 'a payment was started at a price the user had not seen');
});

test('p6-f02-11 AC3: the admin changes the price after the user saw it; paying with the order unchanged charges the held quote', async () => {
  const w = await world.get();
  const userId = uid();
  const d = await w.orders.draft(form(), { userId });
  const seen = await w.orders.summary(d.orderId);
  assert.deepEqual(seen.quote.price, { minor: 2300, currency: 'INR' });
  await setPrices(w, 'basic', { INR: 3000, USD: 120 });
  try {
    const a = await w.orders.accept(d.orderId, 'money');
    assert.ok(a && a.paymentId, `accept answered ${JSON.stringify(a)}: the price held must be paid, not shown again`);
    const po = w.fake.orders().find((x: any) => x.paymentId === a.paymentId);
    assert.deepEqual(po.amount, { minor: 2300, currency: 'INR' }, 'the user was charged the new price');
    await deliver(w, po.providerOrderId, 'completed');
    const view = await eventually('the order to be accepted', async () => w.orders.order(d.orderId), 30_000);
    assert.deepEqual(view.record.price, { minor: 2300, currency: 'INR' }, 'the order records the price paid');
    assert.deepEqual((await w.billing.payment(po.paymentId)).amount, { minor: 2300, currency: 'INR' });
  } finally {
    await setPrices(w, 'basic', SEED_PRICES.basic);
  }
});

// ---- p6-f02-11 AC4 / f02 AC28 ----
test('p6-f02-11 AC4: a failed payment leaves nothing charged, no order accepted and every field as entered', async () => {
  const w = await world.get();
  const o = await startedOrder(w, { form: { topic: 'मधुमक्खी पालन ' + 'क'.repeat(300), extras: ['mcq', 'tips'], pages: '48' } });
  await deliver(w, o.providerOrderId, 'failed');
  await drain(w);
  await sleep(1000);
  assert.equal(await w.orders.order(o.orderId), null, 'a failed payment accepted the order');
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 0);
  const p = await w.billing.payment(o.paymentId);
  assert.equal(p.state, 'failed');
  assert.equal(p.capturedAt, undefined, 'nothing is charged');
  assert.deepEqual(await w.billing.unclaimed(o.userId), []);
  const back = await w.orders.summary(o.orderId);
  assert.deepEqual(back.form, o.form, 'every field is as the user entered it, unicode and length included');
  await assertNoStrayCapture(w, [o.paymentId]);
});

test('p6-f02-11 AC4: a cancelled payment is the same: nothing charged, nothing accepted, the user may try again and be accepted once', async () => {
  const w = await world.get();
  const o = await startedOrder(w);
  await deliver(w, o.providerOrderId, 'cancelled');
  await drain(w);
  assert.equal(await w.orders.order(o.orderId), null);
  assert.equal((await w.billing.payment(o.paymentId)).state, 'failed');
  const again = await w.orders.accept(o.orderId, 'money'); // the price is still the one held
  assert.ok(again && again.paymentId, `the user could not try again: ${JSON.stringify(again)}`);
  assert.notEqual(again.paymentId, o.paymentId, 'the retry is a new payment');
  const po = w.fake.orders().find((x: any) => x.paymentId === again.paymentId);
  assert.deepEqual(po.amount, o.amount);
  await deliver(w, po.providerOrderId, 'completed');
  const view = await eventually('the order to be accepted', async () => w.orders.order(o.orderId), 30_000);
  assert.equal(view.paymentId, again.paymentId);
  await drain(w);
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 1);
  await assertNoStrayCapture(w, [o.paymentId, again.paymentId]);
});

test('p6-f02-11 AC4: a capture after failed (late authorisation) still accepts the order, once', async () => {
  const w = await world.get();
  const o = await startedOrder(w);
  await deliver(w, o.providerOrderId, 'failed');
  await drain(w);
  assert.equal(await w.orders.order(o.orderId), null);
  await deliver(w, o.providerOrderId, 'completed');
  const view = await eventually('the order to be accepted by the late capture', async () => w.orders.order(o.orderId), 30_000);
  assert.equal(view.paymentId, o.paymentId);
  await drain(w);
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 1);
  await assertNoStrayCapture(w, [o.paymentId]);
});

test('p6-f02-11 AC4: a confirmation the provider sends twice accepts the order once', async () => {
  const w = await world.get();
  const a = await startedOrder(w);
  const id = eventId();
  await Promise.all([deliver(w, a.providerOrderId, 'completed', id), deliver(w, a.providerOrderId, 'completed', id)]);
  await deliver(w, a.providerOrderId, 'completed'); // and once more under a new event id
  await eventually('the order to be accepted', async () => w.orders.order(a.orderId), 30_000);
  await drain(w);
  assert.equal((await accepted(w, a.userId, a.orderId)).length, 1);
  await assertNoStrayCapture(w, [a.paymentId]);
});

test('p6-f02-11 AC4: a confirmation jobs hands to orders twice (a later subscriber failed the first time) accepts the order once', async () => {
  const w = await world.get();
  const b = await startedOrder(w);
  w.faults.failConfirmed(b.paymentId, 1); // runs after orders' handler; its failure fails the job, so jobs delivers the event again
  await deliver(w, b.providerOrderId, 'completed');
  await eventually('the order to be accepted', async () => w.orders.order(b.orderId), 30_000);
  await eventually('the event to be delivered a second time', () => w.faults.calls(b.paymentId) >= 2, 30_000);
  await drain(w, ['billing.events'], 3000, 60_000);
  assert.ok(w.faults.calls(b.paymentId) >= 2, 'the event was delivered once: the redelivery to orders was not exercised');
  assert.equal((await accepted(w, b.userId, b.orderId)).length, 1, 'a redelivered confirmation accepted the order twice');
  assert.equal(await w.billing.claim(b.paymentId), false);
  assert.equal((await w.billing.payment(b.paymentId)).state, 'delivered');
  await assertNoStrayCapture(w, [b.paymentId]);
});

test('p6-f02-11 AC4 / plan Risk 11: a second payment confirmed for an order already accepted accepts nothing again and is held, never claimed', async () => {
  const w = await world.get();
  const first = await startedOrder(w);
  await deliver(w, first.providerOrderId, 'completed');
  await eventually('the order to be accepted', async () => w.orders.order(first.orderId), 30_000);
  // the user starts a second payment for the same order (a second tab) and it, too, is captured
  const second = await pay(w, first.quote, first.orderId);
  await deliver(w, second.providerOrderId, 'completed');
  await drain(w);
  await sleep(1000);
  assert.equal((await accepted(w, first.userId, first.orderId)).length, 1, 'two payments accepted one order twice');
  const view = await w.orders.order(first.orderId);
  assert.equal(view.paymentId, first.paymentId, 'the first payment stays the one that accepted the order');
  const rec = await w.billing.payment(second.paymentId);
  // p6-f02-11 stops at `unclaimed`: it builds no refund (its Out of scope; plan Risk 11), so `unclaimed` is all this test needs. `refund-owed`
  // is let through only so that p5-05's handler, which sends the payment on to a refund, passes this test unchanged; the refund
  // itself is tested by p6-f09-02 (AC6), not here.
  assert.ok(rec.state === 'unclaimed' || rec.state === 'refund-owed', `the second payment is ${rec.state}: it must be held unclaimed or sent for refund, never claimed`);
  if (rec.state === 'refund-owed') assert.equal(rec.refund?.state, 'owed', 'a refund with no refund row is a refund no one sweeps');
  await assertNoStrayCapture(w, [first.paymentId, second.paymentId]);
});

test('p6-f02-11 AC2: no payment is claimed for an order that is not accepted, and none accepted without its payment claimed', async () => {
  const w = await world.get();
  const ids: string[] = [];
  for (let i = 0; i < 6; i++) {
    const o = await startedOrder(w);
    ids.push(o.paymentId);
    await deliver(w, o.providerOrderId, i % 2 ? 'completed' : 'failed');
  }
  await drain(w);
  await sleep(1000);
  for (const id of ids) {
    const p = await w.billing.payment(id);
    const view = await w.orders.order(p.ref);
    assert.equal(p.state === 'delivered', !!view, `payment ${id} (${p.state}) and order ${p.ref} (${view ? view.state : 'not accepted'}) disagree`);
  }
});

// ---- map rule 9 through the order: accept reaches the provider through billing.pay ----
test('map rule 9: orders.accept makes no provider call while a database transaction is open (no row lock or pooled connection held across the provider)', async () => {
  const w = await world.get();
  const probe = await openProbe(w.pgUrl); // its own connection: `db` joins a caller's transaction, so it cannot see one it holds
  const open: number[] = [];
  const calls: string[] = [];
  const mine = await w.stack({
    role: 'web', // enqueues only: the world's worker stays the one worker of this database
    orders: true,
    onProviderCall: async (what: string) => {
      calls.push(what);
      const rows = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
      open.push(rows[0].n);
    },
  });
  try {
    const d = await mine.orders.draft(form(), { userId: uid() });
    assert.ok(d && !d.refused && d.orderId, `orders.draft refused: ${JSON.stringify(d)}`);
    await mine.orders.summary(d.orderId);
    const calls0 = calls.length;
    const a = await mine.orders.accept(d.orderId, 'money');
    assert.ok(a && a.paymentId, `orders.accept did not start a payment: ${JSON.stringify(a)}`);
    assert.ok(calls.length > calls0, 'accept never reached the provider: the payment must start through billing.pay and the provider port');
    assert.deepEqual(open.slice(calls0).filter((n) => n > 0), [], 'accept called the provider with a transaction open (an order row lock and a pooled connection held for as long as the provider takes)');
  } finally {
    await mine.stop();
    await probe.close();
  }
});
