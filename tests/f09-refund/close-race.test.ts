// p6-f09-05 AC4: the owner closes an owner-fix row while a sweep entry is between its read and its call
// (known-issues-architecture §risk-001…m1 round 2, finding 2). Its own file, so its own database: the one row in
// flight is this test's, and the first provider call after the sweep is that entry's read.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/close-race.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { MIN, TEXT, api, drainFor, err, lazyWorld, providerRefunds, refundCalls, refunding, rowBecomes, script, seen, shutdown, sweep } from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-05 AC4: an owner-fix row whose entry has passed its read, closed by the owner before that entry\'s call: no refund is sent after the close commits, or the close is refused with the reason; the user is never refunded twice', async () => {
  const w = await world.get();
  const p = await refunding(w, [err(TEXT.refundsOffUpi)]);
  await rowBecomes(w, p.paymentId, 'owner-fix');
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // the fault clears seconds before the owner's close
  let closeAnswer: unknown = 'not run';
  let callsAtClose = -1;
  let rowAtClose: string | undefined;
  // The next provider call is the sweep entry's read (step 1). Inside it, the owner closes; the read then answers, and
  // the entry goes on with what it read before the close.
  w.atNextCall(/./, async () => {
    try {
      closeAnswer = await api(w.billing, 'resolveRefund')(p.paymentId, { closedOutside: 'Paid by bank transfer' }, 'owner-1');
    } catch (e: any) {
      closeAnswer = { threw: e.message };
    }
    rowAtClose = (await seen(w, p.paymentId)).rowState;
    callsAtClose = refundCalls(w, p.paymentId).length;
  });
  w.clock.advance(10 * MIN);
  await sweep(w);
  await drainFor(w, [p.paymentId]).catch(() => {});
  await drainFor(w, [p.paymentId]).catch(() => {});
  assert.notEqual(callsAtClose, -1, 'the sweep entry made no provider call: the race was not reached (p6-f09-04\'s sweep)');
  const s = await seen(w, p.paymentId);
  const closed = rowAtClose === 'closing' || rowAtClose === 'closed-by-owner';
  if (closed) {
    assert.equal(refundCalls(w, p.paymentId).length, callsAtClose, `the close committed (${rowAtClose}) and a refund was sent after it: the owner pays outside and the user is refunded twice`);
    assert.ok(['closing', 'closed-by-owner'].includes(s.rowState as string), `a committed close ended ${s.rowState}`);
  } else {
    assert.ok(closeAnswer && typeof closeAnswer === 'object' && JSON.stringify(closeAnswer).length > 2, `the close neither committed nor was refused with a reason: ${JSON.stringify(closeAnswer)}`);
    assert.notEqual(s.rowState, 'closed-by-owner');
  }
  const live = providerRefunds(w, p.paymentId).filter((r: any) => r.status !== 'failed');
  assert.ok(!(live.length > 0 && (s.rowState === 'closed-by-owner' || s.rowState === 'closing')), `the row is ${s.rowState} with a live refund at the provider: refunded twice`);
});
