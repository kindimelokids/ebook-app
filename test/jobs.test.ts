// jobs' own tests: what tests/f02-pay/jobs.test.ts does not reach (npm test runs this file).
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import * as db from '../src/modules/db/index.ts';
import { createJobs, type Jobs } from '../src/modules/jobs/index.ts';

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
const make = async (options: { retryDelaySecondsForTests?: number } = {}): Promise<Jobs> => {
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

// The Next bundler (Turbopack) cannot resolve `new URL('<folder>', import.meta.url)`: a folder is no asset, and every page
// that reaches the module answers 500. The form `orders` uses bundles (p6-f02-migrations-path-bundles; proved by a scratch route
// under `next build`, recorded in the card's Pre-flight).
test('jobs finds its migrations folder in a form the bundler resolves', () => {
  const text = readFileSync(new URL('../src/modules/jobs/adapters/pg-boss/index.ts', import.meta.url), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(text, /new URL\(\s*['"][^'"]*migrations['"]/, 'a migrations folder named by new URL(...) cannot be bundled');
  assert.match(text, /join\(dirname\(fileURLToPath\(import\.meta\.url\)\)/);
});
