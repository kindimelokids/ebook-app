// p6-f02-07 AC3-AC5 and ADR 0002: the job runner. Run: node --test tests/f02-pay/jobs.test.ts
// The cases are the job-runner prototype's P1-P9 and the findings of adr/known-issues-adr.md §ADR 0002 fix card
// .f1-retention-sweep. The queues here are the test's own; ADR 0002's queues are checked by name where they exist.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appRoot, deferred, eventually, forceRetry, lazyWorld, shutdown, sleep, uid } from './support.ts';

const world = lazyWorld(['jobs', 'db', 'billing', 'catalog']);
after(() => shutdown([world.peek()]));

const TEN_YEARS = 315_360_000;
const count = async (w: any, sql: string, args: unknown[] = []): Promise<number> => (await w.db.query(sql, args))[0].n;
const lostCount = (w: any) => count(w, 'select count(*)::int as n from jobs_lost');
const rowsOf = (w: any, queue: string) => w.db.query('select id, state, retry_count from pgboss.job where name = $1 order by created_on', [queue]);

/** A queue of this test's own, with a recorded last step (`giveUp`). */
async function testQueue(w: any, handler: (payload: any, ctx?: any) => Promise<void>, settings: Record<string, unknown> = {}) {
  const name = `f02pay.${uid('q')}`;
  const giveUps: any[] = [];
  await w.jobs.defineQueue(name, 'billing', handler, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 2, giveUp: async (payload: any) => { giveUps.push(payload); }, ...settings });
  return { name, giveUps };
}

// ---- p6-f02-07 AC3: the delete on success is fenced to the active attempt ----
test('p6-f02-07 AC3: a first run that succeeds while its retry is waiting causes no giveUp and no jobs_lost row', async () => {
  const w = await world.get();
  const gate = deferred();
  let runs = 0;
  const q = await testQueue(w, async () => { runs++; await gate.promise; });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'wait' });
  const row = await eventually('the job to be running', async () => (await rowsOf(w, q.name)).find((r: any) => r.state === 'active'));
  await forceRetry(w.db, row.id, 3600); // the Mac slept: the monitor moved the job to retry, same id, its retry an hour away
  assert.equal((await rowsOf(w, q.name))[0].state, 'retry', 'the scenario did not happen: the row is not waiting to retry');
  gate.release(); // the first run, still going, now succeeds
  await sleep(2500); // time for jobs to delete its row, the way it does on any success
  assert.equal(runs, 1);
  await w.jobs.sweepLost();
  assert.deepEqual(q.giveUps, [], 'giveUp ran for a job that succeeded');
  assert.equal(await lostCount(w), lost0, 'a delete of the waiting retry row reached jobs_lost');
});

test('p6-f02-07 AC3: a first run that succeeds while its retry is already running does not delete the retry\'s row', async () => {
  const w = await world.get();
  const first = deferred();
  const second = deferred();
  let runs = 0;
  const q = await testQueue(w, async () => { const mine = ++runs; await (mine === 1 ? first : second).promise; });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'overlap' });
  const row = await eventually('the first run', async () => (await rowsOf(w, q.name)).find((r: any) => r.state === 'active'));
  await forceRetry(w.db, row.id, 0);
  await eventually('the retry to start while the first run is still going', () => runs === 2);
  first.release(); // the first run succeeds
  await sleep(2500);
  const mid = await rowsOf(w, q.name);
  assert.equal(mid.length, 1, 'the first run\'s success deleted the row the retry is running on (the delete is not fenced to the active attempt)');
  assert.equal(mid[0].state, 'active');
  assert.equal(mid[0].retry_count, 1);
  second.release();
  await eventually('the retry\'s own success to delete its row', async () => (await rowsOf(w, q.name)).length === 0, 15_000);
  await w.jobs.sweepLost();
  assert.deepEqual(q.giveUps, [], 'giveUp ran for a job that succeeded');
  assert.equal(await lostCount(w), lost0);
});

// ---- the last step runs on every end that is not a success; never on one that is ----
test('ADR 0002: a handler that fails once and then succeeds causes no giveUp and no jobs_lost row (P9f)', async () => {
  const w = await world.get();
  let runs = 0;
  const q = await testQueue(w, async () => { if (++runs === 1) throw new Error('first try fails'); });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'once' });
  await eventually('the job to succeed on its second run', async () => runs === 2 && (await rowsOf(w, q.name)).length === 0, 20_000);
  await w.jobs.sweepLost();
  assert.deepEqual(q.giveUps, []);
  assert.equal(await lostCount(w), lost0);
});

test('ADR 0002: a handler that fails on every try ends through its last step once, and leaves no row, no copy and no jobs_lost row (P7)', async () => {
  const w = await world.get();
  let runs = 0;
  const q = await testQueue(w, async () => { runs++; throw new Error('always fails'); }, { retryLimit: 1 });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'never' });
  await eventually('the last step to run', () => q.giveUps.length >= 1, 30_000);
  await eventually('the original and its dead-letter copy to be deleted', async () => (await rowsOf(w, q.name)).length === 0, 15_000);
  await w.jobs.sweepLost();
  assert.equal(runs, 2, 'a retry limit of 1 is two tries');
  assert.deepEqual(q.giveUps, [{ k: 'never' }], 'the last step runs once, given the entry\'s payload');
  assert.equal(await count(w, `select count(*)::int as n from pgboss.job where name = 'jobs.giveup' and state < 'completed'`), 0, 'a dead-letter copy was left');
  assert.equal(await lostCount(w), lost0);
});

test('ADR 0002: a waiting entry deleted outside jobs (retention) has its last step run once by the sweep (P9a)', async () => {
  const w = await world.get();
  const q = await testQueue(w, async () => { throw new Error('must not run'); });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'retained' }, { runAt: new Date(Date.now() + 3_600_000) });
  const row = (await rowsOf(w, q.name))[0];
  assert.equal(row.state, 'created');
  await w.db.query('delete from pgboss.job where id = $1', [row.id]); // pg-boss's retention sweep does this to a waiting row
  assert.equal(await lostCount(w), lost0 + 1, 'the delete of a waiting row was not recorded in jobs_lost');
  await w.jobs.sweepLost();
  assert.deepEqual(q.giveUps, [{ k: 'retained' }]);
  assert.equal(await lostCount(w), lost0, 'the sweep keeps the row once its last step has run');
  await w.jobs.sweepLost();
  assert.equal(q.giveUps.length, 1, 'the last step ran twice');
});

test('p6-f02-07 AC4: the sweep skips an id that was re-inserted, as pg-boss does on a retry (finding 4)', async () => {
  const w = await world.get();
  const q = await testQueue(w, async () => { throw new Error('must not run'); });
  const lost0 = await lostCount(w);
  await w.jobs.enqueue(q.name, { k: 'reinserted' }, { runAt: new Date(Date.now() + 3_600_000) });
  const row = (await rowsOf(w, q.name))[0];
  // delete a waiting row and insert it again under the same id in one statement
  await w.db.query('with d as (delete from pgboss.job where id = $1 returning *) insert into pgboss.job select * from d', [row.id]);
  assert.equal(await lostCount(w), lost0 + 1, 'the guard did not see the delete');
  assert.equal((await rowsOf(w, q.name)).length, 1);
  await w.jobs.sweepLost();
  assert.deepEqual(q.giveUps, [], 'the sweep ran the last step for an entry that is still there');
  assert.equal(await lostCount(w), lost0, 'the sweep did not drop its record of a re-inserted id');
  assert.equal((await rowsOf(w, q.name)).length, 1, 'the sweep deleted a live entry');
});

// ---- p6-f02-07 AC4: what the adapter may never do ----
const adapterFiles = (): { rel: string; text: string }[] => {
  const dir = join(appRoot, 'src/modules/jobs');
  assert.ok(existsSync(join(dir, 'index.ts')), 'jobs is not implemented yet: src/modules/jobs/index.ts does not exist (p6-f02-07 makes this pass)');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  return walk(dir).filter((f) => /\.(ts|tsx|js|mjs)$/.test(f)).map((f) => ({ rel: relative(appRoot, f).split(sep).join('/'), text: readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, '$1') }));
};

test('p6-f02-07 AC4: jobs never calls deleteAllJobs, deleteQueue, deleteQueuedJobs, redrive, fail, or complete with includeQueued, and sets no partition (finding 2)', () => {
  const banned: [string, RegExp][] = [
    ['deleteAllJobs', /\bdeleteAllJobs\b/], ['deleteQueue', /\bdeleteQueue\b/], ['deleteQueuedJobs', /\bdeleteQueuedJobs\b/],
    ['redrive', /\bredrive\b/], ['fail(...)', /\.\s*fail\s*\(/], ['includeQueued', /\bincludeQueued\b/],
    ['partition: true', /\bpartition\s*:\s*true\b/], ['truncate', /\btruncate\b/i],
  ];
  const hits: string[] = [];
  for (const f of adapterFiles()) for (const [what, re] of banned) if (re.test(f.text)) hits.push(`${f.rel}: ${what}`);
  assert.deepEqual(hits, [], 'each of these can delete or end a waiting entry without a last step');
});

test('p6-f02-07 AC4: no queue in the database is partitioned, and billing.events was created', async () => {
  const w = await world.get();
  assert.equal(await count(w, 'select count(*)::int as n from pgboss.queue where partition'), 0);
  assert.ok((await count(w, `select count(*)::int as n from pgboss.queue where name = 'billing.events'`)) === 1, 'billing.events was not created');
});

test('map rule 3: no pg-boss type or import leaves jobs/adapters; the port\'s index.ts and every other module are free of it', () => {
  adapterFiles(); // fails with the missing-behaviour message while jobs does not exist
  const src = join(appRoot, 'src');
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const hits = walk(src).filter((f) => /\.(ts|tsx)$/.test(f)).map((f) => ({ rel: relative(src, f).split(sep).join('/'), text: readFileSync(f, 'utf8') }))
    .filter((f) => /from\s+['"]pg-boss['"]|require\(['"]pg-boss['"]\)|import\(['"]pg-boss['"]\)/.test(f.text) && !f.rel.startsWith('modules/jobs/adapters/'))
    .map((f) => f.rel);
  assert.deepEqual(hits, []);
});

test('p6-f02-07 AC4: on a fresh database, jobs\' migration runs after pg-boss\'s schema install: jobs_lost and its trigger exist, and a second start changes nothing (finding 6)', async () => {
  const w = await world.get();
  const fresh = `f02fresh_${Date.now().toString(36)}`;
  await w.db.query(`create database ${fresh}`);
  const url = w.pgUrl.replace(/\/[^/]*$/, `/${fresh}`);
  const code = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./helpers/boot-entry.ts', import.meta.url))], { env: { ...process.env, F02_PAY_DB: url }, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('exit', resolve);
  });
  assert.equal(code, 0, 'starting jobs on an empty database failed or left no jobs_lost table and guard trigger on pgboss.job (the migration must run after pg-boss installs its schema, and starting twice must be harmless)');
});

// ---- p6-f02-07 AC5: each queue's settings read back from pg-boss equal ADR 0002's ----
// Columns of pgboss.queue (pg-boss 12.43.0 dist/plans.js): retry_limit, retry_delay, retry_backoff, retry_delay_max,
// expire_seconds, retention_seconds, deletion_seconds, heartbeat_seconds, dead_letter, partition, policy.
type Settings = { limit: number; delay: number; backoff: boolean; cap?: number; retention: number; expire: number; deadLetter: string | null; policy?: string };
const EVENTS: Settings = { limit: 5000, delay: 60, backoff: true, cap: 540, retention: TEN_YEARS, expire: 900, deadLetter: 'jobs.giveup' };
const ADR_QUEUES: Record<string, Settings> = {
  'messaging.signin': { limit: 240, delay: 15, backoff: false, retention: TEN_YEARS, expire: 60, deadLetter: 'jobs.giveup' },
  'messaging.send': { limit: 1000, delay: 60, backoff: true, cap: 540, retention: TEN_YEARS, expire: 300, deadLetter: 'jobs.giveup' },
  'billing.events': EVENTS, 'generation.events': EVENTS, 'messaging.events': EVENTS, 'accounts.events': EVENTS,
  'library.remake': EVENTS, 'billing.renewals': EVENTS, 'closure.steps': EVENTS, 'billing.mandates': EVENTS,
  'billing.refunds': { ...EVENTS, limit: 20 },
  'generation.attempts': { limit: 2, delay: 0, backoff: false, retention: TEN_YEARS, expire: 3600, deadLetter: 'jobs.giveup' },
  'jobs.giveup': { ...EVENTS, deadLetter: null, policy: 'standard' },
};

test('p6-f02-07 AC5: billing.events and jobs.giveup exist, and every ADR 0002 queue that exists reads back exactly the ADR\'s settings', async () => {
  const w = await world.get();
  const rows: any[] = await w.db.query('select * from pgboss.queue');
  const byName = new Map(rows.map((r) => [r.name, r]));
  for (const must of ['billing.events', 'jobs.giveup']) assert.ok(byName.has(must), `queue ${must} was not created`);
  const bad: string[] = [];
  for (const [name, want] of Object.entries(ADR_QUEUES)) {
    const got = byName.get(name);
    if (!got) continue;
    const eq = (field: string, a: unknown, b: unknown) => { if (a !== b) bad.push(`${name}.${field}: ${String(a)}, ADR 0002 says ${String(b)}`); };
    eq('retry_limit', got.retry_limit, want.limit);
    eq('retry_delay', got.retry_delay, want.delay);
    eq('retry_backoff', got.retry_backoff, want.backoff);
    if (want.cap !== undefined) eq('retry_delay_max', got.retry_delay_max, want.cap);
    eq('retention_seconds', got.retention_seconds, want.retention);
    eq('expire_seconds', got.expire_seconds, want.expire);
    eq('heartbeat_seconds', got.heartbeat_seconds, 10);
    eq('deletion_seconds', got.deletion_seconds, 0);
    eq('dead_letter', got.dead_letter ?? null, want.deadLetter);
    eq('partition', got.partition, false);
    if (want.policy) eq('policy', got.policy, want.policy);
  }
  assert.deepEqual(bad, []);
});

test('p6-f02-07 AC5: defineQueue refuses a queue given no retry limit: pg-boss\'s default of 2 would end an event within minutes (P8)', async () => {
  const w = await world.get();
  await assert.rejects(async () => w.jobs.defineQueue(`f02pay.${uid('nolimit')}`, 'billing', async () => {}, { giveUp: async () => {} }), /retry/i);
});

// ---- ADR 0002 Decision 3: enqueue joins the caller's transaction; one entry per key, ever ----
test('ADR 0002 Decision 3: an enqueue in a transaction that rolls back leaves no job and no key; one that commits leaves both (P1)', async () => {
  const w = await world.get();
  const ran: string[] = [];
  const q = await testQueue(w, async (p) => { ran.push(p.k); });
  const keys0 = await count(w, 'select count(*)::int as n from jobs_keys');
  await assert.rejects(w.db.tx(async () => { await w.jobs.enqueue(q.name, { k: 'rolled-back' }, { key: `${q.name}:rb` }); throw new Error('rollback'); }));
  assert.equal((await rowsOf(w, q.name)).length, 0);
  assert.equal(await count(w, 'select count(*)::int as n from jobs_keys'), keys0, 'the key of a rolled-back enqueue was kept: the entry could never be enqueued again');
  await w.db.tx(async () => { await w.jobs.enqueue(q.name, { k: 'committed' }, { key: `${q.name}:rb` }); });
  await eventually('the committed entry to run', () => ran.includes('committed'));
  assert.deepEqual(ran, ['committed']);
});

test('ADR 0002 Decision 3: one entry per key, ever: a key already used (even after its entry finished and was deleted) enqueues nothing (P2)', async () => {
  const w = await world.get();
  const ran: string[] = [];
  const q = await testQueue(w, async (p) => { ran.push(p.k); });
  const key = `${q.name}:k1`;
  await w.jobs.enqueue(q.name, { k: 'first' }, { key });
  await eventually('the first entry to finish and be deleted', async () => ran.length === 1 && (await rowsOf(w, q.name)).length === 0);
  const keys1 = await count(w, 'select count(*)::int as n from jobs_keys');
  await w.jobs.enqueue(q.name, { k: 'second' }, { key });
  await Promise.all(Array.from({ length: 5 }, () => w.jobs.enqueue(q.name, { k: 'racing' }, { key })));
  await sleep(2500);
  assert.deepEqual(ran, ['first'], 'a key enqueued twice ran twice');
  assert.equal(await count(w, 'select count(*)::int as n from jobs_keys'), keys1, 'the key row was deleted or duplicated');
  await w.jobs.enqueue(q.name, { k: 'other-key' }, { key: `${q.name}:k2` });
  await eventually('another key to run', () => ran.includes('other-key'));
});

test('ADR 0002 Decision 3: racing enqueues of one new key make exactly one entry', async () => {
  const w = await world.get();
  const ran: string[] = [];
  const q = await testQueue(w, async (p) => { ran.push(p.k); });
  await Promise.all(Array.from({ length: 10 }, (_, i) => w.jobs.enqueue(q.name, { k: `r${i}` }, { key: `${q.name}:race` })));
  await sleep(3000);
  assert.equal(ran.length, 1, `ten racing enqueues of one key ran ${ran.length} times`);
});

test('ADR 0002 Decision 3: the payload is deleted when an entry is done and the key is kept (P2)', async () => {
  const w = await world.get();
  const q = await testQueue(w, async () => {});
  const keys0 = await count(w, 'select count(*)::int as n from jobs_keys');
  await w.jobs.enqueue(q.name, { secret: 'a-contact@example.com' }, { key: `${q.name}:payload` });
  await eventually('the entry to finish and its row to go', async () => (await rowsOf(w, q.name)).length === 0);
  assert.equal(await count(w, 'select count(*)::int as n from jobs_keys'), keys0 + 1, 'the key must outlive the entry');
  assert.equal(await count(w, `select count(*)::int as n from pgboss.job where name = $1 or data::text like '%a-contact@example.com%'`, [q.name]), 0, 'a finished entry\'s payload is still in the database');
});

test('ADR 0002 Decision 1: a web-role jobs only enqueues: nothing runs until a worker-role jobs is started', async () => {
  const w = await world.get();
  const web = await w.stack({ role: 'web' });
  const ran: string[] = [];
  const name = `f02pay.${uid('webq')}`;
  await web.jobs.defineQueue(name, 'billing', async (p: any) => { ran.push(p.k); }, { retryLimit: 3, retryDelaySeconds: 1, giveUp: async () => {} });
  try {
    await web.jobs.enqueue(name, { k: 'from-web' });
    await sleep(3000);
    assert.deepEqual(ran, [], 'the web role ran a job');
    assert.equal((await rowsOf(w, name)).length, 1, 'the entry is waiting in the database');
    assert.equal((await rowsOf(w, name))[0].state, 'created');
  } finally {
    await web.stop();
  }
});
