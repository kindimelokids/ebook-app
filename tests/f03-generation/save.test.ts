// p6-f03-11 AC2, AC3, AC4 and the save cases of p6-f03-08 AC3: only a book the validator passed is saved, decided under the job's lock.
// The race cases force the order of arrival at the book's row lock (the lock `addVersion`'s locked step and `seal` both take, map rule 6)
// by holding it from a connection of the test's own; Postgres grants a row lock in the order requested.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertInvariants, attemptsSeen, blobs, callsOf, db, eventually, eventsOf, filesIn, holdAt, holdBookLock, keysOf, lazyWorld, library, makeBook, nearPolicy, refuseEvents, sleep, startJob,
  versionsOf, waitCall, waitEvent, waitForLockWaiters, farPolicy, dbNow, AUTHOR,
} from './support.ts';

// The failure cases here retry on the one-second delay `jobs` offers tests (`retryDelaySecondsForTests`), so a crash retry is not a 60 s wait.
const world = lazyWorld({ retryDelaySecondsForTests: 1 });
after(() => world.close());

const totalVersions = async () => Number((await db.query('select count(*)::int as n from library_versions'))[0].n);

test('p6-f03-11 AC2: a rendered attempt is checked by freeChecks, then by judge with each picture\'s standIn mark; a failing part is regenerated with the report\'s reason and checked again', async () => {
  const w = await world.get('p6-f03-11 AC2 (freeChecks, then judge with the standIn marks; regenerate a failing part with the reason)');
  w.script.judge = ({ n }) => (n === 1 ? { fail: [1] } : undefined);
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 1, 'one regeneration of one chapter does not fail the attempt');

  const steps = callsOf(w, j, undefined, 1).map((c) => c.step);
  const first = (s: string) => steps.indexOf(s as never);
  assert.ok(first('render') >= 0 && first('render') < first('free') && first('free') < first('judge'), `attempt 1 renders, then freeChecks, then judge; saw ${steps.join(' ')}`);
  const judge1 = callsOf(w, j, 'judge', 1)[0];
  assert.equal(Object.keys(judge1.marks ?? {}).length, 5, 'judge gets a mark for every picture made (m = max(5, 1 + 3) = 5)');
  assert.ok(Object.values(judge1.marks ?? {}).every((m) => m.standIn === true), 'the placeholder pictures are marked standIn, so the judge does not judge them');

  const chapter2 = callsOf(w, j, 'part', 1).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  assert.equal(chapter2.length, 2, 'the failing chapter is written once more');
  assert.equal(chapter2[0].feedback, undefined);
  assert.match(JSON.stringify(chapter2[1].feedback), /REASON-1-1-1/, 'the regeneration is given the report\'s reason');
  assert.equal(callsOf(w, j, 'part', 1).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter !== 1).length, 2, 'the chapters that passed are not written again');
  assert.equal(callsOf(w, j, 'judge', 1).length, 2, 'the changed book is checked again');
  assert.ok(callsOf(w, j, 'render', 1).length >= 2, 'a changed chapter makes the file again');
  assert.ok(callsOf(w, j, 'free', 1).length >= 2, 'freeChecks runs again on the changed book');

  // the file saved is the file of the book that passed
  const kept = (await versionsOf(j.bookId))[0];
  const stored = await library.version(kept.version_id);
  const lastRender = callsOf(w, j, 'render', 1).at(-1)!;
  assert.equal(new TextDecoder().decode((await blobs.get('library', stored!.files[0].key))!), `not a pdf: ${j.jobId}/1/${lastRender.n}`, 'the screen PDF kept is the last render, of the book that passed');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC2 (feature-04 AC18, AC19): a chapter failing the judge 3 times fails the attempt: written 1 + 2 times, never a 4th', async () => {
  const w = await world.get('p6-f03-11 AC2 (a chapter that fails the judge 3 times fails the attempt)');
  w.script.judge = () => ({ fail: [1] });
  const j = await startJob(w, { policy: await farPolicy(2) });
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'attempts-failed');
  assert.equal(ended.e.attempts, 2);
  for (const a of [1, 2]) {
    assert.equal(callsOf(w, j, 'part', a).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter === 1).length, 3, `attempt ${a}: the failing chapter is written 3 times, 2 of them regenerations`);
    assert.equal(callsOf(w, j, 'judge', a).length, 3, `attempt ${a}: judged after each of the 3 writings`);
  }
  assert.deepEqual(await versionsOf(j.bookId), [], 'a failed attempt keeps nothing in the library (feature-03 AC16)');
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-11 AC2 (feature-04 AC19): a fit change and a judge regeneration of one chapter together are at most 2', async () => {
  const w = await world.get('p6-f03-11 AC2 (a part\'s fit changes and judge regenerations together at most 2)');
  w.script.pages = ({ n, ordered }) => (n === 1 ? ordered + 4 : ordered); // the first render is too long: the attempt asks for shorter chapters
  w.script.judge = () => ({ fail: [1] });
  const j = await startJob(w, { policy: await farPolicy(1) });
  await waitEvent(w, j.jobId, 'JobEnded');
  const chapter = callsOf(w, j, 'part', 1).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  assert.ok(chapter.length <= 3, `chapter 2 was written ${chapter.length} times in one attempt: its first writing and at most 2 regenerations, fit changes included`);
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-11 AC2: a free check that fails on an overflow keeps the attempt from saving; the failing part is regenerated with the failure as feedback and checked again', async () => {
  const w = await world.get('p6-f03-11 AC2 (a free-check failure other than the page count: overflow; regenerate the failing part)');
  w.script.overflows = ({ attempt, n }) => (attempt === 1 && n === 1 ? [{ partRef: { kind: 'chapter', chapter: 1 }, neededPt: 320, boxPt: 200 }] : []);
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 1, 'one regeneration of one part does not fail the attempt');
  const free = callsOf(w, j, 'free', 1);
  assert.ok(free.length >= 2, 'freeChecks runs again on the changed book');
  assert.deepEqual(free[0].report?.failures.map((f) => f.check), ['overflow'], 'the first check found the overflow, and only it');
  assert.equal(free[0].report?.passed, false);
  const chapter2 = callsOf(w, j, 'part', 1).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter === 1);
  assert.equal(chapter2.length, 2, 'the part that failed the check is written once more');
  assert.notEqual(chapter2[1].feedback, undefined, 'the regeneration is given the failure as feedback');
  const steps = callsOf(w, j, undefined, 1).map((c) => c.step);
  assert.ok(steps.indexOf('judge') > steps.indexOf('free', steps.indexOf('free') + 1), `the judge runs only on a book that passed the free checks; saw ${steps.join(' ')}`);
  const stored = await library.version((await versionsOf(j.bookId))[0].version_id);
  const lastRender = callsOf(w, j, 'render', 1).at(-1)!;
  assert.equal(new TextDecoder().decode((await blobs.get('library', stored!.files[0].key))!), `not a pdf: ${j.jobId}/1/${lastRender.n}`, 'the file kept is the one of the book that passed');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC2: a book whose free checks never pass (a part that always overflows) is not saved, whatever the judge says', async () => {
  const w = await world.get('p6-f03-11 AC2 (a book that fails the free checks is never saved)');
  w.script.overflows = () => [{ partRef: { kind: 'chapter', chapter: 0 }, neededPt: 500, boxPt: 100 }];
  const j = await startJob(w, { policy: await farPolicy(2) });
  const ended = await waitEvent(w, j.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'attempts-failed');
  assert.equal(callsOf(w, j, 'judge').length, 0, 'the judge ran on a book that had failed the free checks');
  assert.ok(callsOf(w, j, 'part', 1).filter((c) => c.partRef.kind === 'chapter' && c.partRef.chapter === 0).length <= 3, 'the failing part is regenerated at most twice in an attempt');
  assert.deepEqual(await versionsOf(j.bookId), []);
  await assertInvariants(w, j, 'ended');
});

test('p6-f03-11 AC2: a picture place left without an asset (image-missing) fails the free checks: the attempt does not save, and the next attempt can', async () => {
  const w = await world.get('p6-f03-11 AC2 (a free-check failure other than the page count: image-missing)');
  w.script.image = ({ attempt }) => (attempt === 1 ? 'no-asset' : undefined);
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 2, 'attempt 1 delivered a book with a picture place empty');
  const first = callsOf(w, j, 'free', 1);
  assert.ok(first.length >= 1 && first.every((c) => c.report?.passed === false && c.report.failures.some((f) => f.check === 'image-missing')), 'attempt 1\'s free checks report image-missing');
  assert.equal(callsOf(w, j, 'judge', 1).length, 0, 'the judge ran on a book that had failed the free checks');
  assert.deepEqual((await versionsOf(j.bookId)).map((v) => v.origin_attempt), [2]);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC2 (images, p6-f03-03): a picture the port answers {ok: false} is made again up to 2 times; still failing, the attempt fails and nothing is saved; made on a retry, the attempt goes on', async () => {
  const w = await world.get('p6-f03-11 AC2 (an images.make answer with ok false fails the part)');
  // every picture fails on its first call only: each is made again and the attempt delivers
  w.script.image = ({ n }) => (n === 1 ? 'fail' : undefined);
  const a = await startJob(w);
  const doneA = await waitEvent(w, a.jobId, 'JobSucceeded');
  assert.equal(doneA.e.attempt, 1, 'a picture made on its second try does not fail the attempt');
  assert.ok(callsOf(w, a, 'image', 1).length >= 10, 'every picture was asked for twice (5 pictures)');
  await assertInvariants(w, a, 'succeeded');

  // a picture that always fails: three calls for it, then the attempt fails; no later step runs
  await w.reset();
  w.script.image = () => 'fail';
  const b = await startJob(w, { policy: await farPolicy(2) });
  const ended = await waitEvent(w, b.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'attempts-failed');
  for (const attempt of [1, 2]) {
    const byPlace = new Map<string, number>();
    for (const c of callsOf(w, b, 'image', attempt)) byPlace.set(c.placeRef!, (byPlace.get(c.placeRef!) ?? 0) + 1);
    assert.ok(byPlace.size >= 1 && [...byPlace.values()].every((count) => count <= 3), `attempt ${attempt}: a picture is made at most 3 times (1 + 2 more), got ${JSON.stringify([...byPlace])}`);
    assert.equal(callsOf(w, b, 'render', attempt).length + callsOf(w, b, 'judge', attempt).length, 0, `attempt ${attempt}: no book goes on with a picture missing`);
  }
  assert.deepEqual(await versionsOf(b.bookId), []);
  await assertInvariants(w, b, 'ended');
});

test('p6-f03-11 AC2 (feature-04 AC21): checks that are unavailable never pass: the attempt fails, and a later available one can pass', async () => {
  const w = await world.get('p6-f03-11 AC2 (judge unavailable fails the attempt)');
  w.script.judge = ({ attempt }) => (attempt === 1 ? { unavailable: true } : undefined);
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  assert.equal(done.e.attempt, 2, 'attempt 1, whose checks were unavailable, saved nothing');
  assert.equal((await versionsOf(j.bookId)).length, 1);
  assert.equal((await versionsOf(j.bookId))[0].origin_attempt, 2);
  await assertInvariants(w, j, 'succeeded');

  await w.reset();
  w.script.judge = () => ({ unavailable: true });
  const k = await startJob(w, { policy: await farPolicy(2) });
  const ended = await waitEvent(w, k.jobId, 'JobEnded');
  assert.equal(ended.e.reason, 'attempts-failed');
  await assertInvariants(w, k, 'ended');
});

test('p6-f03-08 AC3 (feature-05 §I, feature-03 AC6): a book outside N to N+2 pages at the fit limit fails its attempt before the judge or the save; N and N+2 pass, N-1 and N+3 fail', async () => {
  const w = await world.get('p6-f03-08 AC3 (a book still outside N to N+2 at the fit limit)');
  const N = 24;
  for (const [pages, passes] of [[N - 1, false], [N, true], [N + 2, true], [N + 3, false], [N + 40, false], [0, false]] as const) {
    await w.reset();
    w.script.pages = () => pages;
    const j = await startJob(w, { policy: await farPolicy(1) });
    if (passes) {
      await waitEvent(w, j.jobId, 'JobSucceeded');
      await assertInvariants(w, j, 'succeeded', `${pages} pages`);
    } else {
      const ended = await waitEvent(w, j.jobId, 'JobEnded');
      assert.equal(ended.e.reason, 'attempts-failed', `${pages} pages`);
      assert.ok(callsOf(w, j, 'render', 1).length <= 6, `${pages} pages: at most 6 fit renders per attempt, got ${callsOf(w, j, 'render', 1).length}`);
      assert.equal(callsOf(w, j, 'judge').length, 0, `${pages} pages: a book outside N to N+2 never reaches the judge`);
      assert.deepEqual(await versionsOf(j.bookId), [], `${pages} pages: nothing is saved`);
      await assertInvariants(w, j, 'ended', `${pages} pages`);
    }
  }
});

test('p6-f03-11 AC3: the save keeps the content (its cover naming the order\'s author), the screen PDF, origin order, the check record of the pass and originRef = job and attempt, and runs in no db.tx of generation\'s own', async () => {
  const w = await world.get('p6-f03-11 AC3 (library.addVersion: content, screen PDF, origin order, check record, originRef)');
  const j = await startJob(w);
  const done = await waitEvent(w, j.jobId, 'JobSucceeded');
  const rows = await versionsOf(j.bookId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].number, 1);
  assert.equal(rows[0].origin_job, j.jobId);
  assert.equal(rows[0].origin_attempt, 1);
  const v = await library.version(rows[0].version_id);
  assert.equal(v!.origin, 'order');
  assert.equal(v!.madeFrom, null);
  assert.equal(v!.checkRecord?.passed, true, 'the version shows that it passed (feature-03 AC7)');
  assert.deepEqual(v!.content.profile, j.spec.profile, 'the version\'s profile is the order\'s');
  assert.equal(j.spec.author, AUTHOR, 'startJob gives the job the order\'s author name');
  assert.equal(v!.content.cover.author, AUTHOR, 'the kept book\'s cover carries jobSpec.author, the order\'s author name (plan §Generation interface; p6-f03-17 AC1)');
  assert.equal(v!.files.length, 1);
  assert.equal(v!.files[0].format, 'screen');
  assert.ok(Date.parse(v!.createdAt) > 0, 'createdAt is the maker\'s date-time');
  assert.equal(done.e.versionId, rows[0].version_id);
  assert.ok(w.puts.length >= 1 && w.puts.every((p) => p.openTx === 0), 'the file was put with no transaction open (map rule 9: addVersion outside any db.tx)');
  assert.ok(w.calls.every((c) => c.openTx === 0), 'a fake writer, picture, render or judge call ran inside a db.tx (map rule 9)');
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC3: a book in Hindi (Devanagari title and chapters) is saved and delivered like an English one', async () => {
  const w = await world.get('p6-f03-11 AC3 (a Hindi book is saved)');
  const j = await startJob(w, { lang: 'hi' });
  await waitEvent(w, j.jobId, 'JobSucceeded');
  const v = await library.version((await versionsOf(j.bookId))[0].version_id);
  assert.equal((v!.content.profile as any).language.code, 'hi');
  assert.match(String(v!.content.cover.title), /\S/);
  await assertInvariants(w, j, 'succeeded');
});

test('p6-f03-11 AC4: the save repeated after a crash returns the version kept with no second file, and a job that succeeded publishes nothing again', async () => {
  const w = await world.get('p6-f03-11 AC4 (the save repeated after a crash: the version kept, no second file)');
  const undo = await refuseEvents(); // the success step cannot publish: it fails after the version was kept
  let armed = true;
  try {
    const j = await startJob(w);
    await eventually('the version to be kept', async () => (await versionsOf(j.bookId)).length === 1, 30_000);
    assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 0, 'the job is not recorded succeeded while its success cannot be published');
    await undo();
    armed = false;
    const done = await waitEvent(w, j.jobId, 'JobSucceeded', 40_000); // the crash retry repeats the save
    const rows = await versionsOf(j.bookId);
    assert.equal(rows.length, 1, 'the repeated save kept a second version');
    assert.equal(done.e.versionId, rows[0].version_id, 'the success names the version the first run kept');
    assert.equal(w.puts.length, 1, 'the repeated save put a second file');
    assert.equal(filesIn(w.blobDir), await totalVersions());
    await sleep(2500);
    assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 1, 'a job no longer running publishes nothing again');
    await assertInvariants(w, j, 'succeeded');
  } finally {
    if (armed) await undo();
  }
});

test('p6-f03-11 AC4 (known-issues-f03 §.f2 round 2 finding 3): a version kept whose success could not be recorded is not followed by a second book', async () => {
  const w = await world.get('p6-f03-11 AC4 (a kept version with no success: no later attempt saves again)');
  const undo = await refuseEvents();
  let armed = true;
  try {
    const j = await startJob(w);
    await eventually('the version to be kept', async () => (await versionsOf(j.bookId)).length === 1, 30_000);
    await sleep(6000); // the 2 crash retries run, the attempt is given up
    assert.deepEqual(attemptsSeen(w, j), [1], 'attempt 2 started for a job whose attempt 1 had kept a version: the second book is paid for again');
    assert.equal((await versionsOf(j.bookId)).length, 1);
    await undo();
    armed = false;
    const done = await waitEvent(w, j.jobId, 'JobSucceeded', 60_000);
    assert.equal(done.e.attempt, 1);
    assert.equal(done.e.versionId, (await versionsOf(j.bookId))[0].version_id);
    await sleep(2000);
    assert.deepEqual(attemptsSeen(w, j), [1], 'a later attempt started once the success could be published');
    assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'a made book got JobEnded');
    await assertInvariants(w, j, 'succeeded');
  } finally {
    if (armed) await undo();
  }
});

test('p6-f03-08 AC3 (plan Risk 3, finding 2): a version kept just before the endAt timer\'s seal: the seal waits behind the save, reads after the lock, answers kept: delivered, one event', async () => {
  const w = await world.get('p6-f03-08 AC3 (a version kept just before the endAt timer\'s seal: delivered)');
  const book = await makeBook();
  const lock = await holdBookLock(w, book.bookId);
  try {
    const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: 1000, endMs: 6000 }) });
    await waitForLockWaiters(1, 'the save\'s locked step, queued first');
    await waitForLockWaiters(2, 'the endAt timer\'s seal, queued behind the save');
    await lock.release();
    const done = await waitEvent(w, j.jobId, 'JobSucceeded');
    await sleep(2000);
    assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'seal missed the version that committed while it waited (a read before the lock): the order is both delivered and refunded');
    assert.equal((await versionsOf(j.bookId)).length, 1);
    assert.equal(done.e.attempt, 1);
    assert.ok((await keysOf(j.jobId)).every((k) => !k.key.endsWith(':ended')));
    assert.ok(Date.now() > j.policy.endAt.getTime() - 1000, 'the scenario reached the end mark');
    await assertInvariants(w, j, 'succeeded');
  } finally {
    await lock.release().catch(() => {});
  }
});

test('p6-f03-08 AC3 (plan Risk 3): the seal first: the save answers sealed, keeps nothing and leaves no file, and the order is refunded (JobEnded deadline)', async () => {
  const w = await world.get('p6-f03-08 AC3 (the seal first: the save answers sealed, refunded)');
  const book = await makeBook();
  const lock = await holdBookLock(w, book.bookId);
  try {
    const gate = holdAt(w, 'judge', book.bookId);
    const j = await startJob(w, { book, policy: await nearPolicy({ lateMs: 1000, endMs: 3500 }) });
    await waitCall(w, 'the attempt to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
    await waitForLockWaiters(1, 'the endAt timer\'s seal, queued first');
    gate.release();
    await waitForLockWaiters(2, 'the save\'s locked step, queued behind the seal');
    await lock.release();
    const ended = await waitEvent(w, j.jobId, 'JobEnded');
    assert.equal(ended.e.reason, 'deadline');
    await eventually('the file the sealed save put to be removed', async () => filesIn(w.blobDir) === (await totalVersions()), 10_000);
    await sleep(1500);
    assert.deepEqual(await versionsOf(j.bookId), [], 'a version was kept after the end was recorded');
    assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 0);
    await assertInvariants(w, j, 'ended');
  } finally {
    await lock.release().catch(() => {});
  }
});

test('p6-f03-08 AC3 (D6): stop during a save: the save first answers succeeded (kept, delivered), the stop first answers stopped (sealed, nothing kept), never both', async () => {
  const w = await world.get('p6-f03-08 AC3 (stop during a save: succeeded or stopped, never both)');
  // (a) the save reaches the book's lock first, stop's seal queues behind it
  const a = await makeBook();
  const lockA = await holdBookLock(w, a.bookId);
  try {
    const j = await startJob(w, { book: a });
    await waitForLockWaiters(1, 'the save\'s locked step');
    const stopping = w.gen.stop(j.jobId);
    await waitForLockWaiters(2, 'stop\'s seal behind the save');
    await lockA.release();
    assert.equal(await stopping, 'succeeded');
    await waitEvent(w, j.jobId, 'JobSucceeded');
    await sleep(1000);
    assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0);
    await assertInvariants(w, j, 'succeeded', 'save first');
  } finally {
    await lockA.release().catch(() => {});
  }

  // (b) stop's seal reaches it first, the save queues behind it
  await w.reset();
  const b = await makeBook();
  const lockB = await holdBookLock(w, b.bookId);
  try {
    const gate = holdAt(w, 'judge', b.bookId);
    const j = await startJob(w, { book: b });
    await waitCall(w, 'the attempt to be held before its save', (c) => c.jobId === j.jobId && c.step === 'judge');
    const stopping = w.gen.stop(j.jobId);
    await waitForLockWaiters(1, 'stop\'s seal');
    gate.release();
    await waitForLockWaiters(2, 'the save behind it');
    await lockB.release();
    assert.equal(await stopping, 'stopped');
    const ended = await waitEvent(w, j.jobId, 'JobEnded');
    assert.equal(ended.e.reason, 'stopped');
    await eventually('the sealed save\'s file to be removed', async () => filesIn(w.blobDir) === (await totalVersions()), 10_000); // only the version of (a) remains
    assert.deepEqual(await versionsOf(j.bookId), []);
    await assertInvariants(w, j, 'ended', 'stop first');
  } finally {
    await lockB.release().catch(() => {});
  }
});

test('p6-f03-08 AC3 (plan Risk 3, case 2): a save step resumed past the end mark returns the kept version, as the end recorded, and nothing is published twice', async () => {
  const w = await world.get('p6-f03-08 AC3 (a save step resumed past the mark: the kept version, as the end recorded)');
  const undo = await refuseEvents(); // the success step cannot publish, so the job is still running when the mark passes
  let armed = true;
  try {
    const j = await startJob(w, { policy: await nearPolicy({ lateMs: 1000, endMs: 4000 }) });
    await eventually('the version to be kept', async () => (await versionsOf(j.bookId)).length === 1, 30_000);
    await sleep(Math.max(0, j.policy.endAt.getTime() - (await dbNow())) + 2500); // the mark has passed; the end cannot be published either
    assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'the end was published although a version was kept before the mark');
    await undo();
    armed = false;
    const done = await waitEvent(w, j.jobId, 'JobSucceeded', 60_000);
    await sleep(2500);
    assert.equal(eventsOf(w, j.jobId, 'JobSucceeded').length, 1);
    assert.equal(eventsOf(w, j.jobId, 'JobEnded').length, 0, 'delivered and refunded: the end disagreed with the kept version');
    assert.equal(done.e.versionId, (await versionsOf(j.bookId))[0].version_id);
    assert.equal(w.puts.length, 1, 'the resumed save put a second file');
    await assertInvariants(w, j, 'succeeded');
  } finally {
    if (armed) await undo();
  }
});
