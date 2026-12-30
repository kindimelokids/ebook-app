// p6-f02-07 / ADR 0002 Decision 3: an event is enqueued in the transaction that records it, so it exists only if
// that transaction commits. Run: node --test tests/f02-pay/billing-events.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, drain, eventId, eventually, failWrites, lazyWorld, pay, paymentState, quoteFor, shutdown } from './support.ts';

// Retries after one second (a test-only option), so a failed delivery is tried again within the test; the queue's real
// settings are read back from a world that does not set it, in jobs.test.ts.
const world = lazyWorld(['billing', 'jobs', 'db', 'catalog'], { jobs: { retryDelaySecondsForTests: 1 } });
after(() => shutdown([world.peek()]));

const eventJobs = (w: any) => w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events'`).then((r: any) => r[0].n);

test('ADR 0002 Decision 3: a PaymentConfirmed published in a db.tx that rolls back is never delivered', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  const jobsBefore = await eventJobs(w);
  const id = eventId();
  await assert.rejects(
    w.db.tx(async () => {
      const res = await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'completed', { eventId: id }));
      assert.ok(res.ok, 'inside the caller\'s transaction the event is handled as usual');
      throw new Error('the caller rolls back');
    }),
    /the caller rolls back/,
  );
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), undefined, 'a rolled-back confirmation was delivered');
  assert.equal(await eventJobs(w), jobsBefore, 'a rolled-back enqueue left a job behind');
  assert.equal(await paymentState(w, p.paymentId), 'created', 'a rolled-back capture is not recorded');
  assert.equal(await w.billing.claim(p.paymentId), false);
});

test('ADR 0002 Decision 3: after a rollback the same event id is not spent: its redelivery confirms once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  const id = eventId();
  await assert.rejects(
    w.db.tx(async () => {
      await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'completed', { eventId: id }));
      throw new Error('rollback');
    }),
  );
  assert.ok((await deliver(w, p.providerOrderId, 'completed', id)).ok);
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1, 'the recorded-event-id check must roll back with the transaction');
  assert.equal(await paymentState(w, p.paymentId), 'unclaimed');
});

test('ADR 0002 Decision 3: a PaymentFailed in a rolled-back transaction is never delivered either', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await assert.rejects(
    w.db.tx(async () => {
      await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'failed', { eventId: eventId() }));
      throw new Error('rollback');
    }),
  );
  await drain(w);
  assert.equal(w.seen.failed.get(p.paymentId), undefined);
  assert.equal(await paymentState(w, p.paymentId), 'created');
});

test('ADR 0002 Decision 3: a committed confirmation is delivered, and only once, with the row it was enqueued with', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  await w.db.tx(async () => {
    await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'completed', { eventId: eventId() }));
  });
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
});

test('ADR 0002 Decision 3: an enqueue that fails when no caller holds a transaction loses nothing: the capture is not recorded, and the same event, sent again, is delivered once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  const id = eventId();
  const off = await failWrites(w.db, 'pgboss.job', "new.name = 'billing.events'", 'insert');
  try {
    // no db.tx of ours: billing opens and commits its own. If the record committed and the enqueue came after, the
    // enqueue's failure would leave a recorded capture with no event, and the provider's retry would find the id spent.
    // map `billing`: outside a caller's db.tx, handleProviderEvent answers 500 and does not throw while `db` is connected (it throws only when `db` is not connected). No db.tx of ours is open here and `db` is connected, so a failed enqueue is answered, not raised, and the answer is not 2xx.
    let threw: unknown;
    const answer = await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'completed', { eventId: id })).catch((e: unknown) => { threw = e; });
    assert.equal(threw, undefined, `handleProviderEvent threw on an enqueue failure (the map: with `db` connected and no caller db.tx, it answers 500 and does not throw): ${String(threw)}`);
    assert.ok(answer instanceof Response, 'handleProviderEvent must resolve with a Response');
    assert.ok(!answer.ok, 'the event was acknowledged although its confirmation could not be enqueued: the provider will not send it again');
    assert.equal(await paymentState(w, p.paymentId), 'created', 'the capture was recorded without its event: the record and the enqueue are not one transaction');
  } finally {
    await off();
  }
  assert.ok((await deliver(w, p.providerOrderId, 'completed', id)).ok, 'the provider\'s retry of the same event');
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1, 'the confirmation was lost');
  assert.equal(await paymentState(w, p.paymentId), 'unclaimed');
});

test('ADR 0002 Decision 3: a handler that fails once is run again: it runs a second time, and the payment is still claimable once', async () => {
  const w = await world.get();
  const p = await pay(w, await quoteFor(w));
  w.faults.failConfirmed(p.paymentId, 1);
  await deliver(w, p.providerOrderId, 'completed');
  await eventually('the failed delivery to be run again', () => w.faults.calls(p.paymentId) >= 2, 30_000);
  assert.equal(w.faults.calls(p.paymentId), 2, 'the subscriber that failed once ran twice: once failed, once again');
  await drain(w, ['billing.events'], 3000, 60_000);
  assert.ok((w.seen.confirmed.get(p.paymentId) ?? 0) >= 1, 'the event was never delivered to the other subscriber');
  assert.equal(await w.billing.claim(p.paymentId), true);
  assert.equal(await w.billing.claim(p.paymentId), false);
});
