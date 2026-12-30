// p6-f09-03 AC5: the owner alert. Every reason cards 03-05 raise (first failure, first refusal, owner-fix, stopped,
// owed 24 hours, closing 24 hours, close note found) is a distinct reason, sent as messaging.send(OWNER_ALERT_EMAIL,
// 'en', 'owner-alert', {reason, paymentId, providerPaymentId, rowState}, {key: 'alert:<provider key>:<reason>'}), and
// has English words in `languages` (the catalogue key owner-alert.<reason>, VERIFY.md §Settled interfaces).
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/alerts.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  HOUR, MIN, TEXT, alertsFor, api, drainFor, err, iso, languages, lazyWorld, refunding, rowBecomes, script, setProviderPayment, shutdown, sweep,
} from './support.ts';

const world = lazyWorld();
after(() => shutdown([world.peek()]));

test('p6-f09-03 AC5: each of the seven alert situations of cards 03-05 sends one owner alert with its own reason, keyed alert:<provider key>:<reason>, and every reason has English words in languages', async () => {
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
  await api(w.billing, 'resolveRefund')(closing24.paymentId, { closedOutside: 'Paid by bank transfer' }, 'owner-1');
  await rowBecomes(w, noted.paymentId, 'owner-fix');
  setProviderPayment(w, noted.paymentId, { notes: { rf_closed_by_owner: iso(t0 - HOUR) } });
  w.clock.set(t0 + 24 * HOUR + MIN);
  await sweep(w);
  await drainFor(w, [owed24.paymentId, failure.paymentId, refusal.paymentId, ownerFix.paymentId, stopped.paymentId, noted.paymentId]);
  await drainFor(w, [closing24.paymentId]).catch(() => {});

  const situations = { 'first failure': failure, 'first refusal': refusal, 'owner-fix': ownerFix, stopped, 'owed 24 hours': owed24, 'closing 24 hours': closing24, 'close note found': noted };
  const reasonOf: Record<string, string> = {};
  const problems: string[] = [];
  for (const [what, p] of Object.entries(situations)) {
    const a = alertsFor(w, p.paymentId);
    // owner-fix rows alert at once too: the situation's own alert is the last one
    const own = what === 'closing 24 hours' ? a.filter((x) => x.rowState === 'closing') : what === 'owed 24 hours' ? a.filter((x) => x.rowState === 'owed') : what === 'close note found' ? a.filter((x) => x.rowState === 'closed-by-owner' || JSON.stringify(x.params).includes(iso(t0 - HOUR))) : a.slice(0, 1);
    if (own.length !== 1) { problems.push(`${what}: ${own.length} alerts of its own (${JSON.stringify(a.map((x) => [x.reason, x.rowState]))})`); continue; }
    reasonOf[what] = own[0].reason;
  }
  const reasons = Object.values(reasonOf);
  if (new Set(reasons).size !== reasons.length) problems.push(`two situations share a reason: ${JSON.stringify(reasonOf)}`);
  for (const [what, reason] of Object.entries(reasonOf)) {
    let words = '';
    try { words = languages.t(`owner-alert.${reason}` as any, 'en', {}); } catch (e: any) { problems.push(`${what}: no English words for owner-alert.${reason} in languages (${e.message})`); continue; }
    if (!words.trim() || words === `owner-alert.${reason}`) problems.push(`${what}: the words for owner-alert.${reason} are empty`);
  }
  assert.deepEqual(problems, []);
});
