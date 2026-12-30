// p6-f09-01 AC2: the refund invariants, for every input, not only the examples. Seeded: a failure prints the seed.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/invariants.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN, PAYMENT_FOR_ROW, TEXT, api, captured, daily, db, decide, drainFor, err, failWrites, keyOf, lazyWorld, needTable, openProbe, ourRefund,
  prng, providerRefunds, refundCalls, refunding, rowBecomes, script, seen, settle, shutdown, sleep, sweep, type Answer, type World, eventId,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

const RF = /^rf-(.+)-([1-9]\d*)$/;

/** The invariants every payment with a refund keeps, whatever happened to it. */
async function assertInvariants(w: World, ids: string[], where: string): Promise<void> {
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
    // a failed receipt is never sent again
    const failed = new Set(at.filter((r: any) => r.status === 'failed').map((r: any) => r.receipt));
    const live = at.filter((r: any) => r.status !== 'failed');
    for (const r of live) if (failed.has(r.receipt)) bad.push(`${id}: ${r.receipt} failed and was used again`);
    // refunded at most once
    if (live.length > 1) bad.push(`${id}: ${live.length} live refunds at the provider: ${JSON.stringify(live)}`);
    // the payment follows its row; refunded only when the provider shows a refund processed
    if (s.rowState && PAYMENT_FOR_ROW[s.rowState] !== s.state) bad.push(`${id}: payment ${s.state} with row ${s.rowState}`);
    if (s.state === 'refunded' && !at.some((r: any) => r.status === 'processed')) bad.push(`${id}: refunded with no processed refund at the provider`);
    if (s.state === 'refunded-by-owner' && live.length) bad.push(`${id}: refunded by the owner and through Razorpay`);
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
    // Only this refund is in flight: an idle-in-transaction session at a provider call is the caller's own.
    w.atNextCall(/./, async () => {
      const rows = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
      if (rows[0].n) open.push(`${rows[0].n} open transactions at the first call`);
    });
    assert.equal(await decide(w, p.paymentId), 'decided');
    await rowBecomes(w, p.paymentId, 'pending');
    await settle(w, ourRefund(w, p.paymentId, 'pending').refundId, 'processed');
    await rowBecomes(w, p.paymentId, 'processed');
    assert.ok(w.calls.length > 0, 'no provider call was made at all');
    assert.deepEqual(open, []);
    await assertInvariants(w, [p.paymentId], 'one refund, start to end');
  } finally {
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
  let unfault: (() => Promise<void>) | null = null;
  // At the entry's first call, every write to billing_refunds starts failing: the refund is made, its record is not.
  w.atNextCall(/./, async () => { unfault = await failWrites('billing_refunds', 'true', 'update'); });
  assert.equal(await decide(w, p.paymentId), 'decided');
  try {
    await (async () => {
      for (let i = 0; i < 100 && refundCalls(w, p.paymentId).length === 0; i++) await sleep(100);
    })();
    assert.equal(refundCalls(w, p.paymentId).length >= 1, true, 'the entry made no refund call');
    await sleep(1500); // the record fails at least once
  } finally {
    await (unfault as null | (() => Promise<void>))?.();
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
    for (let step = 0; step < 6; step++) {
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
    await assertInvariants(w, ids, `seed ${seed} (replay with this seed)`);
  }
});
