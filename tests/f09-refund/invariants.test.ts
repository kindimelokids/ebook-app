// p6-f09-01 AC2: the refund invariants, for every input, not only the examples. Seeded: a failure prints the seed.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/invariants.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN, ON_CALL, PAYMENT_FOR_ROW, REASONS, TEXT, alertsFor, api, captured, daily, db, decide, drainFor, dropFault, err, failWrites, faultName, keyOf, lazyWorld, needTable,
  onCallsSince, openProbe, ourRefund, prng, providerRefunds, refundCalls, refunding, rowBecomes, script, seen, settle, shutdown, sleep, sweep,
  type Answer, type World, eventId,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

const RF = /^rf-(.+)-([1-9]\d*)$/;
const REASON_IDS: readonly string[] = Object.values(REASONS);

/**
 * What the provider showed at one moment: per payment, how many refund calls had reached it and which receipts it held
 * as `failed`. A call made after the snapshot that carries one of those receipts resent a failed key (invariant 3),
 * whatever the fake answered it ("Duplicate receipt found" leaves no live refund to catch; round 1 Low 9).
 */
type Snapshot = Map<string, { calls: number; failed: Set<string> }>;
function snapshot(w: World, ids: string[]): Snapshot {
  return new Map(ids.map((id) => [id, {
    calls: refundCalls(w, id).length,
    failed: new Set(providerRefunds(w, id).filter((r: any) => r.status === 'failed').map((r: any) => r.receipt as string)),
  }]));
}

/** The invariants every payment with a refund keeps, whatever happened to it; no owner's call is made in this file. */
async function assertInvariants(w: World, ids: string[], where: string, snapshots: Snapshot[] = []): Promise<void> {
  const bad: string[] = [];
  for (const id of ids) {
    const s = await seen(w, id);
    const calls = refundCalls(w, id);
    const at = providerRefunds(w, id);
    // the provider key on header and receipt is rf-<paymentId>-<attempt>, the same on both, attempts never going back
    let lastN = 0;
    for (const c of calls) {
      const m = RF.exec(c.receipt ?? '');
      if (!m || m[1] !== id) bad.push(`${id}: receipt ${c.receipt} is not rf-${id}-<attempt>`);
      if (c.idempotencyKey !== c.receipt) bad.push(`${id}: header ${c.idempotencyKey} and receipt ${c.receipt} differ`);
      const n = Number(m?.[2] ?? 0);
      if (n < lastN) bad.push(`${id}: attempt ${n} sent after attempt ${lastN}`);
      lastN = Math.max(lastN, n);
    }
    // a failed receipt is never sent again: not as a live refund, and not as any call made once it had failed
    const failed = new Set(at.filter((r: any) => r.status === 'failed').map((r: any) => r.receipt));
    const live = at.filter((r: any) => r.status !== 'failed');
    for (const r of live) if (failed.has(r.receipt)) bad.push(`${id}: ${r.receipt} failed and was used again`);
    for (const [i, snap] of snapshots.entries()) {
      const then = snap.get(id);
      if (!then) continue;
      for (const c of calls.slice(then.calls)) if (then.failed.has(c.receipt)) bad.push(`${id}: ${c.receipt} had failed at snapshot ${i} and was sent again after it`);
    }
    // refunded at most once
    if (live.length > 1) bad.push(`${id}: ${live.length} live refunds at the provider: ${JSON.stringify(live)}`);
    // the payment follows its row; refunded only when the provider shows a refund processed
    if (s.rowState && PAYMENT_FOR_ROW[s.rowState] !== s.state) bad.push(`${id}: payment ${s.state} with row ${s.rowState}`);
    if (s.state === 'refunded' && !at.some((r: any) => r.status === 'processed')) bad.push(`${id}: refunded with no processed refund at the provider`);
    if (s.state === 'refunded-by-owner' && live.length) bad.push(`${id}: refunded by the owner and through Razorpay`);
    // one alert per situation: each reason at most once, counted by reason, so a key that changes with each attempt
    // does not hide a repeat (invariant 7; round 1 Medium 3)
    const reasons = new Map<string, number>();
    for (const a of alertsFor(w, id)) {
      if (!REASON_IDS.includes(a.reason)) bad.push(`${id}: alert reason ${JSON.stringify(a.reason)} is not one of ${REASON_IDS.join(', ')}`);
      reasons.set(a.reason, (reasons.get(a.reason) ?? 0) + 1);
    }
    for (const [r, n] of reasons) if (n > 1) bad.push(`${id}: ${n} alerts with reason ${r}, one per situation expected`);
  }
  const inTx = w.calls.filter((c) => c.inTx);
  if (inTx.length) bad.push(`${inTx.length} provider calls ran inside a db.tx: ${JSON.stringify(inTx.slice(0, 3))}`);
  assert.deepEqual(bad, [], where);
}

test('p6-f09-03 invariant (AC2): no provider call runs while a db.tx is open, by the caller\'s context and by a second connection', async () => {
  const w = await world.get();
  const probe = await openProbe(w.pgUrl);
  const open: string[] = [];
  try {
    const p = await captured(w);
    script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
    // Only this refund is in flight: an idle-in-transaction session at a provider call is the caller's own. Probed at
    // the entry's first call and at its refund call.
    const probeAt = (where: string) => async () => {
      const rows = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
      if (rows[0].n) open.push(`${rows[0].n} open transactions at ${where}`);
    };
    w.atNextCall(/./, probeAt('the first call'));
    w.atNextCall(/^refund$/, probeAt('the refund call'));
    const from = w.calls.length; // the capture's createOrder is before it
    assert.equal(await decide(w, p.paymentId), 'decided');
    await rowBecomes(w, p.paymentId, 'pending');
    await settle(w, ourRefund(w, p.paymentId, 'pending').refundId, 'processed');
    await rowBecomes(w, p.paymentId, 'processed');
    // The inTx check sees only the calls the fake reports: each refund-surface op must run onCall under its name
    // (VERIFY.md §Settled interfaces; round 1 Medium 8). The fake's own log counts the refund calls.
    const sent = refundCalls(w, p.paymentId).length;
    assert.ok(sent >= 1, 'the decided refund was never sent');
    assert.equal(onCallsSince(w, from, ON_CALL.refund), sent, `the fake reported ${onCallsSince(w, from, ON_CALL.refund)} onCall('refund') for ${sent} refund calls in its log: a refund call it does not report escapes the db.tx check (VERIFY.md §Settled interfaces; the fake's refunds are p6-f09-03's)`);
    assert.ok(onCallsSince(w, from, ON_CALL.read) >= 1, `the entry's payment read reported no onCall('read'): calls ${JSON.stringify(w.calls.slice(from).map((c) => c.what))} (VERIFY.md §Settled interfaces; p6-f09-03)`);
    assert.deepEqual(open, []);
    await assertInvariants(w, [p.paymentId], 'one refund, start to end');
  } finally {
    w.disarmAll();
    await probe.close();
  }
});

test('p6-f09-03 invariant (AC2): refund() in a transaction that rolls back leaves no row, no entry and no call, for any mix of commits and rollbacks (seeds 1, 7, 42)', async () => {
  const w = await world.get();
  await needTable('billing_refunds');
  const refund = api(w.billing, 'refund');
  for (const seed of [1, 7, 42]) {
    const rnd = prng(seed);
    const runs: { id: string; committed: boolean }[] = [];
    for (let i = 0; i < 6; i++) {
      const p = await captured(w, { currency: rnd() < 0.5 ? 'INR' : 'USD' });
      script(w, 'refund', p.paymentId, [{ status: 'processed' }]);
      const committed = rnd() < 0.5;
      const r = await db.tx(async () => {
        const a = await refund(p.paymentId);
        if (rnd() < 0.5) await refund(p.paymentId);
        if (!committed) throw new Error('rolled back');
        return a;
      }).catch((e: Error) => e.message);
      assert.equal(r, committed ? 'decided' : 'rolled back', `seed ${seed} run ${i}`);
      runs.push({ id: p.paymentId, committed });
    }
    await drainFor(w, runs.map((r) => r.id));
    await sleep(1000);
    for (const { id, committed } of runs) {
      const where = `seed ${seed}, ${committed ? 'committed' : 'rolled back'} ${id}`;
      const rows = (await db.query(`select count(*)::int as n from billing_refunds r where to_jsonb(r)::text like $1`, [`%${id}%`]))[0].n;
      assert.equal(rows, committed ? 1 : 0, `${where}: ${rows} refund rows`);
      assert.equal(refundCalls(w, id).length, committed ? 1 : 0, `${where}: refund calls`);
      assert.equal((await seen(w, id)).state, committed ? 'refunded' : 'unclaimed', where);
    }
    await assertInvariants(w, runs.map((r) => r.id), `seed ${seed}`);
  }
});

test('p6-f09-04 invariant (AC2, adr known-issues §ADR 0002 round 1, finding 3; the second entry is the sweep\'s): two entries for one row at once send one refund', async () => {
  const w = await world.get();
  const p = await captured(w);
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  // The decided entry's first call waits while the sweep's entry for the same row starts beside it (concurrency 2).
  let hookError: string | null = null;
  w.atNextCall(/./, async () => {
    try { await sweep(w); } catch (e: any) { hookError = e.message; }
    await sleep(1500);
  });
  assert.equal(await decide(w, p.paymentId), 'decided');
  await rowBecomes(w, p.paymentId, 'pending').catch((e) => { throw hookError ? new Error(hookError) : e; });
  assert.equal(hookError, null);
  await drainFor(w, [p.paymentId]);
  assert.ok(w.enqueued.filter((e) => e.key?.startsWith(`rf-${p.paymentId}-`)).length >= 2, 'fixture: the sweep did not enqueue a second entry for the row');
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed').length, 1, 'two entries for one row sent two refunds');
  await assertInvariants(w, [p.paymentId], 'two entries at once');
});

test('p6-f09-03 invariant (AC2): a redelivered refund.processed, under its own id or a new one, records the refund once', async () => {
  const w = await world.get();
  const p = await refunding(w, [{ status: 'pending' }]);
  await rowBecomes(w, p.paymentId, 'pending');
  const r = ourRefund(w, p.paymentId, 'pending').refundId;
  const id = eventId('dup');
  const answers = await Promise.all([settle(w, r, 'processed', id), settle(w, r, 'processed', id), settle(w, r, 'processed', eventId('dup2'))]);
  assert.ok(answers.every((a) => a.ok), `answers ${answers.map((a) => a.status)}`);
  const s = await rowBecomes(w, p.paymentId, 'processed');
  assert.equal(s.state, 'refunded');
  await assertInvariants(w, [p.paymentId], 'redelivered refund.processed');
});

test('p6-f09-03 invariant (AC2): a crash after the provider call, before its record, is found by the next read: one refund, recorded', async () => {
  const w = await world.get();
  await needTable('billing_refunds');
  const p = await captured(w);
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]);
  const fault = faultName();
  // Set at the hook's start, resolved once the trigger is in place: the test waits for the arming to finish, not only
  // for the call to be logged (the fake logs the call before it runs onCall; round 1 of m1-gathered, High 1).
  let armed: Promise<void> | null = null;
  // Inside the entry's refund call, every write to billing_refunds starts failing: the refund is made, its record is
  // not. Armed at the refund call, not the read, so a write between the read and the call (a claim, a raised attempt)
  // is free to land (round 1 Medium 7; VERIFY.md §Fixtures).
  w.atNextCall(new RegExp(`^${ON_CALL.refund}$`), async () => {
    armed = failWrites('billing_refunds', 'true', 'update', fault).then(() => {});
    await armed;
  });
  assert.equal(await decide(w, p.paymentId), 'decided');
  try {
    for (let i = 0; i < 100 && (refundCalls(w, p.paymentId).length === 0 || !armed); i++) await sleep(100);
    assert.equal(refundCalls(w, p.paymentId).length >= 1, true, 'the entry made no refund call');
    assert.ok(armed, 'the fake\'s refund call reported no onCall(\'refund\'), so the fault was never armed (VERIFY.md §Settled interfaces; p6-f09-03)');
    await armed; // the trigger is in place
    await sleep(1500); // the record fails at least once
  } finally {
    w.disarmAll();
    await (armed as Promise<void> | null)?.catch(() => {}); // an arming still under way finishes before the drop
    await dropFault('billing_refunds', fault); // by name: dropped even if the hook never ran or never finished
  }
  w.clock.advance(10 * MIN);
  await sweep(w).catch(() => {}); // the row is still owed: the sweep (or the runner's retry) runs the step again
  const s = await rowBecomes(w, p.paymentId, 'pending', 30_000);
  assert.equal(s.state, 'refund-pending');
  assert.equal(new Set(refundCalls(w, p.paymentId).map((c: any) => c.receipt)).size, 1, 'a second attempt key was sent after the crash');
  await assertInvariants(w, [p.paymentId], 'crash after the call');
});

test('p6-f09-04 invariant (AC2; sweeps, daily jobs, nudges and stop answers): for any seeded sequence of provider answers, events, sweeps and daily jobs, every payment keeps the invariants (seeds 1, 7, 42, 2026)', async () => {
  const w = await world.get();
  const POOL: Answer[] = [
    { status: 'pending' }, { status: 'processed' }, { status: 'failed' }, { timeout: true }, { timeout: true, applied: { status: 'pending' } },
    err('Internal server error', 500), err(TEXT.sameKeyInProgress, 409), err(TEXT.otherOperation), err(TEXT.lowBalance),
    { error: { status: 400, description: TEXT.dupReceipt }, applied: { status: 'pending' } }, err(TEXT.refundsOff), err(TEXT.dispute),
    err('An answer nobody named.'),
  ];
  for (const seed of [1, 7, 42, 2026]) {
    const rnd = prng(seed);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await captured(w, { currency: rnd() < 0.3 ? 'USD' : 'INR' });
      const seq = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => POOL[Math.floor(rnd() * POOL.length)]);
      script(w, 'refund', p.paymentId, [...seq, { status: 'pending' }]);
      assert.equal(await decide(w, p.paymentId), 'decided', `seed ${seed}`);
      ids.push(p.paymentId);
    }
    const snaps: Snapshot[] = [];
    for (let step = 0; step < 6; step++) {
      snaps.push(snapshot(w, ids));
      const r = rnd();
      w.clock.advance(10 * MIN);
      if (r < 0.4) await sweep(w);
      else if (r < 0.55) await daily(w);
      else if (r < 0.7) await captured(w);
      else {
        const id = ids[Math.floor(rnd() * ids.length)];
        const pend = providerRefunds(w, id).filter((x: any) => x.status === 'pending');
        if (pend.length) await settle(w, pend[0].refundId, rnd() < 0.7 ? 'processed' : 'failed');
      }
      await sleep(300);
    }
    await drainFor(w, ids, 1500, 60_000).catch(() => {});
    await assertInvariants(w, ids, `seed ${seed} (replay with this seed)`, snaps);
  }
});
