// Invariants that hold for every order and repetition of provider events, not only the examples in billing-pay.
// Seeded, so a failure prints the seed that replays it. Run: node --test tests/f02-pay/billing-invariants.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { deliver, drain, eventId, lazyWorld, pay, prng, quoteFor, shutdown, type Outcome } from './support.ts';

const world = lazyWorld(['billing', 'jobs', 'db', 'catalog']);
after(() => shutdown([world.peek()]));

const SEEDS = [1, 7, 42, 2026, 20261229];
const OUTCOMES: Outcome[] = ['completed', 'failed', 'cancelled'];

test('invariant: whatever the order, repetition and overlap of events, a payment is captured iff a capture arrived, confirmed at most once, claimed at most once', async () => {
  const w = await world.get();
  type Run = { seed: number; i: number; paymentId: string; sent: Outcome[]; amount: number };
  const runs: Run[] = [];
  for (const seed of SEEDS) {
    const rnd = prng(seed);
    for (let i = 0; i < 6; i++) {
      const q = await quoteFor(w, { currency: rnd() < 0.5 ? 'INR' : 'USD', spec: { tier: rnd() < 0.5 ? 'basic' : 'premium', pages: 24 + Math.floor(rnd() * 26) } });
      const p = await pay(w, q);
      const sent: Outcome[] = [];
      const n = 1 + Math.floor(rnd() * 6);
      const batch: Promise<unknown>[] = [];
      const dupOutcome = OUTCOMES[Math.floor(rnd() * 3)];
      for (let k = 0; k < n; k++) {
        // a quarter of the deliveries are replays of one event (same id, same body), a third overlap the next one
        const replay = rnd() < 0.25;
        const o = replay ? dupOutcome : OUTCOMES[Math.floor(rnd() * 3)];
        sent.push(o);
        const id = replay ? 'dup-' + seed + '-' + i + '-' + w.clock.now() : eventId();
        const d = deliver(w, p.providerOrderId, o, id);
        if (rnd() < 0.33) batch.push(d);
        else await d;
      }
      await Promise.all(batch);
      runs.push({ seed, i, paymentId: p.paymentId, sent, amount: q.price.minor });
    }
  }
  await drain(w, ['billing.events'], 2000, 60_000);
  for (const r of runs) {
    const where = `seed ${r.seed} payment ${r.i}, events ${JSON.stringify(r.sent)}`;
    const rec = await w.billing.payment(r.paymentId);
    const sawCapture = r.sent.some((o) => o === 'completed');
    const sawFailure = r.sent.some((o) => o !== 'completed');
    assert.equal(rec.state, sawCapture ? 'unclaimed' : sawFailure ? 'failed' : 'created', `${where}: state ${rec.state}`);
    assert.equal(rec.amount.minor, r.amount, `${where}: the amount changed`);
    const confirmed = w.seen.confirmed.get(r.paymentId) ?? 0;
    const failed = w.seen.failed.get(r.paymentId) ?? 0;
    assert.equal(confirmed, rec.state === 'unclaimed' ? 1 : 0, `${where}: confirmed ${confirmed} times, state ${rec.state}`);
    assert.ok(failed <= 1, `${where}: PaymentFailed ${failed} times`);
    if (!sawFailure) assert.equal(failed, 0, `${where}: PaymentFailed for a payment that never failed`);
    if (sawFailure && !sawCapture) assert.equal(failed, 1, `${where}: a failed payment is announced once, got ${failed}`);
    const claims = await Promise.all([w.billing.claim(r.paymentId), w.billing.claim(r.paymentId), w.billing.claim(r.paymentId)]);
    assert.equal(claims.filter(Boolean).length, rec.state === 'unclaimed' ? 1 : 0, `${where}: claims ${JSON.stringify(claims)}`);
  }
});

test('invariant: a payment that was captured is never reported failed afterwards, in any of the six orders of one capture, one failure, one cancel', async () => {
  const w = await world.get();
  const perms: Outcome[][] = [
    ['completed', 'failed', 'cancelled'], ['completed', 'cancelled', 'failed'], ['failed', 'completed', 'cancelled'],
    ['failed', 'cancelled', 'completed'], ['cancelled', 'completed', 'failed'], ['cancelled', 'failed', 'completed'],
  ];
  const made: { paymentId: string; order: Outcome[] }[] = [];
  for (const order of perms) {
    const p = await pay(w, await quoteFor(w));
    for (const o of order) await deliver(w, p.providerOrderId, o);
    made.push({ paymentId: p.paymentId, order });
  }
  await drain(w);
  for (const { paymentId, order } of made) {
    const rec = await w.billing.payment(paymentId);
    assert.equal(rec.state, 'unclaimed', `order ${order.join('>')}`);
    assert.equal(w.seen.confirmed.get(paymentId), 1, `order ${order.join('>')}`);
    const captureAt = order.indexOf('completed');
    const failuresBefore = order.slice(0, captureAt).length;
    assert.equal(w.seen.failed.get(paymentId) ?? 0, failuresBefore > 0 ? 1 : 0, `order ${order.join('>')}: PaymentFailed is announced for a failure that came before the capture only, once`);
  }
});

test('invariant: the amount sent to the provider for any seeded tier, page count and currency is exactly the quote', async () => {
  const w = await world.get();
  const rnd = prng(99);
  for (let i = 0; i < 25; i++) {
    const tier = rnd() < 0.5 ? 'basic' : 'premium';
    const pages = tier === 'basic' ? 24 + Math.floor(rnd() * 27) : 24 + Math.floor(rnd() * 277);
    const currency = rnd() < 0.5 ? 'INR' : 'USD';
    const q = await quoteFor(w, { currency, spec: { tier, pages } });
    const p = await pay(w, q);
    assert.deepEqual(w.fake.orders().find((o: any) => o.paymentId === p.paymentId).amount, q.price, `${tier} ${pages} pages ${currency}`);
  }
});
