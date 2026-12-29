// p6-f03-12 AC3 and feature-03 AC12, AC13, AC17 (D6): the late mark, the end, `stop`, and the timers' own place in the queues.
// The card's clock: "30 minutes" is LATE_MS and "24 hours" is END_MS on the database's clock (support.ts); the injected clock stamps `at`.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertInvariants, attemptsSeen, callsOf, db, deferred, END_MS, eventually, eventsOf, filesIn, holdAt, holdJobLocks, keysOf, LATE_MS, lazyWorld, makeBook, MINUTE, nearPolicy, sleep, startJob,
  typedFailure, versionsOf, waitCall, waitEvent, waitForLockWaiters, dbNow,
} from './support.ts';

const world = lazyWorld();
after(() => world.close());

test('p6-f03-12 AC3 (feature-03 AC6): an attempt 1 that passes at 10 minutes publishes JobSucceeded alone, stamped with the injected clock, and never JobLate', async () => {
  const w = await world.get('p6-f03-12 AC3 (passes on attempt 1 at 10 minutes: JobSucceeded only)');
  const startClock = w.clock.now();
  w.script.hooks.push((c) => {
    if (c.step === 'judge') w.clock.advance(10 * MINUTE); // the attempt takes 10 minutes
  });
  const j = await startJob(w); // lateAt +30 min, endAt +24 h: no timer fires in this test
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 1);
  assert.equal(done.e.jobId, j.jobId);
  assert.equal(done.e.bookId, j.bookId);
  assert.equal(done.e.owner, 'orders');
  assert.equal(done.e.ownerRef, j.orderId);
  const at = Date.parse(done.e.at);
  assert.ok(at >= startClock + 10 * MINUTE && at <= w.clock.now(), `at ${done.e.at} is the injected clock's time at the success (10 minutes after ${new Date(startClock).toISOString()})`);
  await sleep(1000);
  assert.equal(eventsOf(w, j.jobId, 'JobLate').length, 0);
  assert.equal((await w.gen.status(j.jobId)).late, false);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC3 (feature-03 AC12, AC13): passes on attempt 3 after the late mark: JobLate once while running, then JobSucceeded', async () => {
  const w = await world.get('p6-f03-12 AC3 (passes on attempt 3 at 31 minutes: one JobLate, then JobSucceeded)');
  const book = await makeBook();
  w.script.hooks.push((c) => {
    if (c.bookId === book.bookId && c.step === 'outline' && c.attempt <= 2) throw typedFailure();
  });
  // attempt 3 finishes only after the late mark has been published
  const lateSeen = deferred();
  w.script.hooks.push(async (c) => {
    if (c.bookId === book.bookId && c.step === 'judge' && c.attempt === 3) await lateSeen.promise;
  });
  const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: LATE_MS, endMs: 60_000 }) });
  const late = await waitEvent(w, j.jobId, 'JobLate');
  assert.equal(late.e.attempt, 3, 'JobLate names the attempt that is running when the mark passes');
  assert.equal(new Date(late.e.lateAt).getTime(), j.policy.lateAt.getTime(), 'JobLate carries the policy\'s lateAt (a Date in, its ISO time in the event)');
  const running = await w.gen.status(j.jobId);
  assert.equal(running.state, 'running');
  assert.equal(running.late, true, 'status shows the job late once JobLate is published');
  assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 0, 'the job is delivered after the late notice, not before');
  lateSeen.release();
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 3);
  await sleep(2000);
  assert.equal(eventsOf(w, j.jobId, 'JobLate').length, 1, 'JobLate at most once');
  assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0);
  assert.equal(attemptsSeen(w, j).length, 3);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC3 (feature-03 AC12, D3): all 4 attempts fail before the late mark: JobEnded, and no JobLate even after the mark has passed', async () => {
  const w = await world.get('p6-f03-12 AC3 (all 4 fail by 20 minutes: JobEnded, never JobLate)');
  w.script.hooks.push((c) => {
    if (c.step === 'part') throw typedFailure();
  });
  const j = await startJob(w, { policy: await nearPolicy({ lateMs: LATE_MS, endMs: 60_000 }) });
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'attempts-failed');
  assert.equal(ended.e.attempts, 4);
  assert.ok(Date.now() < j.policy.lateAt.getTime(), 'the scenario ended before the late mark');
  await sleep(Math.max(0, j.policy.lateAt.getTime() - Date.now()) + 2000); // the late timer fires, finds the job ended and does nothing
  assert.equal(eventsOf(w, j.jobId, 'JobLate').length, 0, 'JobLate after JobEnded');
  assert.equal((await keysOf(j.jobId)).filter((k) => k.key.endsWith(':late')).length, 0);
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-12 AC3 (feature-03 AC15, AC17): still running at the end mark: the timer ends the job, the attempt stops, nothing later is kept', async () => {
  const w = await world.get('p6-f03-12 AC3 (still running at 24 hours: JobEnded deadline, the attempt stopped)');
  const book = await makeBook();
  const gate = holdAt(w, 'part', book.bookId, (c) => c.attempt === 1 && c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: 1500, endMs: 4000 }) });
  await waitCall(w, 'attempt 1 to be held at chapter 2', (c) => c.jobId === j.jobId && c.step === 'part');
  const late = await waitEvent(w, j.jobId, 'JobLate');
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.ok(late.seenAt <= ended.seenAt, 'the late notice comes before the end');
  assert.equal(ended.e.reason, 'deadline');
  assert.equal(ended.e.attempts, 1);
  assert.ok(Date.parse(ended.e.at) >= j.policy.endAt.getTime() - 1000, 'the end is not published before endAt');
  assert.equal((await w.gen.status(j.jobId)).state, 'ended');
  assert.equal((await w.gen.status(j.jobId)).endedReason, 'deadline');

  const stepsBefore = w.calls.filter((c) => c.jobId === j.jobId).length;
  gate.release(); // the call that was in flight returns after the end
  await sleep(2500);
  const later = w.calls.filter((c) => c.jobId === j.jobId).slice(stepsBefore);
  assert.deepEqual(later.map((c) => c.step), [], 'an attempt went on after the order ended: it must stop at that moment (feature-03 AC17, Q9)');
  assert.equal(attemptsSeen(w, j).at(-1), 1, 'no attempt 2 started after the end');
  assert.deepEqual(await versionsOf(j.bookId), []);
  assert.equal(filesIn(w.blobDir), Number((await db.query('select count(*)::int as n from library_versions'))[0].n));
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-12 AC3 (plan Risk 3, known-issues-f03 §.f2 round 2 finding 1): the endAt timer is not held up by two attempts occupying generation.attempts\' two workers', async () => {
  const w = await world.get('p6-f03-12 AC3 (the endAt timer\'s queue is not the attempts queue; its bound against AC15/Q9)');
  const a = await makeBook();
  const b = await makeBook();
  const c = await makeBook();
  const gateA = holdAt(w, 'outline', a.bookId);
  const gateB = holdAt(w, 'outline', b.bookId);
  const ja = await startJob(w, { book: a });
  const jb = await startJob(w, { book: b });
  await waitCall(w, 'job A to hold a worker', (x) => x.jobId === ja.jobId);
  await waitCall(w, 'job B to hold a worker', (x) => x.jobId === jb.jobId);

  const jc = await startJob(w, { book: c, policy: await nearPolicy({ lateMs: 1500, endMs: 3000 }) }); // its attempt waits for a free worker
  const ended = await waitEvent(w, jc.jobId, 'JobEnded', 20_000);
  const endAt = jc.policy.endAt.getTime();
  const published = (await keysOf(jc.jobId)).find((k) => k.key.endsWith(':ended'))!;
  assert.ok(published, 'the end is published while both attempt workers are busy');
  assert.equal(ended.e.reason, 'deadline');
  // The bound: the polling interval of the test world (0.5 s) plus event delivery; ADR 0002's production poll is 2 s, so the bound there is endAt + 2 s + the same delivery.
  assert.ok(ended.seenAt - endAt <= 5000, `the end reached its subscriber ${ended.seenAt - endAt} ms after endAt; AC15 says "at that moment", so it may not wait for an attempt (Q9)`);
  assert.deepEqual(callsOf(w, jc), [], 'the ended job\'s attempt never started');

  gateA.release();
  gateB.release();
  await waitEvent(w, ja.jobId, 'JobSucceeded');
  await waitEvent(w, jb.jobId, 'JobSucceeded');
  await sleep(1500); // C's queued attempt now gets a worker and must do nothing
  assert.deepEqual(callsOf(w, jc), [], 'no attempt starts for a job that has ended (feature-03 AC11, AC17)');
  assert.deepEqual(await versionsOf(jc.bookId), []);
  await assertInvariants(w, jc, 'ended');
  await assertInvariants(w, ja, 'succeeded');
  await assertInvariants(w, jb, 'succeeded');
});

test('p6-f03-12 AC3: stop(jobId) on a running job with no version: answers stopped, publishes JobEnded stopped, starts no attempt, and a save after it keeps nothing', async () => {
  const w = await world.get('p6-f03-12 AC3 (stop: stopped, JobEnded with reason stopped)');
  const book = await makeBook();
  const gate = holdAt(w, 'judge', book.bookId);
  const j = await startJob(w, { book });
  await waitCall(w, 'the attempt to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
  assert.equal(await w.gen.stop(j.jobId), 'stopped');
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'stopped');
  assert.equal(ended.e.attempts, 1);
  gate.release(); // the held attempt now reaches its save
  await sleep(2500);
  assert.deepEqual(await versionsOf(j.bookId), [], 'a save after the end must answer sealed and keep nothing');
  assert.equal(attemptsSeen(w, j).at(-1), 1, 'no attempt starts after stop');
  assert.equal(await w.gen.stop(j.jobId), 'ended', 'stop on a job that has ended leaves it as it is and says so');
  assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 1, 'a second stop publishes nothing');
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-12 AC3: stop(jobId) on a job already succeeded answers succeeded and changes nothing', async () => {
  const w = await world.get('p6-f03-12 AC3 (stop on a succeeded job answers succeeded)');
  const j = await startJob(w);
  await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(await w.gen.stop(j.jobId), 'succeeded');
  await sleep(800);
  assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC3 (plan Risk 3): JobLate and JobEnded are published under the job\'s row lock: held, nothing is published; released, they are', async () => {
  const w = await world.get('p6-f03-12 AC3 (each outcome takes the job\'s row lock and acts on a job still running)');
  const book = await makeBook();
  const gate = holdAt(w, 'part', book.bookId, (c) => c.attempt === 1 && c.partRef.kind === 'chapter' && c.partRef.chapter === 0);
  const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: 1500, endMs: 3500 }) });
  await waitCall(w, 'attempt 1 to be held', (c) => c.jobId === j.jobId && c.step === 'part');
  const lock = await holdJobLocks(w); // every job row, as `orders` or a monitor would hold the one it acts on
  await sleep(Math.max(0, j.policy.endAt.getTime() - (await dbNow())) + 2500); // both marks have passed
  assert.deepEqual(eventsOf(w, j.jobId).map((e) => e.name), [], 'an event was published while the job\'s row lock was held by another transaction');
  await lock.release();
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'deadline');
  await sleep(1000);
  // Both timers waited for the lock. Whichever got it first decided: a JobLate that follows the end is not published, so it is
  // either absent or (published first) names the running attempt; `assertInvariants` checks that it is not after the end.
  for (const late of eventsOf(w, j.jobId, 'JobLate')) assert.equal(late.e.attempt, 1);
  gate.release();
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-12 AC3 (known-issues-f03 §.f2 round 2 finding 2, the job row): timers that find the job locked read it again after the lock: a job that succeeded meanwhile gets neither JobLate nor JobEnded', async () => {
  const w = await world.get('p6-f03-12 AC3 (a late or end timer acts only on a job still running, read after the lock is granted)');
  const book = await makeBook();
  const gate = holdAt(w, 'judge', book.bookId);
  const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: 1500, endMs: 3500 }) });
  await waitCall(w, 'the attempt to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
  // The job's row exists now. Lock it, as a transaction that has not finished would, then let the attempt save: its success step waits first.
  const lock = await holdJobLocks(w);
  try {
    gate.release();
    await eventually('the version to be kept while the job row is locked (progress must not wait for the job\'s lock)', async () => (await versionsOf(j.bookId)).length === 1, 15_000);
    await waitForLockWaiters(1, 'the success step, queued first');
    // Both marks pass: each timer fires, finds the job still running (its success cannot commit), and queues for the lock behind the success.
    await sleep(Math.max(0, j.policy.endAt.getTime() - (await dbNow())) + 1500);
    await waitForLockWaiters(3, 'the late and end timers, queued behind the success step');
    assert.deepEqual(eventsOf(w, j.jobId).map((e) => e.name), [], 'an event was published while another transaction held the job\'s row lock');
  } finally {
    await lock.release();
  }
  await waitEvent(w, j.jobId, 'JobSucceeded');
  await sleep(2000);
  assert.deepEqual(eventsOf(w, j.jobId).map((e) => e.name), ['JobSucceeded'], 'a timer acted on the job it read before the lock: a made book got JobLate or JobEnded after its success');
  assert.equal((await versionsOf(j.bookId)).length, 1);
  await assertInvariants(w, j, 'succeeded');
});

void END_MS;
