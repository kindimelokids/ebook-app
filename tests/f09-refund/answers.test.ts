// p6-f09-01 AC3: every row of provider-calls.md §What each provider answer does, scripted on the fake provider, and
// what the row, the payment, the next attempt and the owner alert must be after it. Built by p6-f09-03 (non-stop
// rows) and p6-f09-04 (the stop rows).
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/answers.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  OWNER_FAULTS, OWN_FAULTS, PAYMENT_FOR_ROW, TEXT, alertsFor, captured, decide, drainFor, err, keyOf, lazyWorld, needTable,
  providerRefunds, refundCalls, script, seen, shutdown, sweep, daily, type Answer, eventually,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

type Row = {
  name: string;
  answers: Answer[];
  read?: Answer[];
  currency?: 'INR' | 'USD';
  /** The row state it must reach; the first is the table's, the others what an immediate resend may leave. */
  rows: string[];
  attempt: number;
  alerts: number;
  alertRow?: string;
  /** Refund calls made, at most. */
  calls: number;
  /** Every call carries attempt 1's key. */
  sameKey?: boolean;
  card: string;
};

const stop = (name: string, a: Answer, card = 'p6-f09-04'): Row => ({ name, answers: [a], rows: ['stopped'], attempt: 1, alerts: 1, alertRow: 'stopped', calls: 1, card });
const ownerFix = (name: string, a: Answer, currency: 'INR' | 'USD' = 'INR'): Row => ({ name, answers: [a], currency, rows: ['owner-fix'], attempt: 2, alerts: 1, alertRow: 'owner-fix', calls: 1, card: 'p6-f09-03' });
const desc = (a: Answer) => (typeof a === 'object' && 'error' in a ? `${a.error.status} "${a.error.description.slice(0, 60)}"` : JSON.stringify(a));

const ROWS: Row[] = [
  { name: 'a refund, pending', answers: [{ status: 'pending' }], rows: ['pending'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: 'a refund, processed', answers: [{ status: 'processed' }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: 'a refund, failed (young, below the bound)', answers: [{ status: 'failed' }, { status: 'pending' }], rows: ['owed', 'pending'], attempt: 2, alerts: 1, alertRow: 'owed', calls: 2, card: 'p6-f09-03' },
  ...[{ timeout: true } as Answer, err('Internal server error', 500), err('Service unavailable', 503), err(TEXT.sameKeyInProgress, 409)].map((a): Row => ({
    name: `no answer or transient: ${desc(a)}`, answers: [a, { status: 'pending' }], rows: ['pending'], attempt: 1, alerts: 0, calls: 30, sameKey: true, card: 'p6-f09-03',
  })),
  { name: TEXT.otherOperation, answers: [err(TEXT.otherOperation), { status: 'pending' }], rows: ['owed', 'pending'], attempt: 2, alerts: 0, calls: 2, card: 'p6-f09-03' },
  { name: `${TEXT.dupReceipt} (ours pending)`, answers: [{ error: { status: 400, description: TEXT.dupReceipt }, applied: { status: 'pending' } }], rows: ['pending'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: `${TEXT.dupReceipt} (ours processed)`, answers: [{ error: { status: 400, description: TEXT.dupReceipt }, applied: { status: 'processed' } }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: `${TEXT.dupReceipt} (ours failed)`, answers: [{ error: { status: 400, description: TEXT.dupReceipt }, applied: { status: 'failed' } }, { status: 'pending' }], rows: ['owed', 'pending'], attempt: 2, alerts: 1, alertRow: 'owed', calls: 2, card: 'p6-f09-03' },
  { name: `${TEXT.fullyRefunded} (ours)`, answers: [{ error: { status: 400, description: TEXT.fullyRefunded }, applied: { status: 'processed' } }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: `${TEXT.fullyRefunded} (a full dashboard refund)`, answers: [{ error: { status: 400, description: TEXT.fullyRefunded }, applied: { status: 'processed', by: 'dashboard' } }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: TEXT.alreadyProcessed, answers: [{ error: { status: 400, description: TEXT.alreadyProcessed }, applied: { status: 'processed' } }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: `${TEXT.notCaptured} (the read finds it refunded in full)`, answers: [{ error: { status: 400, description: TEXT.notCaptured }, applied: { status: 'processed', by: 'dashboard' } }], rows: ['processed'], attempt: 1, alerts: 0, calls: 1, card: 'p6-f09-03' },
  { name: TEXT.lowBalance, answers: [err(TEXT.lowBalance)], rows: ['refused'], attempt: 2, alerts: 1, alertRow: 'refused', calls: 1, card: 'p6-f09-03' },
  { name: `USD: ${TEXT.lowBalance}`, currency: 'USD', answers: [err(TEXT.lowBalance)], rows: ['refused'], attempt: 2, alerts: 1, alertRow: 'refused', calls: 1, card: 'p6-f09-03' },
  { name: 'USD: a 400 naming the PayPal balance', currency: 'USD', answers: [err('Insufficient balance in your PayPal account to process this refund.')], rows: ['refused'], attempt: 2, alerts: 1, alertRow: 'refused', calls: 1, card: 'p6-f09-03' },
  ownerFix('USD: any other text is owner-fix', err('PayPal could not process this request.'), 'USD'),
  stop(TEXT.dispute, err(TEXT.dispute)),
  stop(TEXT.overCaptured, err(TEXT.overCaptured)),
  stop(TEXT.methodUnsupported, err(TEXT.methodUnsupported)),
  stop(`${TEXT.sixMonths} (known-issues-architecture §risk-001…m1 round 1, finding 2)`, err(TEXT.sixMonths)),
  ...OWN_FAULTS.map((a) => stop(`our own request's fault: ${desc(a)}`, a)),
  ...OWNER_FAULTS.map((a) => ownerFix(`the owner's account or keys: ${desc(a)}`, a)),
  ownerFix('any answer not named: a new 400 text', err('A refund could not be created for an unknown reason.')),
  ownerFix('any answer not named: 422', err('Unprocessable entity', 422)),
  ownerFix('any answer not named: an empty description', err('')),
  ownerFix('any answer not named: Devanagari', err('रिफ़ंड अस्वीकार कर दिया गया।')),
  ownerFix('any answer not named: 5,000 characters', err('x'.repeat(5000))),
  { name: 'the owner\'s account fault on step 1\'s read (invalid key)', answers: [{ status: 'pending' }], read: [err(TEXT.badKey, 401)], rows: ['owner-fix'], attempt: 2, alerts: 1, alertRow: 'owner-fix', calls: 0, card: 'p6-f09-03' },
];

test('p6-f09-04 (p6-f09-01 AC3; 03 builds the rows that do not stop, 04 the stop rows): every row of §What each provider answer does, scripted on the fake, ends in that row\'s refund-row state, payment state, next attempt and alert; the stop rows end stopped', async () => {
  const w = await world.get();
  await needTable('billing_refunds');
  const made: { row: Row; paymentId: string }[] = [];
  // Every capture first: a capture nudges refused rows (p6-f09-04), which would move a refused row's attempt mid-table.
  const paid: Awaited<ReturnType<typeof captured>>[] = [];
  for (const row of ROWS) paid.push(await captured(w, { currency: row.currency }));
  for (const [i, row] of ROWS.entries()) {
    const p = paid[i];
    script(w, 'refund', p.paymentId, row.answers);
    if (row.read) script(w, 'read', p.paymentId, row.read);
    assert.equal(await decide(w, p.paymentId), 'decided', `${row.name}: not decided`);
    made.push({ row, paymentId: p.paymentId });
  }
  const failures: string[] = [];
  for (const { row, paymentId } of made) {
    try {
      await eventually(`${row.name}: the row to reach ${row.rows.join(' or ')}`, async () => row.rows.includes((await seen(w, paymentId)).rowState ?? ''), 30_000).catch(() => {});
      await drainFor(w, [paymentId]);
      const s = await seen(w, paymentId);
      const bad: string[] = [];
      if (!row.rows.includes(s.rowState ?? '')) bad.push(`row ${s.rowState}, expected ${row.rows.join(' or ')}`);
      else if (s.state !== PAYMENT_FOR_ROW[s.rowState as string]) bad.push(`payment ${s.state} for row ${s.rowState}, expected ${PAYMENT_FOR_ROW[s.rowState as string]}`);
      if (s.attempt !== row.attempt) bad.push(`attempt ${s.attempt}, expected ${row.attempt}`);
      const a = alertsFor(w, paymentId);
      if (a.length !== row.alerts) bad.push(`${a.length} alerts, expected ${row.alerts}: ${JSON.stringify(a.map((x) => x.key))}`);
      if (row.alertRow && a[0] && a[0].rowState !== row.alertRow) bad.push(`alert rowState ${a[0].rowState}, expected ${row.alertRow}`);
      const calls = refundCalls(w, paymentId);
      if (calls.length > row.calls) bad.push(`${calls.length} refund calls, at most ${row.calls} expected`);
      if (row.calls === 0 && calls.length) bad.push('a refund was sent after the read failed');
      if (row.sameKey && !calls.every((c: any) => c.idempotencyKey === keyOf(paymentId, 1))) bad.push(`keys ${JSON.stringify(calls.map((c: any) => c.idempotencyKey))}, expected attempt 1's only`);
      const live = providerRefunds(w, paymentId).filter((r: any) => r.status !== 'failed');
      if (live.length > 1) bad.push(`${live.length} live refunds at the provider`);
      if (bad.length) failures.push(`${row.name} [${row.card}]: ${bad.join('; ')}`);
    } catch (e: any) {
      failures.push(`${row.name} [${row.card}]: ${e.message}`);
    }
  }
  assert.deepEqual(failures, [], `${failures.length} of ${ROWS.length} answer rows wrong`);
});

test('p6-f09-04 (p6-f09-01 AC3): a stopped row is never sent again: not by the sweep, the daily job or a capture', async () => {
  const w = await world.get();
  const p = await captured(w);
  script(w, 'refund', p.paymentId, [err(TEXT.dispute), { status: 'pending' }]);
  assert.equal(await decide(w, p.paymentId), 'decided');
  await eventually('the dispute to stop the row', async () => (await seen(w, p.paymentId)).rowState === 'stopped', 20_000);
  await sweep(w);
  await daily(w);
  await captured(w); // any capture nudges refused rows; never a stopped one
  await drainFor(w, [p.paymentId]);
  assert.equal(refundCalls(w, p.paymentId).length, 1, 'a stopped row was sent again');
  assert.equal((await seen(w, p.paymentId)).rowState, 'stopped');
  assert.equal(alertsFor(w, p.paymentId).length, 1, 'a stopped row alerted more than once');
});
