// jobs' own tests: what tests/f02-pay/jobs.test.ts does not reach (npm test runs this file).
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import * as db from '../src/modules/db/index.ts';
import { createJobs, type Jobs, type JobsOptions, type LastStepAlert } from '../src/modules/jobs/index.ts';

let pg: TestPg;
const started: Jobs[] = [];
before(async () => {
  pg = await startTestPg();
  db.connect(pg.url);
});
after(async () => {
  for (const j of started) await j.stop();
  await db.close();
  await pg.stop();
});

// One worker per database at a time (as tests/f02-pay does): a copy a worker has no definition for would be retried by it.
const make = async (options: Partial<JobsOptions> = {}): Promise<Jobs> => {
  for (const earlier of started.splice(0)) await earlier.stop();
  const jobs = createJobs({ now: Date.now, role: 'worker', pollingIntervalSeconds: 0.5, ...options });
  started.push(jobs);
  return jobs;
};
const noop = async () => {};
let n = 0;
const qname = () => `ownjobs.q${Date.now().toString(36)}${n++}`;
const row = async (name: string) => (await db.query('select * from pgboss.queue where name = $1', [name]))[0];

test('defineQueue refuses a name already defined, and the two queues jobs owns', async () => {
  const jobs = await make();
  await jobs.start();
  const name = qname();
  await jobs.defineQueue(name, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 });
  await assert.rejects(jobs.defineQueue(name, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 }), /already defined/);
  await assert.rejects(jobs.defineQueue('jobs.giveup', 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 }), /already defined/);
  await assert.rejects(jobs.defineQueue('jobs.lost', 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 }), /already defined/);
});

test('defineQueue refuses a retry limit that is missing, negative or not whole', async () => {
  const jobs = await make();
  for (const retryLimit of [undefined, -1, 1.5, Number.NaN, '3']) {
    await assert.rejects(jobs.defineQueue(qname(), 'x', noop, { retryLimit, retryDelaySeconds: 1, concurrency: 1 } as never), /retryLimit is required/, String(retryLimit));
  }
});

test('a queue that exists with other settings is brought to the settings a later start defines', async () => {
  const name = qname();
  const first = await make();
  await first.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 20, concurrency: 1, expireSeconds: 600 });
  await first.start();
  assert.equal((await row(name)).retry_limit, 3);
  await first.stop();
  const second = await make();
  await second.defineQueue(name, 'x', noop, { retryLimit: 7, retryDelaySeconds: 30, retryBackoff: true, retryDelayMaxSeconds: 90, concurrency: 1, expireSeconds: 1200 });
  await second.start();
  const r = await row(name);
  assert.deepEqual([r.retry_limit, r.retry_delay, r.retry_backoff, r.retry_delay_max, r.expire_seconds, r.dead_letter], [7, 30, true, 90, 1200, 'jobs.giveup']);
});

test('retryDelaySecondsForTests replaces every queue\'s retry delay, jobs\' own queues included', async () => {
  const name = qname();
  const jobs = await make({ retryDelaySecondsForTests: 2 });
  await jobs.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 60, concurrency: 1 });
  await jobs.start();
  assert.deepEqual([(await row(name)).retry_delay, (await row('jobs.giveup')).retry_delay, (await row('jobs.lost')).retry_delay], [2, 2, 2]);
});

test('an enqueue whose queue nobody defined fails and leaves its key unspent', async () => {
  const jobs = await make();
  await jobs.start();
  await assert.rejects(jobs.enqueue('ownjobs.nobody-defined', { a: 1 }, { key: 'own-key-nobody' }));
  assert.deepEqual(await db.query(`select key from jobs_keys where key = 'own-key-nobody'`), []);
  const name = qname();
  await jobs.defineQueue(name, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 });
  await jobs.enqueue(name, { a: 1 }, { key: 'own-key-nobody' });
  assert.equal((await db.query(`select key from jobs_keys where key = 'own-key-nobody'`)).length, 1);
});

test('an enqueue with an empty key is refused, not taken as no key', async () => {
  const jobs = await make();
  await jobs.start();
  const name = qname();
  await jobs.defineQueue(name, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 });
  await assert.rejects(jobs.enqueue(name, {}, { key: '' }), /key/);
  assert.deepEqual(await db.query('select 1 from pgboss.job where name = $1', [name]), []);
});

test('a last step that fails keeps its lost entry, the others still get theirs, and the next sweep tries the failed one again', async () => {
  const jobs = await make();
  await jobs.start();
  const name = qname();
  const calls: string[] = [];
  let broken = true;
  await jobs.defineQueue(name, 'x', async () => { throw new Error('must not run'); }, {
    retryLimit: 1,
    retryDelaySeconds: 1,
    concurrency: 1,
    giveUp: async (p: { k: string }) => {
      calls.push(p.k);
      if (p.k === 'a' && broken) throw new Error('the alert could not be sent');
    },
  });
  const later = new Date(Date.now() + 3_600_000);
  await jobs.enqueue(name, { k: 'a' }, { runAt: later });
  await jobs.enqueue(name, { k: 'b' }, { runAt: later });
  await db.query('delete from pgboss.job where name = $1', [name]);
  await assert.rejects(jobs.sweepLost(), /1 lost entries kept.*the alert could not be sent/);
  assert.deepEqual([...calls].sort(), ['a', 'b']);
  assert.deepEqual((await db.query('select data from jobs_lost where queue = $1', [name])).map((r) => r.data), [{ k: 'a' }]);
  broken = false;
  await jobs.sweepLost();
  assert.deepEqual([...calls].sort(), ['a', 'a', 'b'], 'the entry whose last step had run was run again');
  assert.deepEqual(await db.query('select 1 from jobs_lost where queue = $1', [name]), []);
});

test('a lost entry of a queue no process defined is kept, not dropped, and named', async () => {
  const jobs = await make();
  await jobs.start();
  await db.query(`insert into jobs_lost (job_id, queue, data, state) values (gen_random_uuid(), 'ownjobs.unknown', '{"k":1}', 'created')`);
  await assert.rejects(jobs.sweepLost(), /no queue ownjobs\.unknown is defined/);
  assert.equal((await db.query(`select 1 from jobs_lost where queue = 'ownjobs.unknown'`)).length, 1);
  await db.query(`delete from jobs_lost where queue = 'ownjobs.unknown'`);
});

test('a queue with no last step still ends through the dead letter: its original and the copy are both deleted', async () => {
  const jobs = await make({ retryDelaySecondsForTests: 1 });
  await jobs.start();
  const name = qname();
  await jobs.defineQueue(name, 'x', async () => { throw new Error('always'); }, { retryLimit: 0, retryDelaySeconds: 1, concurrency: 1 });
  await jobs.enqueue(name, { k: 1 });
  const ended = async () => (await db.query(`select 1 from pgboss.job where name = 'jobs.giveup' and data = '{"k":1}'`)).length;
  const deadline = Date.now() + 15_000;
  while (!(await ended()) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
  assert.equal(await ended(), 1, 'the entry did not end in the dead letter');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await ended(), 0);
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, check: () => Promise<boolean>, ms = 25_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await sleep(200);
  }
}
/** A waiting `jobs.giveup` row, far in the future so no worker takes it, as pg-boss writes a copy (source columns included). */
const insertCopy = async (source: string | null, data: object = { k: 1 }, startsIn = '1 hour') =>
  (await db.query(
    `insert into pgboss.job (name, data, state, start_after, source_name, source_id) values ('jobs.giveup', $1, 'created', now() + $2::interval, $3, case when $3::text is null then null else gen_random_uuid() end) returning id`,
    [JSON.stringify(data), startsIn, source],
  ))[0].id as string;

// Finding 3 (AC1): `jobs.lost` and `jobs.giveup` are queues `jobs` owns; an entry of either ends cleanly and a row lost from either is cleared.
test('a jobs.lost entry that keeps failing ends through the dead letter: its original and its copy are both deleted', async () => {
  const jobs = await make({ retryDelaySecondsForTests: 1 });
  await jobs.start();
  await db.query(`insert into jobs_lost (job_id, queue, data, state) values (gen_random_uuid(), 'ownjobs.nobody', '{}', 'created')`);
  try {
    const marker = `own-lost-fail-${Date.now()}`;
    await jobs.enqueue('jobs.lost', { marker });
    assert.equal((await db.query(`select 1 from pgboss.job where data->>'marker' = $1`, [marker])).length, 1, 'the entry was not made');
    await until('the failing entry and its dead-letter copy are both gone', async () => (await db.query(`select 1 from pgboss.job where data->>'marker' = $1`, [marker])).length === 0);
  } finally {
    await db.query(`delete from jobs_lost where queue = 'ownjobs.nobody'`);
  }
});

test('a waiting jobs.giveup copy deleted outside jobs leaves a lost row that one sweep clears', async () => {
  const jobs = await make();
  await jobs.start();
  const id = await insertCopy(null);
  await db.query('delete from pgboss.job where id = $1', [id]);
  assert.deepEqual((await db.query('select queue from jobs_lost where job_id = $1', [id])).map((r) => r.queue), ['jobs.giveup'], 'the guard did not copy the row');
  await jobs.sweepLost();
  assert.deepEqual(await db.query('select 1 from jobs_lost where job_id = $1', [id]), []);
});

// Finding 3 (AC8): a copy of a queue this process does not define is kept and retried, never completed silently, and the owner is told.
test('a dead-letter copy of a queue this process does not define stays, is retried, and is alerted once', async () => {
  const alerts: LastStepAlert[] = [];
  const jobs = await make({ retryDelaySecondsForTests: 1, alertOwner: async (a) => { alerts.push(a); } });
  await jobs.start();
  const id = await insertCopy('ownjobs.undefined-here', { k: 'u' }, '0 seconds');
  try {
    await until('the copy was tried at least twice', async () => Number((await db.query('select retry_count from pgboss.job where id = $1', [id]))[0]?.retry_count ?? 0) >= 2);
    assert.equal((await db.query('select 1 from pgboss.job where id = $1', [id])).length, 1, 'the copy was dropped without its last step');
    assert.equal(alerts.length, 1, 'alerted at its first failure only');
    assert.equal(alerts[0].queue, 'ownjobs.undefined-here');
    assert.equal(alerts[0].owner, 'unknown', 'no definition, so no owner to name');
    const sourceId = (await db.query('select source_id from pgboss.job where id = $1', [id]))[0].source_id as string;
    assert.equal(alerts[0].entryId, sourceId, "the alert names the failed entry (the copy's source), not the copy");
    assert.notEqual(alerts[0].entryId, id);
    assert.match(alerts[0].reason, /no queue of that name is defined/);
    assert.equal(alerts[0].key, `jobs:giveup:${id}`);
  } finally {
    await db.query('delete from pgboss.job where id = $1', [id]);
    await jobs.sweepLost();
  }
});

// Finding 8 (AC6): a last step that fails is alerted at its first failure, by the injected alert (`jobs` reaches no module above it).
test('a last step that fails is alerted at its first failure, not at each retry, and the alert failing does not stop the retries', async () => {
  const alerts: LastStepAlert[] = [];
  let alertBroken = true;
  const jobs = await make({
    retryDelaySecondsForTests: 1,
    alertOwner: async (a) => {
      if (alertBroken) { alertBroken = false; throw new Error('the alert path is down'); }
      alerts.push(a);
    },
  });
  const name = qname();
  let tries = 0;
  let broken = true;
  await jobs.defineQueue(name, 'x', async () => { throw new Error('always'); }, {
    retryLimit: 0,
    retryDelaySeconds: 1,
    concurrency: 1,
    giveUp: async () => { tries++; if (broken) throw new Error('the owner alert could not be sent'); },
  });
  await jobs.start();
  await jobs.enqueue(name, { k: 1 });
  await until('the last step failed three times', async () => tries >= 3);
  assert.equal(alerts.length, 1, 'the first alert threw, the second failure alerted, the third is silent');
  assert.equal(alerts[0].queue, name);
  assert.equal(alerts[0].owner, 'x');
  const [original] = await db.query(`select id from pgboss.job where name = $1`, [name]);
  const [copy] = await db.query(`select id from pgboss.job where source_name = $1`, [name]);
  assert.equal(alerts[0].entryId, original.id, "the alert names the failed entry, not the dead letter's copy of it");
  assert.notEqual(copy.id, original.id);
  assert.equal(alerts[0].key, `jobs:giveup:${copy.id}`);
  assert.match(alerts[0].reason, /last step of queue .* failed: the owner alert could not be sent/);
  broken = false;
  await until('the copy and its original are deleted once the last step succeeds', async () => (await db.query(`select 1 from pgboss.job where name = $1 or source_name = $1`, [name])).length === 0);
});

test('a lost entry whose last step fails is alerted at its first failed pass only', async () => {
  const alerts: LastStepAlert[] = [];
  const jobs = await make({ alertOwner: async (a) => { alerts.push(a); } });
  await jobs.start();
  const name = qname();
  await jobs.defineQueue(name, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1, giveUp: async () => { throw new Error('no mail'); } });
  const id = (await db.query(`insert into jobs_lost (job_id, queue, data, state) values (gen_random_uuid(), $1, '{"k":1}', 'created') returning job_id`, [name]))[0].job_id as string;
  await assert.rejects(jobs.sweepLost(), /no mail/);
  await assert.rejects(jobs.sweepLost(), /no mail/);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].key, `jobs:lost:${id}`);
  assert.equal(alerts[0].queue, name);
  assert.equal(alerts[0].owner, 'x', "the sweep names the queue's owner, not 'unknown'");
  assert.equal(alerts[0].entryId, id);
  await db.query('delete from jobs_lost where job_id = $1', [id]);
});

// Finding 5 (AC1): pg-boss copies the queue's dead letter onto each entry when it is inserted, so an entry already waiting keeps the old one.
test('an entry already waiting when a start brings its queue to jobs.giveup gets the dead letter too, and its last step runs when it fails', async () => {
  const name = qname();
  const first = await make();
  await first.defineQueue(name, 'x', noop, { retryLimit: 0, retryDelaySeconds: 1, concurrency: 1 });
  await first.start();
  await first.stop();
  await db.query('update pgboss.queue set dead_letter = null where name = $1', [name]);
  const [waiting] = await db.query(
    `insert into pgboss.job (name, data, state, start_after, retry_limit) values ($1, '{"k":1}', 'created', now() + interval '1 hour', 0) returning id`,
    [name],
  );
  assert.equal((await db.query('select dead_letter from pgboss.job where id = $1', [waiting.id]))[0].dead_letter, null, 'the setup did not make an entry with no dead letter');
  let gaveUp = 0;
  const second = await make();
  await second.defineQueue(name, 'x', async () => { throw new Error('always'); }, { retryLimit: 0, retryDelaySeconds: 1, concurrency: 1, giveUp: async () => { gaveUp++; } });
  await second.start();
  assert.equal((await db.query('select dead_letter from pgboss.job where id = $1', [waiting.id]))[0].dead_letter, 'jobs.giveup');
  await db.query(`update pgboss.job set start_after = now() where id = $1`, [waiting.id]);
  await until('the failed entry reached its last step', async () => gaveUp >= 1);
  await until('the entry and its copy are gone', async () => (await db.query(`select 1 from pgboss.job where name = $1 or source_name = $1`, [name])).length === 0);
});

/** Sets up `name` as m1's code left it: a queue whose row already reads jobs.giveup, and waiting entries with no dead letter. */
async function queueWithEntriesLeftBehind(name: string, states: string[]): Promise<Map<string, string>> {
  const first = await make();
  await first.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 1 });
  await first.start();
  await first.stop();
  assert.equal((await row(name)).dead_letter, 'jobs.giveup', 'the setup did not leave the queue row at jobs.giveup');
  const ids = new Map<string, string>();
  for (const state of states) {
    const [entry] = await db.query(
      `insert into pgboss.job (name, data, state, start_after, started_on, retry_limit, dead_letter) values ($1, '{"k":1}', $2, now() + interval '1 hour', now(), 3, null) returning id`,
      [name, state],
    );
    ids.set(state, String(entry.id));
  }
  return ids;
}
const deadLetterOf = async (id: string) => (await db.query('select dead_letter from pgboss.job where id = $1', [id]))[0].dead_letter as string | null;

// m4 finding 2 (AC2): the backfill runs on every start, also one whose queue row needs no change, and takes every state that has not ended.
test('a start whose queue row already reads jobs.giveup still gives the dead letter to entries waiting in created, retry and active', async () => {
  const name = qname();
  const ids = await queueWithEntriesLeftBehind(name, ['created', 'retry', 'active', 'failed']);
  const second = await make();
  await second.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 1 });
  await second.start();
  for (const state of ['created', 'retry', 'active']) assert.equal(await deadLetterOf(ids.get(state)!), 'jobs.giveup', `an entry in ${state}`);
  assert.equal(await deadLetterOf(ids.get('failed')!), null, 'an entry that has ended is left as it was');
  await db.query('delete from pgboss.job where name = $1', [name]);
});

// m4 finding 3 (AC3): pg-boss moves an entry to retry by deleting its row and inserting it again under the same id. A backfill
// that waited on the deleted row's lock skips it and cannot see the new one. The test holds that move open until the backfill
// is seen waiting on it, so the race is taken every run, not by chance.
test('an entry pg-boss moves to retry while the backfill waits on its row still gets the dead letter', async () => {
  const name = qname();
  const id = (await queueWithEntriesLeftBehind(name, ['active'])).get('active')!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let moved!: () => void;
  const isMoved = new Promise<void>((resolve) => { moved = resolve; });
  // As failJobsBody does it: one statement deletes the row and inserts it again, same id, same dead letter, now in retry.
  const move = db.tx(async () => {
    await db.query(
      `with d as (delete from pgboss.job where id = $1 returning *)
       insert into pgboss.job select (jsonb_populate_record(null::pgboss.job, to_jsonb(d) || '{"state": "retry"}')).* from d`,
      [id],
    );
    moved();
    await gate;
  });
  await isMoved;
  const second = await make();
  await second.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 1 });
  const starting = second.start();
  try {
    await until('the backfill waits on the moved row', backfillWaits);
  } finally {
    release();
    await move;
    await starting;
  }
  const [entry] = await db.query('select state, dead_letter from pgboss.job where id = $1', [id]);
  assert.deepEqual([entry.state, entry.dead_letter], ['retry', 'jobs.giveup']);
  await db.query('delete from pgboss.job where name = $1', [name]);
});

/** Whether another connection's backfill statement waits on a lock: its UPDATE on a row, or the lock it takes on the queue's table first. */
const backfillWaits = async () =>
  (await db.query(
    `select 1 from pg_stat_activity where pid <> pg_backend_pid() and wait_event_type = 'Lock' and (query like 'update pgboss.%set dead_letter%' or query like 'lock table pgboss.%')`,
  )).length > 0;

// m5 (finding 1 of m4 round 1): pg-boss's insert copies the queue's dead letter when its statement runs. A caller's transaction
// that enqueued before the start's `updateQueue` committed, and commits after the backfill, holds an entry the backfill could not
// see. The test holds that transaction open until the start has either finished or is seen waiting on it, so the race is taken
// every run.
test('an entry enqueued in a transaction left open across the start that changes its dead letter still gets it', async () => {
  const name = qname();
  const first = await make();
  await first.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 1 });
  await first.start();
  // The caller: a web instance, started before the queue's dead letter is taken away, so the change is the worker's start below.
  const web = await make({ role: 'web' });
  await web.start();
  await db.query('update pgboss.queue set dead_letter = null where name = $1', [name]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let enqueued!: (entry: { id: string; dead_letter: string | null }) => void;
  const isEnqueued = new Promise<{ id: string; dead_letter: string | null }>((resolve) => { enqueued = resolve; });
  const caller = db.tx(async () => {
    await web.enqueue(name, { k: 'open' }, { runAt: new Date(Date.now() + 3_600_000) });
    const [entry] = await db.query(`select id, dead_letter from pgboss.job where name = $1 and data->>'k' = 'open'`, [name]);
    enqueued({ id: String(entry.id), dead_letter: entry.dead_letter as string | null });
    await gate;
  });
  const entry = await Promise.race([isEnqueued, caller.then(() => assert.fail('the caller ended before it enqueued'))]);
  const id = entry.id;
  if (entry.dead_letter !== null) {
    release();
    assert.fail('the setup did not make an entry with no dead letter');
  }
  // Not `make()`: the web instance's open transaction belongs to this start's race, so it is not stopped first.
  const second = createJobs({ now: Date.now, role: 'worker', pollingIntervalSeconds: 0.5 });
  started.push(second);
  await second.defineQueue(name, 'x', noop, { retryLimit: 3, retryDelaySeconds: 1, concurrency: 1 });
  let done = false;
  const starting = second.start().finally(() => { done = true; });
  try {
    await until('the start finished, or its backfill waits on the open transaction', async () => done || (await backfillWaits()));
  } finally {
    release();
    await caller;
    await starting;
  }
  assert.equal((await row(name)).dead_letter, 'jobs.giveup');
  assert.equal(await deadLetterOf(id), 'jobs.giveup', 'the entry committed after the backfill kept no dead letter');
  await db.query('delete from pgboss.job where name = $1', [name]);
});

// Finding 10 (AC7)
test('a queue that exists with no dead letter, or another, is brought to jobs.giveup by the next start', async () => {
  const [a, b] = [qname(), qname()];
  const first = await make();
  for (const n of [a, b]) await first.defineQueue(n, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 });
  await first.start();
  await first.stop();
  await db.query('update pgboss.queue set dead_letter = null where name = $1', [a]);
  await db.query(`update pgboss.queue set dead_letter = 'jobs.lost' where name = $1`, [b]);
  const second = await make();
  for (const n of [a, b]) await second.defineQueue(n, 'x', noop, { retryLimit: 1, retryDelaySeconds: 1, concurrency: 1 });
  await second.start();
  assert.deepEqual([(await row(a)).dead_letter, (await row(b)).dead_letter], ['jobs.giveup', 'jobs.giveup']);
});

test('jobs.giveup itself ends with no dead letter, even where an older start gave it one', async () => {
  const first = await make();
  await first.start();
  await first.stop();
  await db.query(`update pgboss.queue set dead_letter = 'jobs.lost' where name = 'jobs.giveup'`);
  const second = await make();
  await second.start();
  assert.equal((await row('jobs.giveup')).dead_letter, null);
  assert.equal((await row('jobs.lost')).dead_letter, 'jobs.giveup');
});

// Finding 13 (AC9): ADR 0002 Decision 1, P9c: only the worker supervises and schedules.
test('a web instance registers as neither supervising nor scheduling, and a worker as both', async () => {
  const first = await make();
  await first.start();
  await first.stop();
  await db.query('delete from pgboss.instance');
  const web = await make({ role: 'web' });
  await web.start();
  assert.deepEqual((await db.query('select supervise, schedule from pgboss.instance where stopped_on is null')).map((r) => [r.supervise, r.schedule]), [[false, false]]);
  await web.stop();
  await db.query('delete from pgboss.instance');
  const worker = await make();
  await worker.start();
  assert.deepEqual((await db.query('select supervise, schedule from pgboss.instance where stopped_on is null')).map((r) => [r.supervise, r.schedule]), [[true, true]]);
});

// The Next bundler (Turbopack) cannot resolve `new URL('<folder>', import.meta.url)`: a folder is no asset, and every page
// that reaches the module answers 500. The form `orders` uses bundles (p6-f02-migrations-path-bundles; proved by a scratch route
// under `next build`, recorded in the card's Pre-flight).
test('jobs finds its migrations folder in a form the bundler resolves', () => {
  const text = readFileSync(new URL('../src/modules/jobs/adapters/pg-boss/index.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(text, /new URL\(\s*['"][^'"]*migrations['"]/, 'a migrations folder named by new URL(...) cannot be bundled');
  assert.match(text, /join\(dirname\(fileURLToPath\(import\.meta\.url\)\)/);
});
