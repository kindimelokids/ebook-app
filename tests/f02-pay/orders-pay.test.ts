// p6-f02-11 behaviour, written first: the order is accepted when its payment is confirmed, kept as entered when it is
// not. Run: node --test tests/f02-pay/orders-pay.test.ts
// The invariant across every case: one accepted order or none, and no payment captured without its order accepted
// or held unclaimed (f02 AC26, AC28).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, drain, eventually, eventId, lazyWorld, pay, shutdown, sleep, uid } from './support.ts';

const world = lazyWorld(['orders', 'billing', 'jobs', 'catalog', 'db'], { orders: true });
after(() => shutdown([world.peek()]));

const form = (o: Record<string, unknown> = {}) => ({ topic: 'Beekeeping for beginners', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [], ...o });

/** A priced, checked order whose payment has been started on the fake provider. */
async function startedOrder(w: any, o: { userId?: string; form?: Record<string, unknown> } = {}) {
  const userId = o.userId ?? uid();
  const f = form(o.form);
  const d = await w.orders.draft(f, { userId });
  assert.ok(d && !d.refused && d.orderId, `orders.draft refused a complete Basic order: ${JSON.stringify(d)} (p6-f02-11)`);
  const orderId = d.orderId as string;
  const a = await w.orders.accept(orderId, 'money');
  assert.ok(a && !a.refused, `orders.accept(orderId, 'money') did not start a payment: ${JSON.stringify(a)}`);
  const po = [...w.fake.orders()].reverse().find((x: any) => x.ref === orderId);
  assert.ok(po, 'orders.accept started no payment at the provider for this order');
  return { userId, orderId, form: f, providerOrderId: po.providerOrderId as string, paymentId: po.paymentId as string, amount: po.amount };
}

const accepted = async (w: any, userId: string, orderId: string) => (await w.orders.listFor(userId)).filter((x: any) => x.orderId === orderId);

/** f02 AC26/AC28 as one check: every captured payment is the one that accepted its order, or is held unclaimed (or refunded). */
async function assertNoStrayCapture(w: any, ids: string[]) {
  for (const id of ids) {
    const p = await w.billing.payment(id);
    if (!p.capturedAt) continue;
    const view = await w.orders.order(p.ref);
    const heldOrRefunded = p.state === 'unclaimed' || String(p.state).startsWith('refund');
    assert.ok(heldOrRefunded || (view && view.state !== undefined && view.paymentId === id), `payment ${id} (${p.state}) was captured, yet its order ${p.ref} neither carries it nor holds it unclaimed`);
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
  assert.notEqual((await w.billing.payment(o.paymentId)).state, 'unclaimed', 'the payment that accepted the order was claimed');
  assert.equal(await w.billing.claim(o.paymentId), false, 'nobody can claim it again');
  assert.deepEqual(await w.billing.unclaimed(o.userId), []);
  await assertNoStrayCapture(w, [o.paymentId]);
});

// ---- p6-f02-11 AC3 / f02 AC16 ----
test('p6-f02-11 AC3: the admin changes the price after the user saw it; paying with the order unchanged charges the held quote', async () => {
  const w = await world.get();
  const userId = uid();
  const d = await w.orders.draft(form(), { userId });
  const seen = await w.orders.summary(d.orderId);
  assert.deepEqual(seen.quote.price, { minor: 2300, currency: 'INR' });
  const raised = await w.catalog.setTier('basic', { maxPages: 50, prices: { INR: 3000, USD: 120 }, imageCount: 5, chapterCap: 7 }, { by: 'owner' });
  assert.ok(raised && !raised.refused);
  try {
    await w.orders.accept(d.orderId, 'money');
    const po = [...w.fake.orders()].reverse().find((x: any) => x.ref === d.orderId);
    assert.deepEqual(po.amount, { minor: 2300, currency: 'INR' }, 'the user was charged the new price');
    await deliver(w, po.providerOrderId, 'completed');
    const view = await eventually('the order to be accepted', async () => w.orders.order(d.orderId), 30_000);
    assert.deepEqual(view.record.price, { minor: 2300, currency: 'INR' }, 'the order records the price paid');
    assert.deepEqual((await w.billing.payment(po.paymentId)).amount, { minor: 2300, currency: 'INR' });
  } finally {
    await w.catalog.setTier('basic', { maxPages: 50, prices: { INR: 2300, USD: 96 }, imageCount: 5, chapterCap: 7 }, { by: 'owner' });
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
  // try again
  const again = await w.orders.accept(o.orderId, 'money');
  assert.ok(again && !again.refused, `the user could not try again: ${JSON.stringify(again)}`);
  const po = [...w.fake.orders()].reverse().find((x: any) => x.ref === o.orderId);
  assert.notEqual(po.paymentId, o.paymentId, 'the retry is a new payment');
  assert.deepEqual(po.amount, o.amount);
  await deliver(w, po.providerOrderId, 'completed');
  const view = await eventually('the order to be accepted', async () => w.orders.order(o.orderId), 30_000);
  assert.equal(view.paymentId, po.paymentId);
  await drain(w);
  assert.equal((await accepted(w, o.userId, o.orderId)).length, 1);
  await assertNoStrayCapture(w, [o.paymentId, po.paymentId]);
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

test('p6-f02-11 AC4: a confirmation delivered twice accepts the order once (the same event twice, and the same event handled twice)', async () => {
  const w = await world.get();
  // (1) the provider sends the same event twice, and a second capture under a new id
  const a = await startedOrder(w);
  const id = eventId();
  await Promise.all([deliver(w, a.providerOrderId, 'completed', id), deliver(w, a.providerOrderId, 'completed', id)]);
  await deliver(w, a.providerOrderId, 'completed');
  await eventually('the order to be accepted', async () => w.orders.order(a.orderId), 30_000);
  await drain(w);
  assert.equal((await accepted(w, a.userId, a.orderId)).length, 1);
  // (2) jobs hands the confirmation to orders, a later subscriber fails, the job is tried again, orders sees it a second time
  let threw = false;
  const mine = await w.stack({
    orders: true,
    jobs: { retryDelaySecondsForTests: 1 },
    late: (b: any) => b.subscribe('PaymentConfirmed', async () => { if (!threw) { threw = true; throw new Error('a later subscriber fails once'); } }),
  });
  try {
    const b = await startedOrder(mine);
    await deliver(mine, b.providerOrderId, 'completed');
    await eventually('the order to be accepted', async () => mine.orders.order(b.orderId), 30_000);
    await drain(mine, ['billing.events'], 3000, 60_000);
    assert.ok(threw, 'the failing subscriber never ran: the redelivery was not exercised');
    assert.equal((await accepted(mine, b.userId, b.orderId)).length, 1, 'a redelivered confirmation accepted the order twice');
    assert.equal(await mine.billing.claim(b.paymentId), false);
    await assertNoStrayCapture(mine, [b.paymentId]);
  } finally {
    await mine.stop();
  }
});

test('p6-f02-11 AC4 / plan Risk 11: a second payment confirmed for an order already accepted accepts nothing again and is held, never claimed', async () => {
  const w = await world.get();
  const first = await startedOrder(w);
  await deliver(w, first.providerOrderId, 'completed');
  await eventually('the order to be accepted', async () => w.orders.order(first.orderId), 30_000);
  // the user starts a second payment for the same order (a second tab) and it, too, is captured
  const second = await pay(w, { ...(await w.orders.summary(first.orderId)).quote }, first.orderId);
  await deliver(w, second.providerOrderId, 'completed');
  await drain(w);
  await sleep(1000);
  assert.equal((await accepted(w, first.userId, first.orderId)).length, 1, 'two payments accepted one order twice');
  const view = await w.orders.order(first.orderId);
  assert.equal(view.paymentId, first.paymentId, 'the first payment stays the one that accepted the order');
  const held = (await w.billing.payment(second.paymentId)).state;
  assert.ok(held === 'unclaimed' || String(held).startsWith('refund'), `the second payment is ${held}: it must be held unclaimed or sent for refund, never claimed`);
  await assertNoStrayCapture(w, [first.paymentId, second.paymentId]);
});

test('p6-f02-11 AC2: the order\'s acceptance and its claim are one transaction: no payment is claimed for an order that is not accepted', async () => {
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
    const claimed = !['created', 'failed', 'unclaimed'].includes(p.state) && !String(p.state).startsWith('refund');
    assert.equal(claimed, !!view, `payment ${id} (${p.state}) and order ${p.ref} (${view ? view.state : 'not accepted'}) disagree`);
  }
});
