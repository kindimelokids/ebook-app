// p6-f09-05 AC4: the owner closes an owner-fix row while a sweep entry is between its read and its call
// (known-issues-architecture §risk-001…m1 round 2, finding 2). Its own file, so its own database: the one row in
// flight is this test's, and the first provider call after the sweep is that entry's read.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/close-race.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { MIN, TEXT, api, drainFor, enqueuedKeys, err, lazyWorld, providerRefunds, refundCalls, refunding, rowBecomes, script, seen, shutdown, sweep } from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-05 AC4: an owner-fix row whose entry has passed its read, closed by the owner before that entry\'s call: no refund is sent after the close commits (answer {state: \'closing\'}), or the close resolves to {refused: \'in-flight\' | \'state\'}; the user is never refunded twice', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.refundsOffUpi)]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // the fault clears seconds before the owner's close
  let closeAnswer: any = 'not run';
  let threw: string | null = null;
  let callsAtClose = -1;
  // The next provider call is the sweep entry's read (step 1). Inside it, the owner closes; the read then answers, and
  // the entry goes on with what it read before the close.
  w.atNextCall(/./, async () => {
    try {
      closeAnswer = await api(w.billing, 'resolveRefund')(p.paymentId, { closedOutside: 'Paid by bank transfer' }, 'owner-1');
    } catch (e: any) {
      threw = e.message;
    }
    callsAtClose = refundCalls(w, p.paymentId).length;
  });
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]).catch(() => {});
  await drainFor(w, [p.paymentId]).catch(() => {});
  assert.notEqual(callsAtClose, -1, 'the sweep entry made no provider call: the race was not reached (p6-f09-04\'s sweep)');
  assert.equal(threw, null, `resolveRefund threw (${threw}); a refusal resolves to {refused: <reason>} and never throws`);
  assert.ok(closeAnswer && typeof closeAnswer === 'object', `resolveRefund answered ${JSON.stringify(closeAnswer)}`);
  const s = await seen(w, p.paymentId);
  if ('refused' in closeAnswer) {
    // Refused with the reason: an entry is past its read (in-flight), or the row had already left owner-fix (state).
    assert.ok(['in-flight', 'state'].includes(closeAnswer.refused), `the close was refused for ${JSON.stringify(closeAnswer.refused)}, not in-flight or state`);
    assert.ok(!['closing', 'closed-by-owner'].includes(s.rowState as string), `the close answered refused, yet the row is ${s.rowState}`);
    assert.equal(enqueuedKeys(w, 'close').filter((k) => k.startsWith(`rf-${p.paymentId}-`)).length, 0, 'a refused close enqueued its close step');
  } else {
    // Any success-shaped answer is a committed close: the owner is told to pay outside, so nothing may be sent after it.
    assert.equal(closeAnswer.state, 'closing', `a successful close answers {state: 'closing'}, got ${JSON.stringify(closeAnswer)}`);
    assert.equal(refundCalls(w, p.paymentId).length, callsAtClose, 'the close committed and a refund was sent after it: the owner pays outside and the user is refunded twice');
    assert.ok(['closing', 'closed-by-owner'].includes(s.rowState as string), `a committed close ended ${s.rowState}`);
  }
  const live = providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed');
  assert.ok(!(live.length > 0 && (s.rowState === 'closed-by-owner' || s.rowState === 'closing')), `the row is ${s.rowState} with a live refund at the provider: refunded twice`);
});
