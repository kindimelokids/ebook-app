// p6-f02-07 / ADR 0002 Decision 3: an event is enqueued in the transaction that records it, so it exists only if
// that transaction commits. Run: node --test tests/f02-pay/billing-events.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, drain, eventId, lazyWorld, pay, paymentState, quoteFor, shutdown } from './support.ts';

const world = lazyWorld(['billing', 'jobs', 'db', 'catalog']);
after(() => shutdown([world.peek()]));

const eventJobs = (w: any) => w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events'`).then((r: any) => r[0].n);

test('ADR 0002 Decision 3: a PaymentConfirmed published in a db.tx that rolls back is never delivered', async () => {
  const w = await world.get();
  const p = await pay(w, quoteFor(w));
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
  const p = await pay(w, quoteFor(w));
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
  const p = await pay(w, quoteFor(w));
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
  const p = await pay(w, quoteFor(w));
  await w.db.tx(async () => {
    await w.billing.handleProviderEvent(w.fake.webhook(p.providerOrderId, 'completed', { eventId: eventId() }));
  });
  await drain(w);
  assert.equal(w.seen.confirmed.get(p.paymentId), 1);
});

test('ADR 0002 Decision 3: a handler that fails once is run again: PaymentConfirmed arrives at least once, the payment is claimable once', async () => {
  const w = await world.get();
  let thrown = false;
  const mine = await w.stack({
    jobs: { retryDelaySecondsForTests: 1 },
    before: (b) => b.subscribe('PaymentConfirmed', async () => { if (!thrown) { thrown = true; throw new Error('subscriber fails once'); } }),
  });
  try {
    const p = await pay(mine, quoteFor(mine));
    await deliver(mine, p.providerOrderId, 'completed');
    await drain(mine, ['billing.events'], 3000, 60_000);
    assert.ok(thrown, 'the failing subscriber never ran');
    assert.ok((mine.seen.confirmed.get(p.paymentId) ?? 0) >= 1, 'the failed delivery was not tried again');
    assert.equal(await mine.billing.claim(p.paymentId), true);
    assert.equal(await mine.billing.claim(p.paymentId), false);
  } finally {
    await mine.stop();
  }
});
