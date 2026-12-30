// p6-f09-04 AC2: any user's capture nudges the oldest refused rows (provider-calls.md §What each provider answer does,
// the low-balance row). Its own file, so its own database: the only refused rows are this test's, and the oldest of
// them is the one it expects nudged. How many refused rows one capture takes is p6-f09-04's choice (VERIFY.md
// §Settled interfaces); the suite asks only that the oldest is among them (round 1 Medium 4). "Oldest" is the refused
// row with the earliest `created_at` (its decision), not the one least recently tried: the capture that takes `newer`
// also nudges `older`, so both were last tried at the same moment (m1-gathered round 1, Medium 2).
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/capture-nudge.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR, TEXT, captured, enqueuedKeys, err, keyOf, lazyWorld, refunding, rowBecomes, script, seen, shutdown } from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-04 AC2: any user\'s capture enqueues the oldest refused row (earliest created_at) as <provider key>:cap:<capture event id>, in a database whose only refused rows are this test\'s', async () => {
  const w = await world.get();
  const older = await refunding(w, [err(TEXT.lowBalance)]);
  await rowBecomes(w, older.paymentId, 'refused');
  w.clock.advance(HOUR); // the two rows' created_at differ by an hour: no tie on the order VERIFY settles
  const newer = await refunding(w, [err(TEXT.lowBalance)]);
  await rowBecomes(w, newer.paymentId, 'refused');
  script(w, 'refund', older.paymentId, [{ status: 'pending' }]);
  const nudge = await captured(w); // another user's payment comes in
  const keys = enqueuedKeys(w, 'cap', `:cap:${nudge.captureEvent}`);
  const olderKey = `${keyOf(older.paymentId, (await seen(w, older.paymentId)).attempt as number)}:cap:${nudge.captureEvent}`;
  assert.ok(keys.includes(olderKey), `the capture did not nudge the oldest refused row: expected ${olderKey} among ${JSON.stringify(keys)}`);
  await rowBecomes(w, older.paymentId, 'pending');
});
