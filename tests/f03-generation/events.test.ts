// p6-f03-12 AC3 (one outcome), AC4: exactly one of JobSucceeded and JobEnded per job, each with exactly the plan's fields, whatever the
// attempts do, including a second run of one attempt after a Mac sleep (known-issues-adr.md §ADR 0002 round 1 finding 3; fix card
// .f1-retention-sweep finding 1).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeAttemptRow, assertInvariants, attemptsSeen, db, eventually, eventsOf, forceRetry, holdAt, keysOf, lazyWorld, makeBook, nearPolicy, prng, farPolicy, sleep, startJob, typedFailure,
  versionsOf, waitCall, waitEvent, SHAPE_OF,
} from './support.ts';

const world = lazyWorld();
after(() => world.close());

test('p6-f03-12 AC4: each event carries exactly plan §Generation interface\'s fields and is published once under its key generation:<jobId>:<late|succeeded|ended>', async () => {
  const w = await world.get('p6-f03-12 AC4 (events of exactly the plan\'s fields, keyed on generation.events)');
  // a job that is late and then delivered
  const late = await makeBook();
  const hold = holdAt(w, 'judge', late.bookId);
  const j1 = await startJob(w, { book: late, policy: await nearPolicy({ lateMs: 1500, endMs: 60_000 }) });
  const lateEvent = await waitEvent(w, j1.jobId, 'JobLate');
  hold.release();
  const done = await waitEvent(w, j1.jobId, 'JobSucceeded');
  // a job whose attempts all fail
  w.script.hooks.push((c) => {
    if (c.step === 'outline' && c.bookId !== late.bookId) throw typedFailure();
  });
  const j2 = await startJob(w, { policy: await farPolicy(2) });
  const ended = await waitEvent(w, j2.jobId, 'JobEnded');

  assert.deepEqual(Object.keys(lateEvent.e).sort(), SHAPE_OF.JobLate);
  assert.deepEqual(Object.keys(done.e).sort(), SHAPE_OF.JobSucceeded);
  assert.deepEqual(Object.keys(ended.e).sort(), SHAPE_OF.JobEnded);
  assert.deepEqual({ ...lateEvent.e }, { jobId: j1.jobId, owner: 'orders', ownerRef: j1.orderId, attempt: 1, lateAt: j1.policy.lateAt.toISOString() });
  assert.equal(done.e.jobId, j1.jobId);
  assert.equal(done.e.owner, 'orders');
  assert.equal(done.e.ownerRef, j1.orderId);
  assert.equal(done.e.bookId, j1.bookId);
  assert.equal(done.e.versionId, (await versionsOf(j1.bookId))[0].version_id);
  assert.equal(Number.isInteger(done.e.attempt), true);
  assert.equal(new Date(done.e.at).toISOString(), done.e.at, 'at is an ISO time');
  assert.deepEqual({ ...ended.e, at: 'x' }, { jobId: j2.jobId, owner: 'orders', ownerRef: j2.orderId, reason: 'attempts-failed', attempts: 2, at: 'x' });
  assert.equal(new Date(ended.e.at).toISOString(), ended.e.at);

  const keys1 = (await keysOf(j1.jobId)).map((k) => k.key).sort();
  assert.deepEqual(keys1, [`generation:${j1.jobId}:late`, `generation:${j1.jobId}:succeeded`], 'a late and delivered job publishes two keys, once each');
  assert.deepEqual((await keysOf(j2.jobId)).map((k) => k.key), [`generation:${j2.jobId}:ended`]);
  await assertInvariants(w, j1, 'succeeded');
  await assertInvariants(w, j2, 'ended');
});

test('p6-f03-12 AC4 (ADR 0002 round 1 finding 3): the monitor retries an attempt while its first run still goes (the Mac slept); the first run then succeeds: one JobSucceeded, never JobEnded', async () => {
  const w = await world.get('p6-f03-12 AC4 (a retry waiting while the first run succeeds: a made book never gets JobEnded)');
  const book = await makeBook();
  const gate = holdAt(w, 'judge', book.bookId, (c) => c.attempt === 1 && c.n === 1);
  const j = await startJob(w, { book });
  await waitCall(w, 'the first run to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
  const row = await eventually('the attempt\'s queue entry to be running', activeAttemptRow);
  await forceRetry(row, 3600); // the monitor failed it by heartbeat: the same entry now waits to retry, an hour away
  assert.equal((await db.query('select state from pgboss.job where id = $1', [row]))[0].state, 'retry', 'the scenario did not happen: the entry is not waiting to retry');
  const lost0 = Number((await db.query(`select count(*)::int as n from jobs_lost`))[0].n);
  gate.release(); // the first run, still going, saves and succeeds
  await waitEvent(w, j.jobId, 'JobSucceeded');
  await sleep(3000); // time for jobs to delete a finished entry, the way it does on any success
  await w.jobs.sweepLost();
  await sleep(2500);
  assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'the first run\'s success deleted the waiting retry; the guard read it as a loss and ended a book that was made');
  assert.equal(Number((await db.query(`select count(*)::int as n from jobs_lost`))[0].n), lost0, 'a delete of the waiting retry reached jobs_lost');
  assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 1);
  assert.equal((await versionsOf(j.bookId)).length, 1);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC4 (ADR 0002 round 1 finding 3): the retry is already running when the first run finishes: both runs end with one outcome, one version, one file', async () => {
  const w = await world.get('p6-f03-12 AC4 (two runs of one attempt at once: one outcome)');
  const book = await makeBook();
  const first = holdAt(w, 'judge', book.bookId, (c) => c.attempt === 1 && c.n === 1);
  const j = await startJob(w, { book });
  await waitCall(w, 'the first run to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
  const row = await eventually('the attempt\'s queue entry to be running', activeAttemptRow);
  await forceRetry(row, 0); // the retry starts at once, on the second worker slot, while the first run still holds its place
  const second = await waitCall(w, 'the retry to reach its own check', (c) => c.jobId === j.jobId && c.step === 'judge' && c.n === 2);
  assert.equal(second.attempt, 1, 'the retry is the same attempt, not a new one');
  await waitEvent(w, j.jobId, 'JobSucceeded'); // the retry saves and succeeds
  first.release(); // the first run now finishes: its save finds the version kept, its success finds the job no longer running
  await sleep(3500);
  await w.jobs.sweepLost();
  await sleep(1500);
  assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 1, 'two runs of one attempt published two outcomes');
  assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'a made book got JobEnded');
  assert.equal((await versionsOf(j.bookId)).length, 1, 'two runs of one attempt kept two versions');
  assert.deepEqual(attemptsSeen(w, j), [1], 'a duplicate run is not a new attempt');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC4 (invariants, random): for any mix of failing attempts and maxAttempts, each job ends delivered by the first passing attempt within maxAttempts, or ended attempts-failed with that many attempts', async () => {
  const w = await world.get('p6-f03-12 AC4 (exactly one outcome per job, for any mix of attempt results)');
  type Style = 'outline' | 'part' | 'pages' | 'judge' | 'unavailable';
  const styles: Style[] = ['outline', 'part', 'pages', 'judge', 'unavailable'];
  type Plan = { maxAttempts: number; passAt: number; style: Style[] };
  const plans = new Map<string, Plan>();
  const failing = (bookId: string, attempt: number, style: Style) => {
    const p = plans.get(bookId);
    return !!p && attempt < p.passAt && p.style[attempt - 1] === style;
  };
  w.script.hooks.push((c) => {
    if (c.step === 'outline' && failing(c.bookId, c.attempt, 'outline')) throw typedFailure();
    if (c.step === 'part' && c.partRef.kind === 'chapter' && c.partRef.chapter === 2 && failing(c.bookId, c.attempt, 'part')) throw typedFailure();
  });
  w.script.pages = ({ bookId, attempt, ordered }) => (failing(bookId, attempt, 'pages') ? ordered + 7 : ordered);
  w.script.judge = ({ bookId, attempt }) => (failing(bookId, attempt, 'judge') ? { fail: [0] } : failing(bookId, attempt, 'unavailable') ? { unavailable: true } : undefined);

  for (const seed of [1, 7, 42, 2026, 20261229]) {
    const rand = prng(seed);
    const jobs: { j: Awaited<ReturnType<typeof startJob>>; plan: Plan }[] = [];
    for (let i = 0; i < 3; i++) {
      const plan: Plan = { maxAttempts: 1 + Math.floor(rand() * 4), passAt: 1 + Math.floor(rand() * 5), style: Array.from({ length: 5 }, () => styles[Math.floor(rand() * styles.length)]) };
      const book = await makeBook(rand() < 0.3 ? 'hi' : 'en');
      plans.set(book.bookId, plan);
      jobs.push({ j: await startJob(w, { book, policy: await farPolicy(plan.maxAttempts) }), plan });
    }
    for (const { j, plan } of jobs) {
      const why = `seed ${seed}, plan ${JSON.stringify(plan)}`;
      try {
        const delivered = plan.passAt <= plan.maxAttempts;
        await eventually(`an outcome for job ${j.jobId}`, () => eventsOf(w, j.jobId, 'JobSucceeded').length + eventsOf(w, j.jobId, 'JobEnded').length > 0, 60_000);
        await assertInvariants(w, j, delivered ? 'succeeded' : 'ended', why);
        if (delivered) assert.equal(eventsOf(w, j.jobId, 'JobSucceeded')[0].e.attempt, plan.passAt, 'the first passing attempt delivers');
        else {
          assert.equal(eventsOf(w, j.jobId, 'JobEnded')[0].e.reason, 'attempts-failed');
          assert.equal(eventsOf(w, j.jobId, 'JobEnded')[0].e.attempts, plan.maxAttempts);
        }
      } catch (e) {
        (e as Error).message = `${why}: ${(e as Error).message}`;
        throw e;
      }
    }
  }
});
