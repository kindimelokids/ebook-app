// p6-f09-03 AC2: a refund is decided inside the caller's db.tx, and only decided there.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/decide.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { api, captured, db, decide, drainFor, enqueuedKeys, iso, keyOf, lazyWorld, needTable, refundCalls, seen, shutdown, sleep, uid } from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

/** Nothing of a refund for this payment anywhere: no row, no entry, no key, no provider call. */
async function assertNothingFor(w: any, paymentId: string, what: string): Promise<void> {
  await needTable('billing_refunds');
  if (paymentId === '') return assertNothingForEmpty(w, what);
  assert.equal((await db.query(`select count(*)::int as n from billing_refunds r where to_jsonb(r)::text like $1`, [`%${paymentId}%`]))[0].n, 0, `${what}: a billing_refunds row exists`);
  assert.equal((await db.query(`select count(*)::int as n from pgboss.job where name = 'billing.refunds' and data::text like $1`, [`%${paymentId}%`]))[0].n, 0, `${what}: an entry on billing.refunds names the payment`);
  assert.equal((await db.query(`select count(*)::int as n from jobs_keys where key like $1`, [`rf-${paymentId}-%`]))[0].n, 0, `${what}: a key rf-${paymentId}-… was taken`);
  assert.equal(refundCalls(w, paymentId).length, 0, `${what}: a refund was sent to the provider`);
}

const countRows = async () => (await db.query(`select count(*)::int as n from billing_refunds`))[0].n as number;
let rowsBeforeEmpty = -1;

/** The empty id matches every row by `like`, so it is checked by what it would add: a row, an `rf--…` key, a call. */
async function assertNothingForEmpty(w: any, what: string): Promise<void> {
  assert.equal(await countRows(), rowsBeforeEmpty, `${what}: refund('') added a billing_refunds row`);
  assert.equal((await db.query(`select count(*)::int as n from jobs_keys where key like 'rf--%'`))[0].n, 0, `${what}: a key rf--… was taken for the empty id`);
  assert.equal(w.enqueued.filter((e: any) => e.key?.startsWith('rf--')).length, 0, `${what}: an entry was enqueued for the empty id`);
  // `refundCalls('')` may read as "every payment's", so the calls are filtered by their own paymentId
  assert.equal(refundCalls(w, '').filter((c: any) => c.paymentId === '').length, 0, `${what}: a refund was sent for the empty id`);
}

test('p6-f09-03 AC2: from captured, unclaimed or delivered, refund() in the caller\'s db.tx answers decided: refund-owed, a row owed at attempt 1 of the whole amount, an entry rf-<id>-1:decided', async () => {
  const w = await world.get();
  for (const from of ['unclaimed', 'delivered', 'captured'] as const) {
    const p = await captured(w, { then: from === 'delivered' ? 'claim' : from === 'captured' ? 'mismatch' : undefined, currency: from === 'delivered' ? 'USD' : 'INR' });
    const callsBefore = w.calls.length;
    let inside = -1;
    const answer = await decide(w, p.paymentId, async () => { inside = w.calls.length; });
    assert.equal(answer, 'decided', `from ${from}: refund() answers ${JSON.stringify(answer)}`);
    assert.equal(inside, callsBefore, `from ${from}: refund() called the provider inside the caller's transaction (map rule 9)`);
    const s = await seen(w, p.paymentId);
    // The entry may already have run once the commit landed; the decision is read from what cannot change: the key and the amount.
    const key = `${keyOf(p.paymentId, 1)}:decided`;
    const e = w.enqueued.filter((x) => x.key === key);
    assert.equal(e.length, 1, `from ${from}: one entry on billing.refunds keyed ${key}, got ${JSON.stringify(w.enqueued.filter((x) => x.key?.includes(p.paymentId)))}`);
    assert.equal(e[0].name, 'billing.refunds');
    assert.equal(e[0].inTx, true, `from ${from}: the entry was enqueued outside the deciding transaction`);
    assert.ok(['refund-owed', 'refund-pending', 'refunded'].includes(s.state), `from ${from}: the payment is ${s.state} after the decision`);
    assert.equal(s.attempt, 1, `from ${from}: the row's attempt is ${s.attempt}`);
    await drainFor(w, [p.paymentId]);
    const sent = refundCalls(w, p.paymentId);
    assert.ok(sent.length >= 1, `from ${from}: the decided refund was never sent`);
    for (const c of sent) assert.deepEqual(c.amount, p.amount, `from ${from}: the refund is of ${JSON.stringify(c.amount)}, not the whole payment ${JSON.stringify(p.amount)}`);
  }
});

test('p6-f09-03 AC2: in the deciding transaction, billing.payment(id) reads refund-owed with its row owed, attempt 1, updated at the decision (the §Billing interface shape)', async () => {
  const w = await world.get();
  const p = await captured(w);
  // Read inside the caller's transaction, which `billing.payment` joins: no entry can have run before the commit.
  let rec: any;
  assert.equal(await decide(w, p.paymentId, async () => { rec = await w.billing.payment(p.paymentId); }), 'decided');
  {
    assert.equal(rec.state, 'refund-owed', `the payment is ${rec.state}, not refund-owed`);
    assert.ok(rec.refund, 'billing.payment(id) carries no refund: {state, attempt, updatedAt} (§Billing interface)');
    assert.equal(rec.refund.state, 'owed');
    assert.equal(rec.refund.attempt, 1);
    assert.equal(rec.refund.updatedAt, iso(w.clock.now()), 'refund.updatedAt is the decision time, an ISO 8601 UTC string (plan §Billing interface: every time)');
    assert.deepEqual(Object.keys(rec.refund).sort(), ['attempt', 'state', 'updatedAt']);
    for (const k of ['paymentId', 'userId', 'purpose', 'ref', 'amount', 'state']) assert.ok(k in rec, `billing.payment(id) lacks ${k}`);
    assert.deepEqual(rec.amount, p.amount);
  }
  await drainFor(w, [p.paymentId]);
});

test('p6-f09-03 AC2: a second refund() of one payment answers already, in the same transaction or a later one, and adds nothing', async () => {
  const w = await world.get();
  const p = await captured(w);
  const answers = await db.tx(async () => {
    const r = api(w.billing, 'refund');
    return [await r(p.paymentId), await r(p.paymentId)];
  });
  assert.deepEqual(answers, ['decided', 'already']);
  assert.equal(await decide(w, p.paymentId), 'already');
  await drainFor(w, [p.paymentId]);
  assert.equal(await decide(w, p.paymentId), 'already', 'a payment past refund-owed (pending or refunded) still answers already');
  assert.equal(w.enqueued.filter((e) => e.key?.startsWith(`rf-${p.paymentId}-`) && e.key.endsWith(':decided')).length, 1, 'already enqueued a second decision');
  assert.equal(new Set(refundCalls(w, p.paymentId).map((c: any) => c.receipt)).size, 1, 'a second decision sent a second refund');
});

test('p6-f09-03 AC2: refund() of a payment never captured answers not-captured and changes nothing (created, failed, an id nobody issued, empty, unicode)', async () => {
  const w = await world.get();
  const refund = api(w.billing, 'refund');
  const q = await w.catalog.quote(uid(), { tier: 'basic', pages: 30 }, 'INR');
  const created = await w.billing.pay('book', uid('order'), q, { item: { topic: 'x', tierId: 'basic' } });
  const q2 = await w.catalog.quote(uid(), { tier: 'basic', pages: 30 }, 'INR');
  const failed = await w.billing.pay('book', uid('order'), q2, { item: { topic: 'x', tierId: 'basic' } });
  const po = w.fake.orders().find((o: any) => o.paymentId === failed.paymentId);
  await w.billing.handleProviderEvent(w.fake.webhook(po.providerOrderId, 'failed', { eventId: uid('evt') }));
  for (const [what, id] of [['created', created.paymentId], ['failed', failed.paymentId]] as const) {
    const before = (await w.billing.payment(id)).state;
    assert.equal(await db.tx(() => refund(id)), 'not-captured', `${what}: refund() of a payment never captured`);
    assert.equal((await w.billing.payment(id)).state, before, `${what}: the payment moved`);
    await assertNothingFor(w, id, what);
  }
  await needTable('billing_refunds');
  for (const id of ['pay_nobody_issued', '', 'पे_१२३', 'x'.repeat(10_000)]) {
    if (id === '') rowsBeforeEmpty = await countRows();
    const r = await db.tx(() => refund(id)).catch((e: Error) => `threw: ${e.message}`);
    assert.notEqual(r, 'decided', `refund(${JSON.stringify(id.slice(0, 20))}) decided a refund of a payment that does not exist`);
    await assertNothingFor(w, id, `unknown id ${JSON.stringify(id.slice(0, 20))}`);
  }
});

test('p6-f09-03 AC2: refund() in a transaction that rolls back leaves no row, no entry, no key and no provider call', async () => {
  const w = await world.get();
  const p = await captured(w);
  const refund = api(w.billing, 'refund');
  await assert.rejects(db.tx(async () => {
    assert.equal(await refund(p.paymentId), 'decided');
    throw new Error('the caller rolls back');
  }), /the caller rolls back/);
  await sleep(2000); // two polls of the worker: an entry that escaped the rollback would have run by now
  assert.equal((await w.billing.payment(p.paymentId)).state, 'unclaimed', 'the rollback left the payment moved');
  assert.equal((await w.billing.payment(p.paymentId)).refund, undefined, 'the rollback left a refund on the payment');
  await assertNothingFor(w, p.paymentId, 'after the rollback');
  assert.equal(await decide(w, p.paymentId), 'decided', 'a decision after a rollback is decided afresh');
  await drainFor(w, [p.paymentId]);
  assert.ok(refundCalls(w, p.paymentId).every((c: any) => c.receipt === keyOf(p.paymentId, 1)), 'the fresh decision is attempt 1');
});

test('p6-f09-03 AC2: ten callers deciding one payment at once: exactly one decided, nine already, one row, one entry', async () => {
  const w = await world.get();
  const p = await captured(w);
  const answers = await Promise.all(Array.from({ length: 10 }, () => decide(w, p.paymentId).catch((e: Error) => `threw: ${e.message.split("\n")[0]}`)));
  assert.equal(answers.filter((a) => a === 'decided').length, 1, `answers ${JSON.stringify(answers)}`);
  assert.equal(answers.filter((a) => a === 'already').length, 9, `answers ${JSON.stringify(answers)}`);
  await needTable('billing_refunds');
  assert.equal((await db.query(`select count(*)::int as n from billing_refunds r where to_jsonb(r)::text like $1`, [`%${p.paymentId}%`]))[0].n, 1, 'one payment, one refund row');
  assert.equal(enqueuedKeys(w, 'decided').filter((k) => k.includes(p.paymentId)).length, 1);
  await drainFor(w, [p.paymentId]);
});
