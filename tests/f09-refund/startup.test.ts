// What the worker sets up for refunds, read back from pg-boss: p6-f09-03 AC5 (billing.refunds as ADR 0002 has it; the
// owner alert's address refused when unset) and p6-f09-04 AC5 (the two refund schedules of ADR 0002's timed duties).
// Its own file and database: the queue is created without the test retry delay, and schedules go to pg-boss.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f09-refund/startup.test.ts
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import * as billingMod from '../../src/modules/billing/index.ts';
import * as catalogMod from '../../src/modules/catalog/index.ts';
import { createJobs } from '../../src/modules/jobs/index.ts';
import { DAILY, SWEEP, db, lazyWorld, shutdown } from './support.ts';

const world = lazyWorld({ adrSettings: true, forwardSchedules: true });
after(() => shutdown([world.peek()]));

const TEN_YEARS = 315_360_000;

test('p6-f09-03 AC5: at start-up billing refuses an unset OWNER_ALERT_EMAIL, and the worker registers billing.refunds, its settings read back equal to ADR 0002\'s row (adr known-issues §ADR 0002 round 1, finding 8)', async () => {
  await world.get();
  // the address is refused when unset or empty (p6-f02-07 already refuses it; kept here so the criterion is whole)
  const now = () => Date.UTC(2027, 0, 10);
  const jobs = createJobs({ now, role: 'web' });
  const deps = { now, jobs, catalog: catalogMod.createCatalog({ now }), provider: billingMod.createFakeProvider({ now }), messaging: { send: async () => 'sent' } };
  for (const config of [{}, { OWNER_ALERT_EMAIL: '' }, undefined]) {
    await assert.rejects(Promise.resolve().then(() => billingMod.createBilling({ ...deps, config } as any)), /OWNER_ALERT_EMAIL/, `config ${JSON.stringify(config)} was accepted`);
  }
  const [q] = await db.query(`select * from pgboss.queue where name = 'billing.refunds'`);
  assert.ok(q, 'the queue billing.refunds was not created when billing started (p6-f09-03)');
  const want: Record<string, unknown> = {
    retry_limit: 20, retry_delay: 60, retry_backoff: true, retry_delay_max: 540, retention_seconds: TEN_YEARS, expire_seconds: 900,
    heartbeat_seconds: 10, deletion_seconds: 0, dead_letter: 'jobs.giveup', partition: false,
  };
  const bad = Object.entries(want).filter(([k, v]) => q[k] !== v).map(([k, v]) => `${k}: ${String(q[k])}, ADR 0002 says ${String(v)}`);
  assert.deepEqual(bad, []);
});

test('p6-f09-04 AC5: the refund schedules read back from pg-boss equal ADR 0002\'s two refund rows: the sweep */10 * * * * and the daily 0 0 * * *, both UTC', async () => {
  const w = await world.get();
  for (const cron of [SWEEP, DAILY]) assert.ok(w.schedules.some((s) => s.cron === cron), `billing registered no schedule with cron ${cron} (p6-f09-04): got ${JSON.stringify(w.schedules.map((s) => [s.name, s.cron]))}`);
  const rows: any[] = await db.query(`select * from pgboss.schedule`);
  const refundRows = rows.filter((r) => r.name !== 'jobs.lost');
  for (const s of w.schedules.filter((x) => x.cron === SWEEP || x.cron === DAILY)) {
    const found = refundRows.filter((r) => r.cron === s.cron);
    assert.equal(found.length >= 1, true, `pg-boss holds no schedule with cron ${s.cron} for billing's ${s.name}: ${JSON.stringify(rows.map((r) => [r.name, r.cron]))}`);
    for (const r of found) assert.equal(r.timezone ?? 'UTC', 'UTC', `${r.name}: cron in ${r.timezone}, not UTC`);
  }
});
