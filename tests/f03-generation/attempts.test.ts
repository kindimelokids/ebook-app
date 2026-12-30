// p6-f03-12 AC2, AC4 (first part), AC5 and p6-f03-11 AC5: a job's attempts follow the caller's policy.
// Run: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f03-generation/**/*.test.ts'
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertGenerationQueues, assertInvariants, assertStatusShape, attemptsSeen, callsOf, db, deferred, eventsOf, farPolicy, holdAt, lazyWorld, makeBook, quiesce, sleep,
  startJob, typedFailure, waitCall, waitEvent, IMAGES,
} from './support.ts';

const world = lazyWorld();
after(() => world.close());

const count = async (sql: string): Promise<number> => Number((await db.query(sql))[0].n);

test('p6-f03-12 AC2: start records the job, attempt 1 and both timers only if the caller\'s db.tx commits', async () => {
  const w = await world.get('p6-f03-12 AC2 (start inside the caller\'s db.tx: all or nothing)');
  const queued = () => count(`select count(*)::int as n from pgboss.job where name like 'generation.%'`);
  const books = () => count('select count(*)::int as n from library_books');
  const before = { queued: await queued(), books: await books() };
  await assert.rejects(startJob(w, { rollback: true }), /the caller rolls back/);
  await sleep(2500); // time for an attempt to start, if one was recorded
  assert.equal(await queued(), before.queued, 'start left an attempt or a timer entry behind a transaction that rolled back');
  assert.equal(await books(), before.books, 'the rolled-back transaction left a book');
  assert.deepEqual(w.calls, [], 'an attempt ran for a start that never committed');
  assert.deepEqual(w.events, [], 'an event was published for a start that never committed');

  const j = await startJob(w);
  const outline = await waitCall(w, 'attempt 1 of the committed job', (c) => c.jobId === j.jobId && c.step === 'outline');
  assert.equal(outline.attempt, 1);
  assert.ok((await queued()) >= before.queued + 3, 'a committed start records attempt 1 and the lateAt and endAt timers (three entries at least)');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC2 (malformed policy, D2): start refuses a missing or invalid time, lateAt at or after endAt and maxAttempts below 1, each naming the problem, and records nothing', async () => {
  const w = await world.get('p6-f03-12 AC2 (start refuses a malformed policy, naming it, and records nothing)');
  const queued = () => count(`select count(*)::int as n from pgboss.job where name like 'generation.%'`);
  const ok = await farPolicy();
  const bad: Record<string, [Record<string, unknown>, RegExp]> = {
    'maxAttempts 0': [{ ...ok, maxAttempts: 0 }, /maxAttempts/i],
    'maxAttempts -1': [{ ...ok, maxAttempts: -1 }, /maxAttempts/i],
    'maxAttempts missing': [{ lateAt: ok.lateAt, endAt: ok.endAt }, /maxAttempts/i],
    'lateAt after endAt': [{ ...ok, lateAt: ok.endAt, endAt: ok.lateAt }, /lateAt[^]*endAt|endAt[^]*lateAt/i],
    'lateAt equal to endAt': [{ ...ok, lateAt: ok.endAt }, /lateAt[^]*endAt|endAt[^]*lateAt/i],
    'lateAt an invalid Date': [{ ...ok, lateAt: new Date('half past ten') }, /lateAt/i],
    'endAt an invalid Date': [{ ...ok, endAt: new Date(Number.NaN) }, /endAt/i],
    'lateAt missing': [{ maxAttempts: 4, endAt: ok.endAt }, /lateAt/i],
    'endAt missing': [{ maxAttempts: 4, lateAt: ok.lateAt }, /endAt/i],
    'an empty policy': [{}, /maxAttempts|lateAt|endAt/i],
  };
  const before = await queued();
  for (const [why, [policy, names]] of Object.entries(bad)) {
    await assert.rejects(startJob(w, { policy: policy as never }), (e: unknown) => names.test(String((e as Error)?.message)), `start with ${why} must be refused with an error that names the policy problem`);
  }
  await sleep(1500);
  assert.equal(await queued(), before, 'a refused start left an entry behind');
  assert.deepEqual(w.calls, [], 'an attempt ran for a refused start');
});

test('p6-f03-12 AC2: a failed attempt starts the next with no action from the user, and after the last JobEnded attempts-failed follows (maxAttempts 1, 3, 4 and 5: no fixed cap, D3)', async () => {
  const w = await world.get('p6-f03-12 AC2 (attempts to the caller\'s policy)');
  for (const maxAttempts of [1, 3, 4, 5]) {
    await w.reset();
    w.script.hooks.push((c) => {
      if (c.step === 'outline') throw typedFailure();
    });
    const j = await startJob(w, { policy: await farPolicy(maxAttempts) });
    const ended = await waitEvent(w, j.jobId, 'JobEnded');
    await sleep(1500); // an attempt past the last would start by now
    assert.deepEqual(attemptsSeen(w, j), Array.from({ length: maxAttempts }, (_, i) => i + 1), `maxAttempts ${maxAttempts}: each attempt 1..${maxAttempts} ran once and none after`);
    for (const a of attemptsSeen(w, j)) assert.equal(callsOf(w, j, 'outline', a).length, 1, `attempt ${a} ran once (no crash retry for a typed failure)`);
    assert.equal(ended.e.reason, 'attempts-failed');
    assert.equal(ended.e.attempts, maxAttempts);
    assert.equal(ended.e.owner, 'orders');
    assert.equal(ended.e.ownerRef, j.orderId);
    assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 0);
    const st = await w.gen.status(j.jobId);
    assert.equal(st.state, 'ended');
    assert.equal(st.endedReason, 'attempts-failed');
    assert.equal(st.attempt, maxAttempts);
    assert.equal(st.maxAttempts, maxAttempts);
    await assertInvariants(w, j, 'ended', `maxAttempts ${maxAttempts}`);
  }
});

test('p6-f03-12 AC2: a later attempt that passes ends the job delivered, naming the attempt', async () => {
  const w = await world.get('p6-f03-12 AC2 (a failed attempt starts the next)');
  w.script.hooks.push((c) => {
    if (c.step === 'part' && c.attempt <= 2 && c.partRef.kind === 'chapter' && c.partRef.chapter === 1) throw typedFailure();
  });
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 3);
  assert.deepEqual(attemptsSeen(w, j), [1, 2, 3]);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC2 (and ADR 0002 §Queues): an attempt that crashes is run again by the queue at most twice, then counts failed and the next starts', async () => {
  const w = await world.get('p6-f03-12 AC2 (2 crash retries, then the attempt is recorded failed)');
  w.script.hooks.push((c) => {
    if (c.step === 'outline' && c.attempt === 1) throw new Error('simulated crash of the worker');
  });
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded', 60_000);
  assert.equal(callsOf(w, j, 'outline', 1).length, 3, 'attempt 1 runs once and is retried twice by the queue, no more');
  assert.equal(done.e.attempt, 2, 'after the crash retries the attempt counts failed and attempt 2 passes');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC5: generation.attempts and generation.events carry ADR 0002\'s settings', async () => {
  await world.get('p6-f03-12 AC5 (the queues and their ADR 0002 settings)');
  await assertGenerationQueues();
});

test('p6-f03-12 AC5: status(jobId) is exactly the plan\'s shape while running, succeeded and ended, and attempt k starts its counts again (D2)', async () => {
  const w = await world.get('p6-f03-12 AC5 (status(jobId) returns plan §Generation interface\'s shape)');
  const book = await makeBook();
  // attempt 1 fails when it reaches chapter 2; attempt 2 is held at its outline
  w.script.hooks.push((c) => {
    if (c.bookId === book.bookId && c.step === 'part' && c.attempt === 1 && c.partRef.kind === 'chapter' && c.partRef.chapter === 1) throw typedFailure();
  });
  const gate = holdAt(w, 'outline', book.bookId, (c) => c.attempt === 2);
  const j = await startJob(w, { book });

  await waitCall(w, 'attempt 1 to write chapter 2', (c) => c.jobId === j.jobId && c.step === 'part' && c.attempt === 1 && c.partRef.chapter === 1);
  await waitCall(w, 'attempt 2 to be held at its outline', (c) => c.jobId === j.jobId && c.step === 'outline' && c.attempt === 2);
  const second = await w.gen.status(j.jobId);
  assertStatusShape(second, 'status of a running job');
  assert.equal(second.state, 'running');
  assert.equal(second.attempt, 2, 'status shows the attempt that is running');
  assert.equal(second.maxAttempts, 4);
  assert.equal(second.stage, 'contents', 'attempt 2 starts at the contents again (feature-03 D2)');
  assert.deepEqual(second.chapters, { done: 0, total: second.chapters.total }, 'attempt 2 starts its chapter count from 0 (D2)');
  assert.equal(second.images.done, 0);
  assert.equal(second.late, false);
  gate.release();

  // a running job after its outline: the totals are fixed, m = max(T, 1 + chapters) = 5
  const hold = holdAt(w, 'part', book.bookId, (c) => c.attempt === 2 && c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  await waitCall(w, 'attempt 2 to be held at chapter 2', (c) => c.jobId === j.jobId && c.step === 'part' && c.attempt === 2 && c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  const mid = await w.gen.status(j.jobId);
  assertStatusShape(mid, 'status mid-attempt');
  assert.equal(mid.stage, 'chapters');
  assert.equal(mid.chapters.total, 3, 'n is the number of chapters in the outline');
  assert.equal(mid.chapters.done, 1, 'chapter 1 is written, chapter 2 is being written');
  assert.equal(mid.images.total, Math.max(IMAGES, 1 + 3), 'images.total is m = max(T, 1 + chapters), fixed once the outline is written');
  hold.release();

  await waitEvent(w, j.jobId, 'JobSucceeded');
  const done = await w.gen.status(j.jobId);
  assertStatusShape(done, 'status of a succeeded job');
  assert.equal(done.state, 'succeeded');
  assert.equal(done.stage, 'ready');
  assert.deepEqual(done.chapters, { done: 3, total: 3 });
  assert.equal(done.images.done, done.images.total);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-12 AC5: images.total is m = max(T, 1 + chapters), not T alone: T = 2 with 3 chapters gives 4', async () => {
  const w = await world.get('p6-f03-12 AC5 (status images.total = max(T, 1 + chapters) when T is below 1 + chapters)');
  const book = await makeBook();
  const T = 2;
  assert.ok(T < 1 + 3, 'the case needs T below 1 + chapters, so a total of T alone is told apart from m');
  const hold = holdAt(w, 'part', book.bookId, (c) => c.attempt === 1);
  const j = await startJob(w, { book, imageCount: T });
  assert.equal(j.spec.imageCount, T);
  await waitCall(w, 'attempt 1 to be held at its first part, after its outline', (c) => c.jobId === j.jobId && c.step === 'part' && c.attempt === 1);
  const mid = await w.gen.status(j.jobId);
  assertStatusShape(mid, 'status once the outline is written');
  assert.equal(mid.chapters.total, 3, 'n is the number of chapters in the outline');
  assert.equal(mid.images.total, Math.max(T, 1 + 3), `images.total is m = max(T, 1 + chapters) = 4 with T = ${T} and 3 chapters (the cover and every chapter opener at least), not T = ${T}`);
  hold.release();

  await waitEvent(w, j.jobId, 'JobSucceeded');
  const done = await w.gen.status(j.jobId);
  assert.deepEqual(done.images, { done: 4, total: 4 }, 'a succeeded job has made all m = 4 pictures, and the total did not change after the outline');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC5: a failed attempt leaves nothing of it in the library, and status shows "checking" and "making the file" as they happen', async () => {
  const w = await world.get('p6-f03-11 AC5 (a failed attempt leaves nothing in the library; checking and files stages)');
  const book = await makeBook();
  const gate = holdAt(w, 'judge', book.bookId, (c) => c.attempt === 1);
  const j = await startJob(w, { book });
  await waitCall(w, 'attempt 1 to be at the judge', (c) => c.jobId === j.jobId && c.step === 'judge');
  const checking = await w.gen.status(j.jobId);
  assertStatusShape(checking, 'status while checking');
  assert.equal(checking.stage, 'checking', 'the free checks and the judge are the "checking" stage (feature-03 AC1)');
  assert.equal(checking.state, 'running');
  // the checks pass, then the file is made and kept: held at the library's file put, the stage is `files` (VERIFY.md §Settled interfaces 9)
  const putting = deferred();
  const atPut = deferred();
  w.script.beforePut = async () => { atPut.release(); await putting.promise; };
  gate.release();
  await atPut.promise;
  const files = await w.gen.status(j.jobId);
  assertStatusShape(files, 'status while the file is being made');
  assert.equal(files.stage, 'files', '"making the file" is shown while the screen PDF is put in the library (feature-03 AC1)');
  assert.equal(files.state, 'running');
  putting.release();
  await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal((await w.gen.status(j.jobId)).stage, 'ready');
  await assertInvariants(w, j, 'succeeded');

  // a failing attempt: its file and its checks leave nothing; only the passing attempt's version is kept
  await w.reset();
  const other = await makeBook();
  w.script.pages = ({ attempt, ordered }) => (attempt < 3 ? ordered + 9 : ordered);
  const j2 = await startJob(w, { book: other });
  await waitEvent(w, j2.jobId, 'JobSucceeded');
  assert.equal(callsOf(w, j2, 'judge', 1).length + callsOf(w, j2, 'judge', 2).length, 0, 'a render outside N to N+2 never reaches the judge');
  const rows = await db.query('select origin_attempt from library_versions where book_id = $1', [other.bookId]);
  assert.deepEqual(rows.map((r) => Number(r.origin_attempt)), [3], 'only attempt 3 kept a version; attempts 1 and 2 left nothing');
  await assertInvariants(w, j2, 'succeeded');
  await quiesce(w);
});
