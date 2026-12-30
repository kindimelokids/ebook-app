// p6-f09-04 AC5: provider-calls.md §The stop, regression steps 1-2. Its own file, so its own database: the refused row
// the capture must nudge is the only one, whatever number of refused rows p6-f09-04 nudges per capture (round 1 Medium 4).
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/capture-nudge-past-mark.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { DAY, HOUR, TEXT, agedAt, alertsFor, captured, decide, err, lazyWorld, refundCalls, rowBecomes, safeDay, script, shutdown } from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-04 AC5: regression steps 1-2: a refused row waits past the age mark; a capture nudges it → stopped, one alert, no call', async () => {
  const w = await world.get();
  safeDay(w);
  const p = await agedAt(w, w.clock.now() + DAY);
  script(w, 'refund', p.paymentId, [err(TEXT.lowBalance)]);
  assert.equal(await decide(w, p.paymentId), 'decided');
  await rowBecomes(w, p.paymentId, 'refused');
  const calls = refundCalls(w, p.paymentId).length;
  w.clock.advance(DAY + HOUR);
  script(w, 'refund', p.paymentId, [{ status: 'pending' }]); // the balance is back: only the age check can stop the call
  await captured(w);
  const s = await rowBecomes(w, p.paymentId, 'stopped');
  assert.equal(s.state, 'refund-owed');
  assert.equal(refundCalls(w, p.paymentId).length, calls, 'Issuing step 3 sent a refund past the age mark');
  assert.equal(alertsFor(w, p.paymentId).filter((a) => a.rowState === 'stopped').length, 1);
});
