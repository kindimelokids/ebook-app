// p6-f09-03 AC3 (issuing after the commit) and AC4 (refund events), on the fake provider.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/issue.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  REASONS, TEXT, alertsFor, captured, decide, drainFor, err, eventId, keyOf, lazyWorld, ourRefund, placeRefund, providerRefunds, refundCalls,
  refunding, rowBecomes, script, seen, setProviderPayment, settle, shutdown, sleep,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-03 AC3: after the commit the entry sends one refund of the whole payment, header and receipt both rf-<id>-1; pending → row pending, payment refund-pending', async () => {
  const w = await world.get();
  for (const currency of ['INR', 'USD'] as const) {
    const p = await refunding(w, [{ status: 'pending' }], { currency });
    const s = await rowBecomes(w, p.paymentId, 'pending');
    assert.equal(s.state, 'refund-pending', `${currency}: the payment is ${s.state}`);
    const calls = refundCalls(w, p.paymentId);
    assert.equal(calls.length, 1, `${currency}: ${calls.length} refund calls`);
    assert.equal(calls[0].idempotencyKey, keyOf(p.paymentId, 1), `${currency}: the X-Refund-Idempotency header`);
    assert.equal(calls[0].receipt, keyOf(p.paymentId, 1), `${currency}: the receipt`);
    assert.deepEqual(calls[0].amount, p.amount, `${currency}: the refund is of the whole payment`);
    assert.equal(s.attempt, 1);
  }
});

test('p6-f09-03 AC3: a refund the provider answers processed records the row processed and the payment refunded', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'processed' }]);
  const s = await rowBecomes(w, p.paymentId, 'processed');
  assert.equal(s.state, 'refunded');
  assert.equal(refundCalls(w, p.paymentId).length, 1);
});

test('p6-f09-03 AC3: a refund of ours already at the provider (receipt one of its attempt keys), pending or processed, is recorded and nothing is sent', async () => {
  const w = await world.get();
  for (const status of ['pending', 'processed'] as const) {
    const p = await captured(w);
    // The call was made and its record lost: placed at the provider inside the deciding transaction, so it is there
    // before the entry's first read.
    assert.equal(await decide(w, p.paymentId, async () => { placeRefund(w, p.paymentId, { receipt: keyOf(p.paymentId, 1), status }); }), 'decided');
    const s = await rowBecomes(w, p.paymentId, status);
    assert.equal(s.state, status === 'pending' ? 'refund-pending' : 'refunded');
    assert.equal(refundCalls(w, p.paymentId).length, 0, `${status}: a second refund was sent for one already made`);
  }
});

test('p6-f09-03 AC3: the attempt is raised past every failed receipt the provider lists, by number (rf-<id>-10 after rf-<id>-9), never another payment\'s or a malformed one', async () => {
  const w = await world.get();
  const cases: { failed: (id: string) => string[]; want: number }[] = [
    { failed: (id) => [keyOf(id, 1)], want: 2 },
    { failed: (id) => [keyOf(id, 1), keyOf(id, 2)], want: 3 },
    { failed: (id) => [keyOf(id, 5)], want: 6 },
    { failed: (id) => [keyOf(id, 9), keyOf(id, 10)], want: 11 },
    { failed: (id) => [`${keyOf(id, 1)}x`, `rf-${id}-`, `rf-${id}--3`, `rf-${id}-٣`, `RF-${id}-4`], want: 1 },
    { failed: () => ['rf-pay_someone_else-7'], want: 1 },
  ];
  for (const c of cases) {
    const p = await captured(w);
    const receipts = c.failed(p.paymentId);
    assert.equal(await decide(w, p.paymentId, async () => { for (const r of receipts) placeRefund(w, p.paymentId, { receipt: r, status: 'failed' }); }), 'decided');
    script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
    await rowBecomes(w, p.paymentId, 'pending');
    const calls = refundCalls(w, p.paymentId);
    assert.equal(calls.length, 1, `failed ${JSON.stringify(receipts)}: ${calls.length} calls`);
    assert.equal(calls[0].receipt, keyOf(p.paymentId, c.want), `failed ${JSON.stringify(receipts)}`);
    assert.equal(calls[0].idempotencyKey, calls[0].receipt, 'header and receipt are the same key');
    assert.equal((await seen(w, p.paymentId)).attempt, c.want, 'the row records the attempt it sent');
  }
});

test('p6-f09-03 AC3: a payment the provider does not show captured is not refunded by the entry', async () => {
  const w = await world.get();
  const p = await captured(w);
  assert.equal(await decide(w, p.paymentId, async () => { setProviderPayment(w, p.paymentId, { status: 'authorized' }); }), 'decided');
  await drainFor(w, [p.paymentId]);
  await sleep(1000);
  assert.equal(refundCalls(w, p.paymentId).length, 0, 'a refund was sent on a payment the provider shows authorized');
  assert.notEqual((await seen(w, p.paymentId)).state, 'refunded');
});

test('p6-f09-03 AC4: refund.processed from the fake\'s event route settles a pending row processed, payment refunded, once per event id', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  const r = ourRefund(w, p.paymentId, 'pending');
  const id = eventId('rfp');
  const res = await settle(w, r.refundId, 'processed', id);
  assert.ok(res.ok, `refund.processed answered ${res.status}`);
  const s = await rowBecomes(w, p.paymentId, 'processed');
  assert.equal(s.state, 'refunded');
  for (const again of [id, id, eventId('rfp2')]) {
    const res2 = await settle(w, r.refundId, 'processed', again);
    assert.ok(res2.ok, `a redelivered refund.processed answered ${res2.status}`);
  }
  const after = await seen(w, p.paymentId);
  assert.deepEqual([after.rowState, after.state], ['processed', 'refunded']);
  assert.equal(refundCalls(w, p.paymentId).length, 1);
});

test('p6-f09-03 AC4: refund.failed moves the row back to owed with the next attempt, payment refund-owed, the owner alerted at the row\'s first failure; a redelivered or repeated refund.failed changes nothing more', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  // The table has the sweep send it again (p6-f09-04); a build that resends at once is answered pending, at attempt 2 too.
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  const failed = ourRefund(w, p.paymentId, 'pending').refundId;
  const id = eventId('rff');
  const res = await settle(w, failed, 'failed', id);
  assert.ok(res.ok, `refund.failed answered ${res.status}`);
  await drainFor(w, [p.paymentId]);
  const s = await seen(w, p.paymentId);
  assert.ok(s.rowState === 'owed' || s.rowState === 'pending', `after refund.failed the row is ${s.rowState}`);
  assert.equal(s.state, s.rowState === 'owed' ? 'refund-owed' : 'refund-pending');
  assert.equal(s.attempt, 2, `attempt ${s.attempt}: a failed key is never resent (its receipt is refused as a duplicate)`);
  const a = alertsFor(w, p.paymentId);
  assert.equal(a.length, 1, `alerts: ${JSON.stringify(a)}`);
  assert.equal(a[0].rowState, 'owed');
  for (const again of [id, eventId('rff2')]) assert.ok((await settle(w, failed, 'failed', again)).ok);
  await drainFor(w, [p.paymentId]);
  const s2 = await seen(w, p.paymentId);
  assert.deepEqual([s2.rowState, s2.attempt], [s.rowState, 2], 'one failed refund, told again, moved the row again');
  assert.equal(alertsFor(w, p.paymentId).length, 1, 'one failed refund, told twice, alerted twice');
});

test('p6-f09-03 AC4: a refund event for a refund that is not ours (no receipt of this payment) is answered 2xx and changes nothing', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  const dashboard = placeRefund(w, p.paymentId, { receipt: null, status: 'pending', amount: 1 });
  const res = await settle(w, dashboard, 'processed');
  assert.ok(res.ok, `a refund event not ours answered ${res.status}; an event handled is 2xx (map handleProviderEvent)`);
  const s = await seen(w, p.paymentId);
  assert.deepEqual([s.rowState, s.state], ['pending', 'refund-pending'], 'a refund that is not ours settled our row');
});

test('p6-f09-03 AC4: low balance → refused, next attempt, payment refund-owed, the owner alerted once at the first refusal, reason refund-refused (the same row refused again: sweep-and-stop.test.ts, p6-f09-04)', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.lowBalance)]);
  const s = await rowBecomes(w, p.paymentId, 'refused');
  assert.equal(s.state, 'refund-owed');
  assert.equal(s.attempt, 2, 'a refusal moves to a new attempt (a resent key would replay the 400)');
  const a = alertsFor(w, p.paymentId);
  assert.equal(a.length, 1, `alerts: ${JSON.stringify(a)}`);
  assert.equal(a[0].rowState, 'refused');
  assert.equal(a[0].reason, REASONS.firstRefusal);
});

test('p6-f09-03 AC4: a timeout, an unnamed 5xx and the 409 "still in progress" leave the row owed under the same key, and the retry sends that key again', async () => {
  const w = await world.get();
  for (const first of [{ timeout: true } as const, err('Internal server error', 500), err('Bad gateway', 502), err(TEXT.sameKeyInProgress, 409)]) {
    const p = await refunding(w, [first, { status: 'pending' }]);
    const s = await rowBecomes(w, p.paymentId, 'pending', 30_000);
    const keys = refundCalls(w, p.paymentId).map((c: any) => c.idempotencyKey);
    assert.ok(keys.length >= 2, `${JSON.stringify(first)}: not sent again (${keys.length} calls)`);
    assert.ok(keys.every((k: string) => k === keyOf(p.paymentId, 1)), `${JSON.stringify(first)}: keys ${JSON.stringify(keys)}; only a refusal or failure moves to a new key`);
    assert.equal(s.attempt, 1);
    assert.equal(alertsFor(w, p.paymentId).length, 0, `${JSON.stringify(first)}: an alert for a transient answer`);
  }
});

test('p6-f09-03 AC4: a timeout after the refund landed resends the same key, the provider replays it, and exactly one refund exists', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ timeout: true, applied: { status: 'pending' } }, 'pass']);
  await rowBecomes(w, p.paymentId, 'pending', 30_000);
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed').length, 1, `refunds at the provider: ${JSON.stringify(providerRefunds(w, p.paymentId))}`);
  assert.ok(refundCalls(w, p.paymentId).every((c: any) => c.receipt === keyOf(p.paymentId, 1)));
});
