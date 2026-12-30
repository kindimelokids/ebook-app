// p6-f09-04: the sweep, the daily jobs, the capture nudge, the stop and its bounds; provider-calls.md §The stop's
// regression steps 1-6. Every timed duty is driven by calling its handler with the injected clock and the fake's
// created_at, never by pg-boss's cron, and each bound is asserted one minute before and after its edge. The capture
// nudge's tests are in files of their own (capture-nudge*.test.ts): this file's tests leave refused rows behind.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/sweep-and-stop.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY, HOUR, MIN, REASONS, TEXT, ageMark, agedAt, fakeApi, alertsFor, api, createdAtForMark, daily, decide, drainFor, enqueuedKeys, err, eventually,
  iso, keyOf, lazyWorld, ourRefund, placeRefund, providerRefunds, refundCalls, refunding, rowBecomes, safeDay, script, seen, setProviderPayment,
  settle, shutdown, sweep, type World,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

const stoppedAlerts = (w: World, id: string) => alertsFor(w, id).filter((a) => a.rowState === 'stopped');

// ---- AC2: what each timed duty enqueues ----

test('p6-f09-04 AC2: the 10-minute sweep enqueues every owed and owner-fix row as <provider key>:sweep:<slot>, and no refused, pending, stopped or processed row', async () => {
  const w = await world.get();
  const owed = await refunding(w, [err(TEXT.otherOperation)]);
  const fix = await refunding(w, [err('A refund could not be created for an unknown reason.')]);
  const refused = await refunding(w, [err(TEXT.lowBalance)]);
  const pending = await refunding(w, [{ status: 'pending' }]);
  const stopped = await refunding(w, [err(TEXT.dispute)]);
  const processed = await refunding(w, [{ status: 'processed' }]);
  for (const [p, r] of [[owed, 'owed'], [fix, 'owner-fix'], [refused, 'refused'], [pending, 'pending'], [stopped, 'stopped'], [processed, 'processed']] as const) await rowBecomes(w, p.paymentId, r);
  const attemptOf = async (id: string) => (await seen(w, id)).attempt as number;
  const want = new Set([`${keyOf(owed.paymentId, await attemptOf(owed.paymentId))}`, `${keyOf(fix.paymentId, await attemptOf(fix.paymentId))}`]);
  w.clock.advance(10 * MIN);
  const slot = await sweep(w);
  const keys = enqueuedKeys(w, 'sweep', `:sweep:${slot}`);
  const mine = (id: string) => keys.filter((k) => k.startsWith(`rf-${id}-`));
  for (const id of [owed.paymentId, fix.paymentId]) assert.equal(mine(id).length, 1, `the sweep enqueued ${JSON.stringify(mine(id))} for ${id}`);
  for (const k of [...mine(owed.paymentId), ...mine(fix.paymentId)]) assert.ok(want.has(k.slice(0, -`:sweep:${slot}`.length)), `${k} is not <the row's current provider key>:sweep:${slot}`);
  for (const p of [refused, pending, stopped, processed]) assert.deepEqual(mine(p.paymentId), [], `the sweep took a row that is not owed, owner-fix or closing: ${p.paymentId}`);
  await sweep(w, w.clock.now()); // the same slot again: one entry per key, so nothing new
  assert.equal(enqueuedKeys(w, 'sweep', `:sweep:${slot}`).filter((k) => k.includes(owed.paymentId)).length, 1);
  await drainFor(w, [owed.paymentId, fix.paymentId]);
  assert.ok(refundCalls(w, owed.paymentId).length >= 2, 'the swept owed row was not sent again');
  assert.ok(refundCalls(w, fix.paymentId).length >= 2, 'the swept owner-fix row was not sent again (a key fix is taken up within 10 minutes)');
});

test('p6-f09-04 AC2: the daily job retries every refused row and reads every pending one as <provider key>:day:<date>; a pending refund whose event was lost is recorded by the read', async () => {
  const w = await world.get();
  const refused = await refunding(w, [err(TEXT.lowBalance)]);
  const pending = await refunding(w, [{ status: 'pending' }]);
  const owed = await refunding(w, [err(TEXT.otherOperation)]);
  await rowBecomes(w, refused.paymentId, 'refused');
  await rowBecomes(w, pending.paymentId, 'pending');
  await rowBecomes(w, owed.paymentId, 'owed');
  // the refund processes at the provider and its event never arrives
  const lost = ourRefund(w, pending.paymentId, 'pending').refundId;
  fakeApi(w.fake, 'settleRefund').call(w.fake, lost, 'processed', { eventId: 'never-delivered' });
  w.clock.advance(DAY);
  const slot = await daily(w);
  const date = slot.slice(0, 10);
  const keys = enqueuedKeys(w, 'day', `:day:${date}`);
  assert.equal(keys.filter((k) => k.startsWith(`rf-${refused.paymentId}-`)).length, 1, `the daily job did not retry the refused row: ${JSON.stringify(keys)}`);
  assert.equal(keys.filter((k) => k.startsWith(`rf-${pending.paymentId}-`)).length, 1, `the daily job did not read the pending row: ${JSON.stringify(keys)}`);
  assert.equal(keys.filter((k) => k.startsWith(`rf-${owed.paymentId}-`)).length, 0, 'the daily job took an owed row (the sweep\'s)');
  const s = await rowBecomes(w, pending.paymentId, 'processed');
  assert.equal(s.state, 'refunded', 'the daily read did not record the refund the provider shows processed');
  assert.equal(refundCalls(w, pending.paymentId).length, 1, 'the daily read of a pending row sent a refund');
  assert.ok(refundCalls(w, refused.paymentId).length >= 2, 'the refused row was not retried');
});

test('p6-f09-04 AC2 (invariant 7; round 1 Medium 3): a row refused again and again by the daily retry, each time under a new attempt key, alerts the owner once: one refund-refused alert', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.lowBalance)]); // the low balance stays in force
  await rowBecomes(w, p.paymentId, 'refused');
  for (let d = 0; d < 2; d++) {
    w.clock.advance(DAY);
    await daily(w);
    await drainFor(w, [p.paymentId]);
  }
  const s = await seen(w, p.paymentId);
  assert.equal(s.rowState, 'refused', `a refused row refused again is ${s.rowState}`);
  assert.ok(refundCalls(w, p.paymentId).length >= 3, `the daily retry did not send the refused row again: ${refundCalls(w, p.paymentId).length} refund calls`);
  assert.ok((s.attempt as number) >= 4, `three refusals leave attempt ${s.attempt}, not 4 or more: a refusal moves to a new attempt`);
  const a = alertsFor(w, p.paymentId);
  assert.deepEqual(a.map((x) => x.reason), [REASONS.firstRefusal], `a refusal repeated under a new attempt key alerted again (one alert per situation): ${JSON.stringify(a.map((x) => x.key))}`);
});

// ---- AC3: the stop ----

test('p6-f09-04 AC3: the age mark (provider created_at + 6 calendar months + 14 days): one minute before it the refund is sent; one minute after it the row is stopped, nothing sent, the owner alerted once', async () => {
  const w = await world.get();
  safeDay(w);
  const before = await agedAt(w, w.clock.now() + MIN);
  const afterMark = await agedAt(w, w.clock.now() - MIN);
  assert.equal(ageMark(createdAtForMark(w.clock.now() + MIN)), w.clock.now() + MIN, 'fixture');
  for (const p of [before, afterMark]) script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  assert.equal(await decide(w, before.paymentId), 'decided');
  assert.equal(await decide(w, afterMark.paymentId), 'decided');
  const b = await rowBecomes(w, before.paymentId, 'pending');
  assert.equal(b.state, 'refund-pending', 'one minute before the mark the refund was not sent');
  const a = await rowBecomes(w, afterMark.paymentId, 'stopped');
  assert.equal(a.state, 'refund-owed', 'a stopped row leaves the payment refund-owed');
  assert.equal(refundCalls(w, afterMark.paymentId).length, 0, 'a refund was sent past the age mark');
  assert.equal(stoppedAlerts(w, afterMark.paymentId).length, 1);
});

test('p6-f09-04 AC3: 3 failed refunds on one row stop it (regression step 4): failures 1 and 2 → owed, one alert at the first; failure 3 → stopped, one alert', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'failed' }]);
  for (let i = 0; i < 6 && (await seen(w, p.paymentId)).rowState !== 'stopped'; i++) {
    await drainFor(w, [p.paymentId]);
    w.clock.advance(10 * MIN);
    await sweep(w);
    await drainFor(w, [p.paymentId]);
  }
  const s = await seen(w, p.paymentId);
  assert.equal(s.rowState, 'stopped', `after ${refundCalls(w, p.paymentId).length} failed refunds the row is ${s.rowState}`);
  assert.equal(refundCalls(w, p.paymentId).length, 3, 'the failure bound is 3 failed refunds');
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status === 'failed').length, 3);
  const a = alertsFor(w, p.paymentId);
  assert.equal(a.filter((x) => x.rowState === 'owed').length, 1, `alerts ${JSON.stringify(a.map((x) => [x.reason, x.rowState]))}: one at the first failure only`);
  assert.equal(a.filter((x) => x.rowState === 'stopped').length, 1, 'one alert at the stop');
  assert.equal(a.length, 2);
});

test('p6-f09-04 AC3: refusals and timeouts are not failed refunds and never count toward the bound', async () => {
  const w = await world.get();
  // Four timeouts on attempt 1's key (resent by the runner's retry), then a refusal in force: four more attempts refused.
  const p = await refunding(w, [{ timeout: true }, { timeout: true }, { timeout: true }, { timeout: true }, err(TEXT.otherOperation)]);
  for (let i = 0; i < 4; i++) {
    await drainFor(w, [p.paymentId], 1200, 60_000); // the runner's retries back off: 1, 2, 4, 8 s
    w.clock.advance(10 * MIN);
    await sweep(w);
  }
  await drainFor(w, [p.paymentId], 1200, 60_000);
  const calls = refundCalls(w, p.paymentId);
  const timedOut = calls.filter((c: any) => c.receipt === keyOf(p.paymentId, 1)).length;
  assert.ok(timedOut >= 4, `the four timeouts were not each resent under attempt 1's key: ${timedOut} calls carry it`);
  assert.ok(calls.length >= 8, `${calls.length} refund calls: four timeouts and four refusals were not all sent`);
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status === 'failed').length, 0, 'fixture: a timeout or a refusal left a failed refund');
  assert.equal((await seen(w, p.paymentId)).rowState, 'owed', 'timeouts or refusals were counted as failures');
});

test('p6-f09-04 AC3: a part refund someone else made (refund_status partial, no refund of ours) stops the row with nothing sent', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.otherOperation)]);
  await rowBecomes(w, p.paymentId, 'owed');
  const calls = refundCalls(w, p.paymentId).length;
  placeRefund(w, p.paymentId, { receipt: null, status: 'processed', amount: 100 });
  w.clock.advance(10 * MIN);
  await sweep(w);
  const s = await rowBecomes(w, p.paymentId, 'stopped');
  assert.equal(s.state, 'refund-owed');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'a refund was sent over a part refund made by hand');
  assert.equal(stoppedAlerts(w, p.paymentId).length, 1);
});

test('p6-f09-04 AC3: a stopped row is listed once by payments({refundRows: \'owner\'}) with its payment, row state and first alert time; owed, pending and processed rows are not', async () => {
  const w = await world.get();
  const payments = api(w.billing, 'payments');
  const stopped = await refunding(w, [err(TEXT.methodUnsupported)]);
  const fix = await refunding(w, [err(TEXT.refundsOffUpi)]);
  const pending = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, stopped.paymentId, 'stopped');
  await rowBecomes(w, fix.paymentId, 'owner-fix');
  await rowBecomes(w, pending.paymentId, 'pending');
  const list = await payments({ refundRows: 'owner' });
  assert.ok(Array.isArray(list), `payments({refundRows: 'owner'}) answered ${JSON.stringify(list)}, not a list`);
  const entry = (id: string) => list.filter((e: any) => JSON.stringify(e).includes(id));
  for (const [p, state] of [[stopped, 'stopped'], [fix, 'owner-fix']] as const) {
    const e = entry(p.paymentId);
    assert.equal(e.length, 1, `${state} row listed ${e.length} times`);
    assert.ok(JSON.stringify(e[0]).includes(`"${state}"`), `the listing does not give the row state ${state}: ${JSON.stringify(e[0])}`);
    assert.ok(w.sends.some((s) => s[3]?.paymentId === p.paymentId), `${state}: no alert was sent`);
    // the clock has not moved in this test, so the first alert was sent at its time
    assert.ok(JSON.stringify(e[0]).includes(iso(w.clock.now())), `the listing does not give the first alert time ${iso(w.clock.now())}: ${JSON.stringify(e[0])}`);
  }
  assert.equal(entry(pending.paymentId).length, 0, 'a pending row is not the owner\'s call');
});

// ---- AC4: owner-fix, the 24-hour owed alert, a failing daily read, the close note ----

test('p6-f09-04 AC4: an owner-fix row is alerted at once, resent by the sweep, and stopped 7 days after it went owner-fix: not at 7 days less a minute, at 7 days and a minute', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.refundsOff)]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  const t0 = w.clock.now();
  assert.equal(alertsFor(w, p.paymentId).filter((a) => a.rowState === 'owner-fix').length, 1, 'owner-fix is alerted at once');
  w.clock.set(t0 + 7 * DAY - MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  const before = await seen(w, p.paymentId);
  assert.equal(before.rowState, 'owner-fix', `7 days less a minute after owner-fix the row is ${before.rowState}`);
  const callsBefore = refundCalls(w, p.paymentId).length;
  assert.ok(callsBefore >= 2, 'the sweep did not resend the owner-fix row');
  w.clock.set(t0 + 7 * DAY + MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  const s = await seen(w, p.paymentId);
  assert.equal(s.rowState, 'stopped', `7 days and a minute after owner-fix the row is ${s.rowState}`);
  assert.equal(s.state, 'refund-owed');
  assert.equal(stoppedAlerts(w, p.paymentId).length, 1);
  assert.equal(alertsFor(w, p.paymentId).filter((a) => a.rowState === 'owner-fix').length, 1, 'owner-fix alerted again on a resend');
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  assert.ok(refundCalls(w, p.paymentId).length <= callsBefore + 1, 'a stopped row was resent');
});

test('p6-f09-04 AC4: a row owed for 24 hours alerts the owner once: not at 24 hours less a minute, once at 24 hours and a minute, not again', async () => {
  const w = await world.get();
  const t0 = w.clock.now();
  const p = await refunding(w, [err(TEXT.otherOperation)]); // clears with time; this one never does
  await rowBecomes(w, p.paymentId, 'owed');
  assert.equal(alertsFor(w, p.paymentId).length, 0, 'another payment operation in progress is not alerted at once');
  w.clock.set(t0 + 24 * HOUR - MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  assert.equal(alertsFor(w, p.paymentId).length, 0, 'alerted before the row had been owed 24 hours');
  w.clock.set(t0 + 24 * HOUR + MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  const a = alertsFor(w, p.paymentId);
  assert.equal(a.length, 1, `24 hours and a minute owed: ${a.length} alerts`);
  assert.equal(a[0].rowState, 'owed');
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  assert.equal(alertsFor(w, p.paymentId).length, 1, 'the 24-hour alert was sent again');
});

test('p6-f09-04 AC4: a pending row whose daily read fails (the owner\'s keys) stays pending, its payment refund-pending (known-issues-architecture §risk-001…m1 round 1, finding 3)', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  for (const fault of [err(TEXT.badKey, 401), err(TEXT.noMerchant, 500), err('A new 400 nobody named.'), { timeout: true } as const]) {
    script(w, 'read', p.paymentId, [fault]);
    w.clock.advance(DAY);
    await daily(w);
    await drainFor(w, [p.paymentId]).catch(() => {}); // a timed-out read may retry
    const s = await seen(w, p.paymentId);
    assert.deepEqual([s.rowState, s.state], ['pending', 'refund-pending'], `after a daily read answered ${JSON.stringify(fault)}`);
  }
  script(w, 'read', p.paymentId, ['pass']);
  assert.equal(refundCalls(w, p.paymentId).length, 1, 'a failed read of a pending row sent a second refund');
});

test('p6-f09-04 AC4: the owner\'s close note (rf_closed_by_owner) found by step 1\'s read closes the row closed-by-owner, the payment refunded-by-owner, nothing sent, the owner alerted once with the close time (Issuing step 2)', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.refundsOffUpi)]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  const calls = refundCalls(w, p.paymentId).length;
  const closedAt = iso(w.clock.now() - HOUR);
  setProviderPayment(w, p.paymentId, { notes: { rf_closed_by_owner: closedAt } });
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // Razorpay enabled UPI refunds meanwhile: a call would now succeed
  w.clock.advance(10 * MIN);
  await sweep(w);
  const s = await rowBecomes(w, p.paymentId, 'closed-by-owner');
  assert.equal(s.state, 'refunded-by-owner');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'a refund was sent on a payment the owner closed');
  const noted = alertsFor(w, p.paymentId).filter((a) => a.reason === REASONS.closeNoteFound);
  assert.equal(noted.length, 1, `the owner is alerted once, reason ${REASONS.closeNoteFound}: ${JSON.stringify(alertsFor(w, p.paymentId))}`);
  assert.equal(noted[0].params.closedAt, closedAt, 'the close-note-found alert carries the note\'s close time as closedAt (VERIFY.md §Output contract)');
});

// ---- AC5: provider-calls.md §The stop, regression steps 1-6 ----

// Regression steps 1-2 (a capture nudges a refused row past its age mark) are capture-nudge-past-mark.test.ts's.

test('p6-f09-04 AC5: regression step 3: a refund sent the day before the mark fails after it → stopped, not owed', async () => {
  const w = await world.get();
  safeDay(w);
  const p = await agedAt(w, w.clock.now() + DAY);
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  assert.equal(await decide(w, p.paymentId), 'decided');
  await rowBecomes(w, p.paymentId, 'pending');
  w.clock.advance(DAY + HOUR);
  await settle(w, ourRefund(w, p.paymentId, 'pending').refundId, 'failed');
  const s = await rowBecomes(w, p.paymentId, 'stopped');
  assert.equal(s.state, 'refund-owed');
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]);
  assert.equal(refundCalls(w, p.paymentId).length, 1, 'a failed refund past the mark was sent again');
  assert.equal(stoppedAlerts(w, p.paymentId).length, 1);
});

test('p6-f09-04 AC5: regression step 5: "Refunds cannot be created on your account for upi payments." → owner-fix, alerted at once, resent every 10 minutes; "Refund is currently not supported for this payment method." → stopped at once', async () => {
  const w = await world.get();
  const upi = await refunding(w, [err(TEXT.refundsOffUpi)]);
  const method = await refunding(w, [err(TEXT.methodUnsupported)]);
  await rowBecomes(w, upi.paymentId, 'owner-fix');
  await rowBecomes(w, method.paymentId, 'stopped');
  assert.equal(alertsFor(w, upi.paymentId).length, 1);
  for (let i = 0; i < 3; i++) {
    w.clock.advance(10 * MIN);
    await sweep(w);
    await drainFor(w, [upi.paymentId, method.paymentId]);
  }
  assert.equal(refundCalls(w, upi.paymentId).length, 4, 'the owner-fix row is resent at each 10-minute sweep');
  assert.equal(refundCalls(w, method.paymentId).length, 1, 'the stopped row was resent');
  assert.equal((await seen(w, upi.paymentId)).rowState, 'owner-fix');
});

test('p6-f09-04 AC5: regression step 6: "another payment operation is in progress" stays owed and is resent; "Refund has already been processed." records the refund found', async () => {
  const w = await world.get();
  const busy = await refunding(w, [err(TEXT.otherOperation), { status: 'pending' }]);
  const done = await refunding(w, [{ error: { status: 400, description: TEXT.alreadyProcessed }, applied: { status: 'processed' } }]);
  await eventually('the busy row to be owed or resent', async () => ['owed', 'pending'].includes((await seen(w, busy.paymentId)).rowState ?? ''));
  w.clock.advance(10 * MIN);
  await sweep(w);
  const b = await rowBecomes(w, busy.paymentId, 'pending');
  assert.equal(b.state, 'refund-pending');
  const d = await rowBecomes(w, done.paymentId, 'processed');
  assert.equal(d.state, 'refunded');
  assert.equal(alertsFor(w, busy.paymentId).length + alertsFor(w, done.paymentId).length, 0, 'neither answer is the stop, nor alerted at once');
});
