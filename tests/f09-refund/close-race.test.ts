// p6-f09-05 AC4: the owner closes an owner-fix row while a sweep entry is past its read and its answer not yet recorded
// (known-issues-architecture §risk-001…m1 round 2, finding 2). Two places in that window: inside the entry's read, and
// inside its refund call, after any re-check the entry makes (round 1 Medium 6): a close that commits there is
// followed by the refund. Its own file, so its own database: each test's row is the only owner-fix row the sweep takes.
// The fake names its calls (VERIFY.md §Settled interfaces: `read`, `refund`, `notes`), so each hook lands where it says.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/close-race.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN, ON_CALL, TEXT, api, drainFor, enqueuedKeys, err, lazyWorld, providerPayment, providerRefunds, refundCalls, refunding, rowBecomes, script, seen,
  shutdown, sweep, type World,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

const closeKeys = (w: World, id: string) => enqueuedKeys(w, 'close').filter((k) => k.startsWith(`rf-${id}-`));

/**
 * How long the entry's call is held open for the close's answer. A close that answers at once does so inside the call:
 * the race this file is about. A close may also wait for the entry instead (a lock the entry holds around its provider
 * call, then the row's new state): holding the call until that close answers would deadlock the test, not 05, so the
 * call is let go after this long and the close's answer is awaited after it (m1-gathered round 1 Low 3).
 */
const HOLD_MS = 5_000;
/** How long the close has to answer once the entry's call was let go and the entry has drained. */
const ANSWER_MS = 15_000;

/** An owner-fix row whose fault has just cleared, the owner's close run inside the sweep entry's next `op` call. */
async function raceAt(w: World, op: string) {
  const p = await refunding(w, [err(TEXT.refundsOffUpi)]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // the fault clears seconds before the owner's close
  const r = { p, answer: 'not run' as any, threw: null as string | null, callsAtClose: -1, reached: false };
  let closed: Promise<void> | undefined;
  w.atNextCall(new RegExp(`^${op}$`), async () => {
    r.reached = true;
    closed = Promise.resolve()
      .then(() => api(w.billing, 'resolveRefund')(p.paymentId, { closedOutside: 'Paid by bank transfer' }, 'owner-1'))
      .then((a) => { r.answer = a; }, (e: any) => { r.threw = e?.message ?? String(e); })
      .then(() => { r.callsAtClose = refundCalls(w, p.paymentId).length; }); // at the answer: no refund may follow a committed close
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([closed, new Promise<void>((done) => { timer = setTimeout(done, HOLD_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  });
  let drained = false; // whether the entry's queue was quiet before the answer window began (m2-gathered round 1 Low 1)
  try {
    w.clock.advance(10 * MIN);
    await sweep(w);
    await drainFor(w, [p.paymentId]).catch(() => {});
    await drainFor(w, [p.paymentId]).then(() => { drained = true; }, () => { drained = false; });
  } finally {
    w.disarmAll();
  }
  assert.ok(r.reached, `the sweep entry made no call that reported onCall('${op}'): the race was not reached (p6-f09-04's sweep; the fake's onCall names are p6-f09-03's, VERIFY.md §Settled interfaces)`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = await Promise.race([
    closed!.then(() => false),
    new Promise<boolean>((done) => { timer = setTimeout(() => done(true), ANSWER_MS); }),
  ]).finally(() => clearTimeout(timer));
  assert.ok(!hung, `resolveRefund gave no answer: the entry's ${op} call was held ${HOLD_MS / 1000} s for it, then let go; ${drained ? 'the entry drained, and' : 'the entry had not drained within the drain\'s 30 s (it may still be running), and'} ${ANSWER_MS / 1000} s later the close still hangs (a close may wait for an entry in flight, but must answer once it ends)`);
  assert.equal(r.threw, null, `resolveRefund threw (${r.threw}); a refusal resolves to {refused: <reason>} and never throws`);
  assert.ok(r.answer && typeof r.answer === 'object', `resolveRefund answered ${JSON.stringify(r.answer)}`);
  return r;
}

test('p6-f09-05 AC4: an owner-fix row closed inside its sweep entry\'s read: no refund is sent after the close commits (answer {state: \'closing\'}), or the close resolves to {refused: \'in-flight\' | \'state\'}; the user is never refunded twice', async () => {
  const w = await world.get();
  const { p, answer, callsAtClose } = await raceAt(w, ON_CALL.read);
  const s = await seen(w, p.paymentId);
  if ('refused' in answer) {
    // Refused with the reason: an entry is past its read (in-flight), or the row had already left owner-fix (state).
    assert.ok(['in-flight', 'state'].includes(answer.refused), `the close was refused for ${JSON.stringify(answer.refused)}, not in-flight or state`);
    assert.ok(!['closing', 'closed-by-owner'].includes(s.rowState as string), `the close answered refused, yet the row is ${s.rowState}`);
    assert.equal(closeKeys(w, p.paymentId).length, 0, 'a refused close enqueued its close step');
  } else {
    // Any success-shaped answer is a committed close: the owner is told to pay outside, so nothing may be sent after it.
    assert.equal(answer.state, 'closing', `a successful close answers {state: 'closing'}, got ${JSON.stringify(answer)}`);
    assert.equal(refundCalls(w, p.paymentId).length, callsAtClose, 'the close committed and a refund was sent after it: the owner pays outside and the user is refunded twice');
    assert.ok(['closing', 'closed-by-owner'].includes(s.rowState as string), `a committed close ended ${s.rowState}`);
  }
  const live = providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed');
  assert.ok(!(live.length > 0 && (s.rowState === 'closed-by-owner' || s.rowState === 'closing')), `the row is ${s.rowState} with a live refund at the provider: refunded twice`);
});

test('p6-f09-05 AC4 (round 1 Medium 6): an owner-fix row closed while its sweep entry\'s refund call is in flight, past any re-check after the read: the close resolves to {refused: \'in-flight\'} (or \'state\'), nothing is closed, and the refund that lands is recorded', async () => {
  const w = await world.get();
  const { p, answer } = await raceAt(w, ON_CALL.refund);
  // The refund call is already on its way when the close runs: a close that commits here is always followed by the
  // refund, so only a refusal is right. A re-check between the read and the call cannot see this close.
  assert.ok('refused' in answer, `the close was taken (${JSON.stringify(answer)}) while the entry's refund call was in flight: the owner pays outside and the refund lands, so the user is refunded twice (known-issues-architecture §risk-001…m1 round 2, finding 2)`);
  assert.ok(['in-flight', 'state'].includes(answer.refused), `the close was refused for ${JSON.stringify(answer.refused)}, not in-flight (an entry past its read, its answer not recorded) or state`);
  assert.equal(closeKeys(w, p.paymentId).length, 0, 'a refused close enqueued its close step');
  const s = await rowBecomes(w, p.paymentId, 'pending');
  assert.equal(s.state, 'refund-pending', 'the refund that landed is not recorded');
  assert.equal(providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed').length, 1, 'one refund of the payment at the provider');
  assert.equal(providerPayment(w, p.paymentId)?.notes?.rf_closed_by_owner, undefined, 'a close note was written for a payment the provider refunds');
});
