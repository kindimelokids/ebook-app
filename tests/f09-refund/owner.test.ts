// p6-f09-05: the owner's call on a stopped or owner-fix row: issue it again, or close it as refunded outside Razorpay.
// provider-calls.md §The stop and the failure bound, "The owner's call"; regression step 8 and step 7's not-erased variant.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/owner.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR, MIN, ON_CALL, REASONS, TEXT, alertsFor, captured, expectRefused, expectResolved, api, db, drainFor, enqueuedKeys, err, iso, keyOf, lazyWorld,
  onCallsSince, ownerCallOf, placeRefund, providerPayment, providerRefunds, refundCalls, refunding, rowBecomes, script, seen, setProviderPayment,
  shutdown, sweep, type World,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

const OWNER_ID = 'owner-1';
const reissue = (w: World, id: string) => api(w.billing, 'resolveRefund')(id, { reissue: true }, OWNER_ID);
const close = (w: World, id: string, note = 'Paid by NEFT, UTR 4021 7788 1290') => api(w.billing, 'resolveRefund')(id, { closedOutside: note }, OWNER_ID);

async function stoppedRow(w: World) {
  const p = await refunding(w, [err(TEXT.dispute)]);
  await rowBecomes(w, p.paymentId, 'stopped');
  return p;
}
async function ownerFixRow(w: World, fault = err(TEXT.refundsOffUpi)) {
  const p = await refunding(w, [fault]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  return p;
}
const closeKeyOf = (w: World, id: string) => enqueuedKeys(w, 'close').filter((k) => k.startsWith(`rf-${id}-`));

/**
 * After a reissue the `owed` row is sent by the next 10-minute sweep, as provider-calls §Keys lists its triggers; 05 may
 * also send it at once, but is not asked to (VERIFY.md §Settled interfaces; round 1 Medium 5).
 */
async function nextSweep(w: World): Promise<void> {
  w.clock.advance(10 * MIN);
  await sweep(w);
}

/** The owner's id and call, as `billing.payment(id).refund.ownerCall` reads it (VERIFY.md §Settled interfaces; round 1 Low 12). */
async function assertOwnerCall(w: World, id: string, call: 'reissue' | 'close', at: string, what: string): Promise<void> {
  const got = await ownerCallOf(w, id);
  assert.deepEqual(got, { ownerId: OWNER_ID, call, at }, `${what}: billing.payment(id).refund.ownerCall is ${JSON.stringify(got)}, not the owner's id, the call and its time (05 AC2/AC3 "with the owner's id")`);
}

// ---- AC2: issue it again ----

test('p6-f09-05 AC2: {reissue} on a stopped or owner-fix row moves it to owed with the next attempt, and it is sent under that attempt\'s key', async () => {
  const w = await world.get();
  // Each row is made in its own iteration, after the one before has drained (m1-gathered round 1 Low 4): a row made up
  // front would be taken by the earlier iteration's sweep, its fault still in force, and its entry could still be past
  // its read when this iteration reads `before` and reissues it.
  const made: string[] = [];
  for (const make of [stoppedRow, ownerFixRow]) {
    const p = await make(w);
    made.push(p.paymentId);
    const before = await seen(w, p.paymentId);
    script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
    const at = iso(w.clock.now());
    expectResolved(await reissue(w, p.paymentId), 'owed', `{reissue} on ${before.rowState}`);
    await assertOwnerCall(w, p.paymentId, 'reissue', at, `{reissue} on ${before.rowState}`);
    await nextSweep(w);
    const s = await rowBecomes(w, p.paymentId, 'pending');
    await assertOwnerCall(w, p.paymentId, 'reissue', at, `{reissue} on ${before.rowState}, once the row is pending`);
    assert.equal(s.attempt, (before.attempt as number) + 1, `${before.rowState}: the reissued attempt is ${s.attempt}, not the next one after ${before.attempt}`);
    const last = refundCalls(w, p.paymentId).at(-1);
    assert.equal(last.receipt, keyOf(p.paymentId, s.attempt as number));
    await drainFor(w, made); // the sweep took every row made so far: none of its entries runs on into what follows
  }
});

test('p6-f09-05 AC2: the reissue is the failure bound\'s new floor: after it, two more failed refunds leave the row owed, the third stops it', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'failed' }]);
  for (let i = 0; i < 6 && (await seen(w, p.paymentId)).rowState !== 'stopped'; i++) {
    await drainFor(w, [p.paymentId]);
    w.clock.advance(10 * MIN);
    await sweep(w);
    await drainFor(w, [p.paymentId]);
  }
  assert.equal((await seen(w, p.paymentId)).rowState, 'stopped', 'fixture: 3 failures did not stop the row (p6-f09-04)');
  expectResolved(await reissue(w, p.paymentId), 'owed', '{reissue} at the failure bound');
  const states: string[] = [];
  for (let i = 0; i < 6 && (await seen(w, p.paymentId)).rowState !== 'stopped'; i++) {
    await drainFor(w, [p.paymentId]);
    states.push((await seen(w, p.paymentId)).rowState as string);
    w.clock.advance(10 * MIN);
    await sweep(w);
    await drainFor(w, [p.paymentId]);
  }
  assert.equal((await seen(w, p.paymentId)).rowState, 'stopped');
  assert.equal(refundCalls(w, p.paymentId).length, 6, `after the reissue the row stopped after ${refundCalls(w, p.paymentId).length - 3} more failures, not 3 (states ${states.join(', ')})`);
});

test('p6-f09-05 AC2: the reissued step reads first: a full refund the owner made at the provider meanwhile is recorded, and no second refund is sent', async () => {
  const w = await world.get();
  const p = await stoppedRow(w);
  const calls = refundCalls(w, p.paymentId).length;
  placeRefund(w, p.paymentId, { receipt: null, status: 'processed' }); // an Instant Refund from the dashboard, the whole amount
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  expectResolved(await reissue(w, p.paymentId), 'owed', '{reissue} after a dashboard refund');
  await nextSweep(w);
  const s = await rowBecomes(w, p.paymentId, 'processed');
  assert.equal(s.state, 'refunded');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'a second refund was sent over the owner\'s own');
});

test('p6-f09-05 AC2: the owner\'s call on any other row (owed, refused, pending, processed) resolves to {refused: \'state\'} and changes nothing; on a payment with no refund row or no payment, {refused: \'not-found\'}', async () => {
  const w = await world.get();
  const rows = [
    [await refunding(w, [err(TEXT.otherOperation)]), 'owed'],
    [await refunding(w, [err(TEXT.lowBalance)]), 'refused'],
    [await refunding(w, [{ status: 'pending' }]), 'pending'],
    [await refunding(w, [{ status: 'processed' }]), 'processed'],
  ] as const;
  for (const [p, state] of rows) await rowBecomes(w, p.paymentId, state);
  for (const [p, state] of rows) {
    const before = await seen(w, p.paymentId);
    await expectRefused(() => reissue(w, p.paymentId), ['state'], `{reissue} on ${state}`);
    await expectRefused(() => close(w, p.paymentId), ['state'], `{closedOutside} on ${state}`);
    await drainFor(w, [p.paymentId]);
    const s = await seen(w, p.paymentId);
    assert.deepEqual([s.rowState, s.state, s.attempt], [before.rowState, before.state, before.attempt], `${state}: a refused call changed the row`);
    assert.equal(closeKeyOf(w, p.paymentId).length, 0, `${state}: a close was enqueued`);
  }
  const noRow = await captured(w);
  for (const [what, id] of [['a payment with no refund row', noRow.paymentId], ['an id nobody issued', 'pay_nobody_issued'], ['an empty id', '']] as const) {
    await expectRefused(() => reissue(w, id), ['not-found'], `{reissue} on ${what}`);
    await expectRefused(() => close(w, id), ['not-found'], `{closedOutside} on ${what}`);
  }
  assert.equal((await seen(w, noRow.paymentId)).state, 'unclaimed', 'a refused call moved a payment with no refund');
});

// ---- AC3: close it as refunded outside Razorpay ----

test('p6-f09-05 AC3: {closedOutside} in one db.tx moves the row to closing and enqueues <provider key>:close:<time>; the step writes rf_closed_by_owner outside any db.tx, reads it back, then records closed-by-owner and refunded-by-owner', async () => {
  const w = await world.get();
  for (const p of [await ownerFixRow(w), await stoppedRow(w)]) {
    const calls = refundCalls(w, p.paymentId).length;
    script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // nothing may send it, even once a call would succeed
    const from = w.calls.length;
    const at = iso(w.clock.now());
    let inside: any;
    await db.tx(async () => {
      expectResolved(await close(w, p.paymentId), 'closing', '{closedOutside}');
      inside = await seen(w, p.paymentId);
    });
    await assertOwnerCall(w, p.paymentId, 'close', at, '{closedOutside}');
    assert.equal(inside.rowState, 'closing', `in the close's transaction the row is ${inside.rowState}`);
    assert.equal(inside.state, 'refund-owed');
    const keys = closeKeyOf(w, p.paymentId);
    assert.equal(keys.length, 1, `close keys ${JSON.stringify(keys)}`);
    assert.ok(w.enqueued.find((e) => e.key === keys[0])?.inTx, 'the close entry was not enqueued in the close\'s transaction');
    const m = /^rf-.+-\d+:close:(.+)$/.exec(keys[0]);
    assert.ok(m, `${keys[0]} is not <provider key>:close:<close time>`);
    const s = await rowBecomes(w, p.paymentId, 'closed-by-owner');
    assert.equal(s.state, 'refunded-by-owner');
    assert.equal(providerPayment(w, p.paymentId)?.notes?.rf_closed_by_owner, m[1], 'the note at the provider is not the close time the entry carries');
    assert.equal(refundCalls(w, p.paymentId).length, calls, 'a refund was sent after the close');
    assert.ok(w.calls.every((c) => !c.inTx), `a provider call ran inside a db.tx: ${JSON.stringify(w.calls.filter((c) => c.inTx))}`);
    // The inTx check sees only the calls the fake reports (VERIFY.md §Settled interfaces; round 1 Medium 8).
    assert.ok(onCallsSince(w, from, ON_CALL.notes) >= 1, `the note write reported no onCall('notes'): calls ${JSON.stringify(w.calls.slice(from).map((c) => c.what))} (the fake's notes op is p6-f09-03's)`);
    assert.ok(onCallsSince(w, from, ON_CALL.read) >= 2, `the close step's first read and read-back reported ${onCallsSince(w, from, ON_CALL.read)} onCall('read'), not 2 or more`);
    await assertOwnerCall(w, p.paymentId, 'close', at, '{closedOutside}, once the row is closed-by-owner');
    await expectRefused(() => reissue(w, p.paymentId), ['state'], '{reissue} on closed-by-owner');
    assert.equal((await seen(w, p.paymentId)).rowState, 'closed-by-owner', 'a closed-by-owner row was reissued');
  }
});

test('p6-f09-05 AC3: a failed first read, a refused note write, or a failed read-back leaves the row closing; the sweep takes the closing row and finishes the close once the provider answers', async () => {
  const w = await world.get();
  const cases: { name: string; read?: any[]; notes?: any[] }[] = [
    { name: 'the first read fails (revoked keys, known-issues-architecture §risk-001…f1-close-note-intent finding 1)', read: [err(TEXT.badKey, 401)] },
    { name: 'the note write is refused', notes: [err(TEXT.badKey, 401)] },
    { name: 'the note write times out, not written', notes: [{ timeout: true }] },
    { name: 'the read-back gets a 5xx', read: ['pass', err('Internal server error', 500)] },
  ];
  for (const c of cases) {
    const p = await ownerFixRow(w);
    const calls = refundCalls(w, p.paymentId).length;
    script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
    if (c.read) script(w, 'read', p.paymentId, c.read);
    if (c.notes) script(w, 'notes', p.paymentId, c.notes);
    expectResolved(await close(w, p.paymentId), 'closing', `${c.name}: {closedOutside}`);
    await drainFor(w, [p.paymentId]).catch(() => {}); // a failing step may retry
    const s = await seen(w, p.paymentId);
    assert.deepEqual([s.rowState, s.state], ['closing', 'refund-owed'], `${c.name}: the row is ${s.rowState}, not closing`);
    assert.equal(refundCalls(w, p.paymentId).length, calls, `${c.name}: a refund was sent from closing`);
    // `state` comes before `in-flight` (VERIFY.md §Settled interfaces; round 2 Low 3): a close step still retrying does
    // not change the answer on a closing row.
    await expectRefused(() => reissue(w, p.paymentId), ['state'], `${c.name}: {reissue} on a closing row`);
    assert.equal((await seen(w, p.paymentId)).rowState, 'closing', `${c.name}: "Issue it again" was taken on a closing row`);
    script(w, 'read', p.paymentId, ['pass']);
    script(w, 'notes', p.paymentId, ['pass']);
    w.clock.advance(10 * MIN);
    const slot = await sweep(w);
    assert.equal(enqueuedKeys(w, 'sweep', `:sweep:${slot}`).filter((k) => k.startsWith(`rf-${p.paymentId}-`)).length, 1, `${c.name}: the sweep did not take the closing row`);
    const done = await rowBecomes(w, p.paymentId, 'closed-by-owner');
    assert.equal(done.state, 'refunded-by-owner', c.name);
    assert.equal(refundCalls(w, p.paymentId).length, calls, `${c.name}: a refund was sent`);
  }
});

test('p6-f09-05 AC3: a row closing for 24 hours alerts the owner once: not at 24 hours less a minute, once at 24 hours and a minute, not again', async () => {
  const w = await world.get();
  const p = await ownerFixRow(w, err(TEXT.badKey, 401));
  script(w, 'read', p.paymentId, [err(TEXT.badKey, 401)]); // the keys stay revoked: the close cannot finish
  const t0 = w.clock.now();
  expectResolved(await close(w, p.paymentId), 'closing', '{closedOutside} with revoked keys');
  await drainFor(w, [p.paymentId]).catch(() => {});
  const closingAlerts = () => alertsFor(w, p.paymentId).filter((a) => a.rowState === 'closing');
  assert.equal(closingAlerts().length, 0, 'a closing row alerted before 24 hours');
  w.clock.set(t0 + 24 * HOUR - MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]).catch(() => {});
  assert.equal(closingAlerts().length, 0, 'alerted at 24 hours less a minute');
  w.clock.set(t0 + 24 * HOUR + MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]).catch(() => {});
  assert.equal(closingAlerts().length, 1, '24 hours and a minute closing: one alert');
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]).catch(() => {});
  assert.equal(closingAlerts().length, 1, 'the closing alert was sent again');
  assert.equal((await seen(w, p.paymentId)).rowState, 'closing');
  const listed = await api(w.billing, 'payments')({ refundRows: 'owner' });
  assert.equal(listed.filter((e: any) => JSON.stringify(e).includes(p.paymentId)).length, 1, 'a closing row is listed as the owner\'s call');
  script(w, 'read', p.paymentId, ['pass']);
});

// ---- AC4: never refunded twice ----

test('p6-f09-05 AC4: a pending row is never closed: {closedOutside} resolves to {refused: \'state\'} (known-issues-architecture §risk-001…m1 round 1, finding 3)', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  await expectRefused(() => close(w, p.paymentId), ['state'], '{closedOutside} on a pending row');
  const s = await seen(w, p.paymentId);
  assert.deepEqual([s.rowState, s.state], ['pending', 'refund-pending'], 'a pending row was closed');
  assert.equal(providerPayment(w, p.paymentId)?.notes?.rf_closed_by_owner, undefined, 'a close note was written on a pending refund');
});

// ---- AC5: regression step 8, step 7's not-erased variant, no reissue on closing or closed-by-owner ----

test('p6-f09-05 AC5: regression step 8: R owner-fix; the owner closes R; the PATCH lands, its answer times out, the read-back gets a 5xx → R stays closing, nothing sent, no "Issue it again"; the next sweep reads the note → closed-by-owner, refunded-by-owner', async () => {
  const w = await world.get();
  const p = await ownerFixRow(w);
  const calls = refundCalls(w, p.paymentId).length;
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  script(w, 'notes', p.paymentId, [{ timeout: true, applied: true }, 'pass']);
  script(w, 'read', p.paymentId, ['pass', err('Internal server error', 500), 'pass']);
  expectResolved(await close(w, p.paymentId), 'closing', '{closedOutside}');
  await drainFor(w, [p.paymentId]).catch(() => {});
  const mid = await seen(w, p.paymentId);
  assert.ok(['closing', 'closed-by-owner'].includes(mid.rowState as string), `after the lost PATCH answer the row is ${mid.rowState}`);
  if (mid.rowState === 'closing') {
    await expectRefused(() => reissue(w, p.paymentId), ['state'], '{reissue} on the closing row (state before in-flight)');
    assert.equal((await seen(w, p.paymentId)).rowState, 'closing', '"Issue it again" was taken on a closing row');
    w.clock.advance(10 * MIN);
    await sweep(w);
  }
  const s = await rowBecomes(w, p.paymentId, 'closed-by-owner');
  assert.equal(s.state, 'refunded-by-owner');
  assert.ok(providerPayment(w, p.paymentId)?.notes?.rf_closed_by_owner, 'the note is not at the provider');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'a refund was sent to a payment the owner paid outside');
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed').length, 0, 'the user was refunded through Razorpay as well');
});

test('p6-f09-05 AC5: regression step 7, not erased: P refund-owed, R owner-fix ("…for upi payments."), the owner\'s note at Razorpay from a close lost to a restore, UPI refunds since enabled → the next step closes R and P, nothing sent, the owner alerted once', async () => {
  const w = await world.get();
  const p = await ownerFixRow(w);
  const calls = refundCalls(w, p.paymentId).length;
  const closedAt = iso(w.clock.now() - 11 * HOUR); // 09:00 close, 20:00 restore
  setProviderPayment(w, p.paymentId, { notes: { rf_closed_by_owner: closedAt } });
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // 14:00: Razorpay enabled UPI refunds
  w.clock.advance(10 * MIN);
  await sweep(w);
  const s = await rowBecomes(w, p.paymentId, 'closed-by-owner');
  assert.equal(s.state, 'refunded-by-owner');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'refunded twice: a refund was sent after the owner paid by bank transfer');
  const noted = alertsFor(w, p.paymentId).filter((a) => a.reason === REASONS.closeNoteFound);
  assert.equal(noted.length, 1, `the owner is alerted once, reason ${REASONS.closeNoteFound}: ${JSON.stringify(alertsFor(w, p.paymentId).map((a) => a.key))}`);
  assert.equal(noted[0].params.closedAt, closedAt, 'the close-note-found alert carries the note\'s close time as closedAt (VERIFY.md §Output contract)');
});

test('p6-f09-05 AC5: a closing or closed-by-owner row offers no reissue: {reissue} and a second close resolve to {refused: \'state\'} and change nothing', async () => {
  const w = await world.get();
  const closing = await ownerFixRow(w, err(TEXT.badKey, 401));
  script(w, 'read', closing.paymentId, [err(TEXT.badKey, 401)]);
  expectResolved(await close(w, closing.paymentId), 'closing', '{closedOutside}');
  const closed = await ownerFixRow(w);
  expectResolved(await close(w, closed.paymentId), 'closing', '{closedOutside}');
  await rowBecomes(w, closed.paymentId, 'closed-by-owner');
  await drainFor(w, [closing.paymentId]).catch(() => {});
  for (const [p, state] of [[closing, 'closing'], [closed, 'closed-by-owner']] as const) {
    const before = await seen(w, p.paymentId);
    assert.equal(before.rowState, state, 'fixture');
    await expectRefused(() => reissue(w, p.paymentId), ['state'], `{reissue} on ${state}`);
    await expectRefused(() => close(w, p.paymentId), ['state'], `a second {closedOutside} on ${state}`);
    const s = await seen(w, p.paymentId);
    assert.deepEqual([s.rowState, s.attempt], [before.rowState, before.attempt], `${state}: a refused call changed the row`);
  }
  script(w, 'read', closing.paymentId, ['pass']);
});
