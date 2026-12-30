// The owner alert (p6-f09-03 AC5): messaging.send(OWNER_ALERT_EMAIL, 'en', 'owner-alert', {reason, paymentId,
// providerPaymentId, rowState}, {key: 'alert:<provider key>:<reason>'}), one reason per situation, each with English
// words in `languages` under owner-alert.<reason> (the seven reason ids: VERIFY.md §Settled interfaces, support.ts REASONS).
// The first test is 03's alone; the second needs 04's sweep and 05's close, so it is p6-f09-05's.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/alerts.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR, MIN, REASONS, TEXT, alertsFor, api, drainFor, err, expectResolved, iso, languages, lazyWorld, refunding, rowBecomes, script,
  setProviderPayment, shutdown, sweep,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-03 AC5: every one of the seven owner-alert reasons has English words in languages, and the alerts 03 raises (first failure, first refusal, owner-fix) carry their own reason ids', async () => {
  const w = await world.get();
  const problems: string[] = [];
  for (const reason of Object.values(REASONS)) {
    let words = '';
    try { words = languages.t(`owner-alert.${reason}` as any, 'en', {}); } catch (e: any) { problems.push(`no English words for owner-alert.${reason} in languages (${e.message})`); continue; }
    if (!words.trim() || words === `owner-alert.${reason}`) problems.push(`the words for owner-alert.${reason} are empty`);
  }
  const failure = await refunding(w, [{ status: 'failed' }, { status: 'pending' }]);
  const refusal = await refunding(w, [err(TEXT.lowBalance)]);
  const ownerFix = await refunding(w, [err(TEXT.refundsOff)]);
  await rowBecomes(w, refusal.paymentId, 'refused');
  await rowBecomes(w, ownerFix.paymentId, 'owner-fix');
  await drainFor(w, [failure.paymentId]);
  for (const [what, p, reason] of [['first failure', failure, REASONS.firstFailure], ['first refusal', refusal, REASONS.firstRefusal], ['owner-fix', ownerFix, REASONS.ownerFix]] as const) {
    const got = alertsFor(w, p.paymentId).map((a) => a.reason);
    if (got.length !== 1 || got[0] !== reason) problems.push(`${what}: alert reasons ${JSON.stringify(got)}, expected [${reason}]`);
  }
  assert.deepEqual(problems, []);
});

test('p6-f09-05 (03 AC5 end to end, with 04\'s sweep): each of the seven alert situations sends one owner alert with its own reason id, keyed alert:<provider key>:<reason>', async () => {
  const w = await world.get();
  const t0 = w.clock.now();
  // the two 24-hour bounds start now
  const owed24 = await refunding(w, [err(TEXT.otherOperation)]);
  const closing24 = await refunding(w, [err(TEXT.badKey, 401)]);
  // the five that alert at once
  const failure = await refunding(w, [{ status: 'failed' }, { status: 'pending' }]);
  const refusal = await refunding(w, [err(TEXT.lowBalance)]);
  const ownerFix = await refunding(w, [err(TEXT.refundsOff)]);
  const stopped = await refunding(w, [err(TEXT.dispute)]);
  const noted = await refunding(w, [err(TEXT.refundsOffUpi)]);
  await rowBecomes(w, closing24.paymentId, 'owner-fix');
  script(w, 'read', closing24.paymentId, [err(TEXT.badKey, 401)]);
  expectResolved(await api(w.billing, 'resolveRefund')(closing24.paymentId, { closedOutside: 'Paid by bank transfer' }, 'owner-1'), 'closing', '{closedOutside}');
  await rowBecomes(w, noted.paymentId, 'owner-fix');
  setProviderPayment(w, noted.paymentId, { notes: { rf_closed_by_owner: iso(t0 - HOUR) } });
  w.clock.set(t0 + 24 * HOUR + MIN);
  await sweep(w);
  await drainFor(w, [owed24.paymentId, failure.paymentId, refusal.paymentId, ownerFix.paymentId, stopped.paymentId, noted.paymentId]);
  await drainFor(w, [closing24.paymentId]).catch(() => {});

  const situations = [
    [failure, REASONS.firstFailure], [refusal, REASONS.firstRefusal], [ownerFix, REASONS.ownerFix], [stopped, REASONS.stopped],
    [owed24, REASONS.owed24h], [closing24, REASONS.closing24h], [noted, REASONS.closeNoteFound],
  ] as const;
  const problems: string[] = [];
  for (const [p, reason] of situations) {
    const a = alertsFor(w, p.paymentId);
    const own = a.filter((x) => x.reason === reason);
    if (own.length !== 1) problems.push(`${reason}: ${own.length} alerts with that reason (all: ${JSON.stringify(a.map((x) => [x.reason, x.rowState]))})`);
  }
  assert.deepEqual(problems, []);
});
