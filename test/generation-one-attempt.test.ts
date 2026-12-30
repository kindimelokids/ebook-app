// p6-f03-17: an order's book in one attempt. `generation.start` records the job and its attempt 1 in the caller's db.tx and enqueues
// it; the queue's handler runs that one attempt (p6-f03-10's), checks it (the free checks, then the AI judge) and saves a passing book
// in the library, or ends the job with a failure record. The handler and its last step are run as the runner would run them, on fakes
// of the writer, the pictures, the render and the judge, against a real database, library and free checks. No paid call.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, close, query, tx, inTx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import * as validator from '../src/modules/validator/index.ts';
import { createJobs } from '../src/modules/jobs/index.ts';
import { versionTime } from '../src/modules/book-model/index.ts';
import * as generation from '../src/modules/generation/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from './helpers/course-book.ts';

type Json = Record<string, any>;

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-one-attempt-blobs-'));
  blobs.connect(blobs.localFolder(blobDir));
});
after(async () => {
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(blobDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema if exists pgboss cascade');
  await query('drop schema public cascade');
  await query('create schema public');
  await validator.setup();
  await library.setup();
  await generation.setup();
});

const NOW = Date.parse('2026-12-31T20:00:00Z');
const AUTHOR = 'Asha Rao';
const PLACES = [
  { placeRef: 'cover', widthPx: 1800, heightPx: 2400 },
  { placeRef: 'chapter-opener', widthPx: 1800, heightPx: 900 },
  { placeRef: 'section-figure', widthPx: 1200, heightPx: 900 },
];
const POLICY = { maxAttempts: 4, lateAt: new Date(NOW + 30 * 60_000), endAt: new Date(NOW + 24 * 3_600_000) };

type Queue = { owner: string; handler: (payload: any) => Promise<void>; settings: Json };
type Options = {
  chapters?: number;
  /** the writer's failure on a part (by `kind` and `chapter`) */
  writeError?: (ref: Json) => Error | undefined;
  /** a picture that never comes */
  failPlace?: string;
  /** the render's pages, its call n (from 1); N by default */
  pages?: (n: number) => number;
  overflows?: Json[];
  /** an error the render throws at its call n (from 1): a crash */
  renderError?: (n: number) => Error | undefined;
  /** the judge's report for the content it is given, its call n (from 1); every chapter passing, with no kind, by default */
  judge?: (content: Json, n: number) => Json | Promise<Json>;
  /** the job runner; a fake that keeps each queue's handler and settings by default */
  jobs?: unknown;
};

const passingReport = (content: Json, change: (chapter: number) => Json = () => ({})): Json => {
  const chapters = content.body.chapters.map((_: Json, chapter: number) => ({
    partRef: { kind: 'chapter', chapter },
    scores: { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5 },
    kinds: [],
    passed: true,
    reason: 'fine',
    ...change(chapter),
  }));
  return { passed: chapters.every((c: Json) => c.passed), chapters, images: [] };
};

async function world(o: Options = {}) {
  const log: { step: string; inTx: boolean; args?: Json }[] = [];
  const note = (step: string, args?: Json) => log.push({ step, inTx: inTx(), args });
  const writer = {
    async outline() {
      note('outline');
      const e = o.writeError?.({ kind: 'outline' });
      if (e) throw e;
      return outlineAnswer('en', o.chapters ?? 2);
    },
    async writePart(_spec: Json, ref: Json) {
      note('part', { ref });
      const e = o.writeError?.(ref);
      if (e) throw e;
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 120 };
      return { part: chapterAnswer('en', ref.chapter), words: 1500 };
    },
  };
  let assets = 0;
  const images = {
    async styleGuide(bookId: string, presetId?: string | null) {
      return { guideId: `guide-${bookId}`, bookId, presetId: presetId ?? 'default', model: 'placeholder-1' };
    },
    async make(_guide: Json, request: Json) {
      note('image', { placeRef: request.placeRef });
      if (request.placeRef === o.failPlace) return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: 'test: no picture' } };
      const assetId = `asset-${++assets}`;
      return { ok: true, assetId, bytes: new TextEncoder().encode(assetId), standIn: request.placeRef !== 'cover' };
    },
  };
  let renders = 0;
  const render = async (content: Json) => {
    const n = ++renders;
    note('render');
    const e = o.renderError?.(n);
    if (e) throw e;
    return { bytes: new TextEncoder().encode(`%PDF render ${n}`), pages: o.pages ? o.pages(n) : content.profile.pagesOrdered, overflows: o.overflows ?? [] };
  };
  let judged = 0;
  const judge = async (content: Json, parts: unknown, costRef: Json, marks: Json) => {
    const n = ++judged;
    note('judge', { parts, costRef, marks });
    return o.judge ? o.judge(content, n) : passingReport(content);
  };
  const freeChecks: typeof validator.freeChecks = async (content, pageCounts, overflows, ctx) => {
    note('freeChecks', { pageCounts, overflows, ctx });
    return validator.freeChecks(content, pageCounts, overflows, ctx);
  };
  const queues = new Map<string, Queue>();
  const enqueued: { name: string; payload: Json; options?: Json; inTx: boolean }[] = [];
  const jobs = {
    async defineQueue(name: string, owner: string, handler: Queue['handler'], settings: Json) {
      queues.set(name, { owner, handler, settings });
    },
    async enqueue(name: string, payload: Json, options?: Json) {
      enqueued.push({ name, payload, options, inTx: inTx() });
    },
  };
  const gen = await generation.createGeneration({
    now: () => NOW,
    jobs: o.jobs ?? jobs,
    writer,
    images,
    layout: { imagePlaces: () => structuredClone(PLACES) },
    render,
    validator: { judge },
    freeChecks,
  } as unknown as generation.GenerationDeps);
  const spec = (change: Json = {}): Json => ({
    owner: 'orders',
    ownerRef: 'order-1',
    userId: 'user-1',
    profile: { ...profileOf('en'), pagesOrdered: 24 },
    imageCount: 3,
    chapterCap: 7,
    presetId: null,
    author: AUTHOR,
    ...change,
  });
  /** A book being made and its job, started in one db.tx as `orders` does. */
  const startJob = async (change: Json = {}, policy: Json = POLICY): Promise<{ jobId: string; bookId: string }> =>
    tx(async () => {
      const s = spec(change);
      const bookId = await library.createBook(s.userId, s.profile);
      const jobId = await gen.start({ ...s, bookId } as generation.JobSpec, policy as generation.Policy);
      return { jobId, bookId };
    });
  const queue = () => queues.get('generation.attempts')!;
  /** The entry `start` enqueued for `jobId`, as the runner hands it to the handler. */
  const entry = (jobId: string) => enqueued.find((e) => e.payload.jobId === jobId)!.payload;
  const run = (jobId: string) => queue().handler(structuredClone(entry(jobId)));
  const giveUp = (jobId: string) => queue().settings.giveUp(structuredClone(entry(jobId)));
  const of = (step: string) => log.filter((l) => l.step === step);
  return { gen, log, of, enqueued, queues, queue, spec, startJob, run, giveUp };
}

const versions = async (bookId: string) => query('select version_id, origin, origin_job, origin_attempt, created_at from library_versions where book_id = $1', [bookId]);
const libraryFiles = (): string[] => (existsSync(join(blobDir, 'library')) ? readdirSync(join(blobDir, 'library'), { recursive: true }).map(String) : []);
const jobRow = async (jobId: string) => (await query('select * from generation_jobs where job_id = $1', [jobId]))[0];
const count = async (table: string) => Number((await query(`select count(*)::int as n from ${table}`))[0].n);
const blank = (s: Json | null) => (s?.failure ? { ...s, failure: { ...s.failure, reason: '' } } : s);

/** Ends `jobId`'s one attempt on fakes, and answers its status. */
async function ended(o: Options) {
  const w = await world(o);
  const { jobId, bookId } = await w.startJob();
  const filesBefore = libraryFiles().length;
  await w.run(jobId);
  return { w, jobId, bookId, status: await w.gen.status(jobId), filesBefore };
}

// ---- AC1 ------------------------------------------------------------------------------------------------------------------------

test('AC1: start in the caller\'s db.tx records the job and its attempt 1 and enqueues it on generation.attempts only if that commits', async () => {
  const jobs = createJobs({ now: () => NOW, role: 'web' });
  const w = await world({ jobs });
  const gen = w.gen;
  await jobs.start();
  try {
    const spec = w.spec();
    await assert.rejects(
      tx(async () => {
        const bookId = await library.createBook(spec.userId, spec.profile);
        await gen.start({ ...spec, bookId } as generation.JobSpec, POLICY);
        throw new Error('the caller rolls back');
      }),
      /rolls back/,
    );
    assert.equal(await count('generation_jobs'), 0);
    assert.equal(await count('generation_attempts'), 0);
    assert.equal(Number((await query(`select count(*)::int as n from pgboss.job where name = 'generation.attempts'`))[0].n), 0, 'enqueued though the caller rolled back');

    const jobId = await tx(async () => gen.start({ ...spec, bookId: await library.createBook(spec.userId, spec.profile) } as generation.JobSpec, POLICY));
    assert.equal(await count('generation_jobs'), 1);
    assert.deepEqual(await query('select job_id::text, attempt, stage from generation_attempts'), [{ job_id: jobId, attempt: 1, stage: 'contents' }]);
    const queued = await query(`select data from pgboss.job where name = 'generation.attempts'`);
    assert.deepEqual(queued.map((r) => r.data), [{ jobId, attempt: 1 }], 'one entry, carrying ids only');
  } finally {
    await jobs.stop();
  }
});

test('AC1: start refuses, recording and enqueueing nothing, a missing or invalid time, lateAt >= endAt, maxAttempts < 1, and a missing or blank author', async () => {
  const w = await world();
  const at = (ms: number) => new Date(NOW + ms);
  const refusals: [string, Json, Json][] = [
    ['no lateAt', {}, { ...POLICY, lateAt: undefined }],
    ['no endAt', {}, { ...POLICY, endAt: undefined }],
    ['an invalid lateAt', {}, { ...POLICY, lateAt: new Date('not a time') }],
    ['an endAt not a Date', {}, { ...POLICY, endAt: NOW + 1000 }],
    ['lateAt equal to endAt', {}, { ...POLICY, lateAt: at(1000), endAt: at(1000) }],
    ['lateAt after endAt', {}, { ...POLICY, lateAt: at(2000), endAt: at(1000) }],
    ['maxAttempts 0', {}, { ...POLICY, maxAttempts: 0 }],
    ['maxAttempts not a whole number', {}, { ...POLICY, maxAttempts: 1.5 }],
    ['no policy at all', {}, null as unknown as Json],
    ['no author', { author: undefined }, POLICY],
    ['an empty author', { author: '' }, POLICY],
    ['a blank author', { author: ' \t ' }, POLICY],
  ];
  for (const [what, change, policy] of refusals) {
    await assert.rejects(w.startJob(change, policy), Error, what);
  }
  assert.equal(await count('generation_jobs'), 0);
  assert.equal(await count('generation_attempts'), 0);
  assert.equal(await count('library_books'), 0, 'the caller\'s db.tx rolled back with the refusal');
  assert.equal(w.enqueued.length, 0);
});

test('AC1: the worker runs that one attempt and no second, whatever maxAttempts says; lateAt and endAt are kept and nothing acts on them', async () => {
  const w = await world({ failPlace: 'chapter-opener:1' });
  const policy = { maxAttempts: 4, lateAt: new Date(NOW + 1_000), endAt: new Date(NOW + 2_000) };
  const { jobId } = await w.startJob({}, policy);
  assert.deepEqual(
    w.enqueued.map((e) => [e.name, e.payload, e.options, e.inTx]),
    [['generation.attempts', { jobId, attempt: 1 }, { key: `generation:${jobId}:attempt:1` }, true]],
    'attempt 1 only, in the caller\'s db.tx, under a key of its own',
  );
  await w.run(jobId);
  await w.run(jobId);
  assert.equal(w.enqueued.length, 1, 'no second attempt was enqueued, nor any timer');
  assert.deepEqual((await query('select attempt from generation_attempts where job_id = $1', [jobId])).map((r) => r.attempt), [1]);
  const row = await jobRow(jobId);
  assert.equal(row.max_attempts, 4);
  assert.equal(new Date(row.late_at as Date).getTime(), policy.lateAt.getTime());
  assert.equal(new Date(row.end_at as Date).getTime(), policy.endAt.getTime());
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'ended');
  assert.equal(s?.maxAttempts, 4);
  assert.equal(s?.late, false, 'lateAt passed long ago by the clock, and nothing acts on it');
});

test('AC1: the attempt puts the order\'s author on the cover: the kept version\'s cover.author is jobSpec.author', async () => {
  const w = await world();
  const { jobId, bookId } = await w.startJob({ author: 'Meera K. Iyer' });
  await w.run(jobId);
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'succeeded');
  const kept = await library.version(s!.versionId!);
  assert.equal(kept?.bookId, bookId);
  assert.equal(kept?.content.cover.author, 'Meera K. Iyer');
  assert.equal(w.of('render').length, 1, 'the book rendered was the one kept');
});

// ---- AC2 ------------------------------------------------------------------------------------------------------------------------

test('AC2: a rendered attempt runs the free checks (createdAt the version time), then the judge (with each picture\'s standIn mark), outside any db.tx', async () => {
  const w = await world({ chapters: 2 });
  const { jobId, bookId } = await w.startJob();
  await w.run(jobId);
  const steps = w.log.map((l) => l.step).filter((s) => ['render', 'freeChecks', 'judge'].includes(s));
  assert.deepEqual(steps, ['render', 'freeChecks', 'judge']);
  const [checks] = w.of('freeChecks');
  assert.equal(checks.args!.ctx.createdAt, versionTime(NOW));
  assert.deepEqual(checks.args!.ctx.costRef, { bookId, jobId, attempt: 1 });
  assert.deepEqual(checks.args!.pageCounts, { screen: 24 });
  const [judged] = w.of('judge');
  assert.deepEqual(judged.args!.costRef, { bookId, jobId, attempt: 1 });
  assert.equal(judged.args!.parts, undefined, 'every chapter is judged');
  assert.deepEqual(judged.args!.marks, {
    cover: { standIn: false },
    'chapter-opener:1': { standIn: true },
    'chapter-opener:2': { standIn: true },
  });
  for (const l of w.log) assert.equal(l.inTx, false, `${l.step} ran inside a db.tx`);
});

test('AC2: a passing book is kept by library.addVersion (origin order, its check record, originRef job and attempt, the same createdAt), and the job is marked succeeded with it', async () => {
  const w = await world();
  const { jobId, bookId } = await w.startJob();
  await w.run(jobId);
  const [v] = await versions(bookId);
  assert.deepEqual({ ...v, version_id: '' }, { version_id: '', origin: 'order', origin_job: jobId, origin_attempt: 1, created_at: versionTime(NOW) });
  const kept = await library.version(String(v.version_id));
  assert.equal(kept?.checkRecord?.passed, true);
  assert.equal((kept?.checkRecord as Json).freeChecks.passed, true);
  assert.equal((kept?.checkRecord as Json).judge.passed, true);
  assert.equal(kept?.files.length, 1);
  assert.deepEqual(await w.gen.status(jobId), {
    state: 'succeeded',
    attempt: 1,
    maxAttempts: 4,
    stage: 'ready',
    chapters: { done: 2, total: 2 },
    images: { done: 3, total: 3 },
    late: false,
    versionId: String(v.version_id),
  });
  assert.equal((await jobRow(jobId)).version_id, String(v.version_id));
});

test('AC2: status is null for a job nobody started', async () => {
  const w = await world();
  assert.equal(await w.gen.status('00000000-0000-4000-8000-000000000000'), null);
});

// ---- AC3 ------------------------------------------------------------------------------------------------------------------------

async function assertEndedWith(o: Options, failure: Json) {
  const { w, jobId, bookId, status, filesBefore } = await ended(o);
  assert.deepEqual(await versions(bookId), [], 'a version of a failed attempt is in the library');
  assert.equal(libraryFiles().length, filesBefore, 'a file of a failed attempt is in the library');
  assert.equal(status?.state, 'ended');
  assert.equal(status?.endedReason, 'attempts-failed');
  assert.equal(status?.versionId, undefined);
  assert.deepEqual({ ...status!.failure, reason: '' }, { ...failure, reason: '' });
  assert.ok(status!.failure!.reason.length > 0, 'the failure says why');
  return { w, jobId, status };
}

test('AC3: a writer that fails ends the job, attempts-failed, naming the stage and the part; nothing is in the library', async () => {
  const { WriterError } = await import('../src/modules/writer/index.ts');
  const { status } = await assertEndedWith(
    { writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 1 ? new WriterError('invalid-answer', 'test: the answer did not fit the schema') : undefined) },
    { stage: 'chapters', kind: 'writer', partRef: { kind: 'chapter', chapter: 1 }, reason: '' },
  );
  assert.deepEqual(blank(status), {
    state: 'ended',
    attempt: 1,
    maxAttempts: 4,
    stage: 'chapters',
    chapters: { done: 1, total: 2 },
    images: { done: 0, total: 3 },
    late: false,
    endedReason: 'attempts-failed',
    failure: { stage: 'chapters', kind: 'writer', partRef: { kind: 'chapter', chapter: 1 }, reason: '' },
  });
});

test('AC3: a picture still failing after its retries ends the job, naming the place', async () => {
  await assertEndedWith({ failPlace: 'chapter-opener:2' }, { stage: 'images', kind: 'picture', placeRef: 'chapter-opener:2', reason: '' });
});

test('AC3: a book outside N to N+2 at the fit limit ends the job as a page-fit failure', async () => {
  await assertEndedWith({ pages: () => 60 }, { stage: 'checking', kind: 'page-fit', reason: '' });
});

test('AC3: a free check that fails ends the job, naming the check and the part; the report\'s failures are kept', async () => {
  const overflow = { partRef: { kind: 'chapter', chapter: 1 }, neededPt: 120, boxPt: 80 };
  const { status, w } = await assertEndedWith(
    { overflows: [overflow] },
    { stage: 'checking', kind: 'check', check: 'overflow', partRef: { kind: 'chapter', chapter: 1 }, failures: [{ partRef: { kind: 'chapter', chapter: 1 }, check: 'overflow', detail: { neededPt: 120, boxPt: 80 } }], reason: '' },
  );
  assert.equal(w.of('judge').length, 0, 'the judge is not paid for once a free check failed');
  assert.equal(status?.stage, 'checking');
});

test('AC3: a chapter the judge fails ends the job, naming the judge and the chapter', async () => {
  await assertEndedWith(
    { judge: (content) => passingReport(content, (chapter) => (chapter === 1 ? { passed: false, scores: { simplicity: 2, accuracy: 5, repetition: 5, topicFit: 5 }, reason: 'too hard' } : {})) },
    { stage: 'checking', kind: 'check', check: 'judge', partRef: { kind: 'chapter', chapter: 1 }, reason: '' },
  );
});

test('AC3: a judge that is unavailable ends the job: the checks did not pass', async () => {
  const { status } = await assertEndedWith(
    { judge: () => ({ passed: false, unavailable: true, reason: 'the text AI timed out', chapters: [], images: [] }) },
    { stage: 'checking', kind: 'check', check: 'judge', reason: '' },
  );
  assert.match(status!.failure!.reason, /unavailable|could not/i);
  assert.match(status!.failure!.reason, /timed out/);
});

test('AC3: the last crash retry used, the last step ends the job with a crash failure at the stage reached', async () => {
  const w = await world({ renderError: () => new Error('the engine was killed') });
  const { jobId, bookId } = await w.startJob();
  for (let run = 0; run < 3; run++) await assert.rejects(w.run(jobId), /engine was killed/, 'a crash is thrown, for the queue to run the attempt again');
  assert.equal((await w.gen.status(jobId))?.state, 'running');
  await w.giveUp(jobId);
  const s = await w.gen.status(jobId);
  assert.deepEqual(blank(s), {
    state: 'ended',
    attempt: 1,
    maxAttempts: 4,
    stage: 'checking',
    chapters: { done: 2, total: 2 },
    images: { done: 3, total: 3 },
    late: false,
    endedReason: 'attempts-failed',
    failure: { stage: 'checking', kind: 'crash', reason: '' },
  });
  assert.match(s!.failure!.reason, /crash retries/);
  assert.deepEqual(await versions(bookId), []);
});

test('AC3: a first run still going when the runner gave up (the Mac slept) passes its checks later: its save keeps nothing, and the job stays ended', async () => {
  let wake: () => void = () => {};
  const asleep = new Promise<void>((resolve) => (wake = resolve));
  const w = await world({
    judge: async (content, n) => {
      if (n === 1) {
        await asleep;
        return passingReport(content);
      }
      throw new Error('the worker died while judging');
    },
  });
  const { jobId, bookId } = await w.startJob();
  const files = libraryFiles().length;
  const first = w.run(jobId);
  while (w.of('judge').length < 1) await new Promise((r) => setTimeout(r, 10));
  for (let run = 0; run < 3; run++) await assert.rejects(w.run(jobId), /died while judging/);
  await w.giveUp(jobId);
  assert.equal((await w.gen.status(jobId))?.state, 'ended');
  wake();
  await first;
  assert.deepEqual(await versions(bookId), [], 'a version was kept after the job ended');
  assert.equal(libraryFiles().length, files, 'its file was left in the library');
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'ended');
  assert.equal(s?.failure?.kind, 'crash');
});

// ---- AC4 ------------------------------------------------------------------------------------------------------------------------

test('AC4: createGeneration defines generation.attempts with ADR 0002\'s settings: 2 crash retries, no delay, expiry 3,600 s, 2 at once, giveUp', async () => {
  const w = await world();
  assert.deepEqual([...w.queues.keys()], ['generation.attempts'], 'no timer or event queue in one-attempt generation');
  const q = w.queue();
  assert.equal(q.owner, 'generation');
  const { giveUp, ...settings } = q.settings;
  assert.deepEqual(settings, { retryLimit: 2, retryDelaySeconds: 0, expireSeconds: 3600, concurrency: 2 });
  assert.equal(typeof giveUp, 'function');
});

test('AC4: a crash retry resumes the same attempt: the steps it finished are not run again', async () => {
  const w = await world({ renderError: (n) => (n === 1 ? new Error('the worker died mid-render') : undefined) });
  const { jobId, bookId } = await w.startJob();
  await assert.rejects(w.run(jobId), /worker died/);
  await w.run(jobId);
  assert.equal(w.of('outline').length, 1);
  assert.equal(w.of('part').length, 3, 'two chapters and the back cover, once each');
  assert.equal(w.of('image').length, 3);
  assert.equal((await w.gen.status(jobId))?.state, 'succeeded');
  assert.equal((await versions(bookId)).length, 1);
});

/** Makes the first update that marks a job succeeded fail, as a worker dying between the save and the mark would. */
async function crashAtTheFirstMark() {
  await query('create sequence mark_tries');
  await query(`create function crash_at_first_mark() returns trigger language plpgsql as $$
    begin if nextval('mark_tries') = 1 then raise exception 'the worker died after the save'; end if; return new; end $$`);
  await query(`create trigger crash_at_first_mark before update on generation_jobs for each row when (new.state = 'succeeded') execute function crash_at_first_mark()`);
}

test('AC4: a crash after the version commits and before the job is marked: the last step finds the version kept under the attempt and marks the job succeeded with it', async () => {
  await crashAtTheFirstMark();
  const w = await world();
  const { jobId, bookId } = await w.startJob();
  await assert.rejects(w.run(jobId), /died after the save/);
  const [v] = await versions(bookId);
  assert.ok(v, 'the version committed before the crash');
  assert.equal((await w.gen.status(jobId))?.state, 'running');
  await w.giveUp(jobId);
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'succeeded', 'the job ended failed with a version kept');
  assert.equal(s?.versionId, String(v.version_id));
  assert.equal(s?.failure, undefined);
  assert.equal((await versions(bookId)).length, 1);
});

test('AC4: a crash after the version commits: the retry finds the version kept under the attempt, keeps no second, and marks the job succeeded', async () => {
  await crashAtTheFirstMark();
  const w = await world();
  const { jobId, bookId } = await w.startJob();
  await assert.rejects(w.run(jobId), /died after the save/);
  const files = libraryFiles().length;
  await w.run(jobId);
  const all = await versions(bookId);
  assert.equal(all.length, 1);
  assert.equal(libraryFiles().length, files, 'the retry put a second file');
  assert.equal((await w.gen.status(jobId))?.versionId, String(all[0].version_id));
  assert.equal(w.of('judge').length, 1, 'the checks are not run (nor paid for) again');
});

test('AC4: two runs of the same attempt at once record one outcome and keep one version', async () => {
  const w = await world();
  const { jobId, bookId } = await w.startJob();
  await Promise.all([w.run(jobId), w.run(jobId)]);
  const all = await versions(bookId);
  assert.equal(all.length, 1);
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'succeeded');
  assert.equal(s?.versionId, String(all[0].version_id));
  await w.giveUp(jobId);
  assert.equal((await w.gen.status(jobId))?.state, 'succeeded', 'a last step after the outcome changes nothing');
});

test('AC4: a job already ended is not run again: its handler does nothing', async () => {
  const w = await world({ failPlace: 'cover' });
  const { jobId } = await w.startJob();
  await w.run(jobId);
  const images = w.of('image').length;
  await w.run(jobId);
  assert.equal(w.of('image').length, images);
  assert.equal((await w.gen.status(jobId))?.state, 'ended');
});

// ---- AC5 ------------------------------------------------------------------------------------------------------------------------

for (const kind of ['medical', 'legal', 'financial']) {
  test(`AC5: a judge report naming ${kind} for any chapter fails the attempt: books on those topics are not offered yet; nothing is kept`, async () => {
    const { status } = await assertEndedWith(
      { judge: (content) => passingReport(content, (chapter) => (chapter === 1 ? { kinds: [kind] } : {})) },
      { stage: 'checking', kind: 'check', check: 'sensitive', partRef: { kind: 'chapter', chapter: 1 }, reason: '' },
    );
    assert.match(status!.failure!.reason, /not offered yet/);
    assert.match(status!.failure!.reason, new RegExp(kind));
  });
}

// ---- p6-f03-17.m1-gathered ------------------------------------------------------------------------------------------------------

const lineBreaks: [string, string][] = [
  ['LF', 'Asha\nRao'],
  ['CR', 'Asha\rRao'],
  ['VT', 'Asha\u000bRao'],
  ['FF', 'Asha\u000cRao'],
  ['NEL', 'Asha\u0085Rao'],
  ['U+2028', 'Asha\u2028Rao'],
  ['U+2029', 'Asha\u2029Rao'],
];
for (const [what, author] of lineBreaks) {
  test(`m1 AC1: start refuses, recording and enqueueing nothing, an author with a ${what} line break, which the book schema refuses`, async () => {
    const w = await world();
    await assert.rejects(w.startJob({ author }), /author/);
    assert.equal(await count('generation_jobs'), 0);
    assert.equal(await count('generation_attempts'), 0);
    assert.equal(w.enqueued.length, 0);
  });
}

/** Makes every update that ends a job fail, as a database blip in `end` would. */
async function blockEnd() {
  await query("create function block_end() returns trigger language plpgsql as $$ begin raise exception 'test: end crashed'; end $$");
  await query("create trigger block_end before update on generation_jobs for each row when (new.state = 'ended') execute function block_end()");
}
const allowEnd = () => query('drop trigger block_end on generation_jobs');

test('m1 AC2: end crashing on every run: the last step still names the check that failed, not a crash', async () => {
  const overflow = { partRef: { kind: 'chapter', chapter: 1 }, neededPt: 120, boxPt: 80 };
  const w = await world({ overflows: [overflow] });
  const { jobId } = await w.startJob();
  await blockEnd();
  for (let n = 0; n < 3; n++) {
    await assert.rejects(w.run(jobId), /end crashed/);
    const running = await w.gen.status(jobId);
    assert.equal(running?.state, 'running');
    assert.equal(running?.failure, undefined, 'a failure shown while the job still runs');
  }
  const [recorded] = await query('select failure from generation_attempts where job_id = $1', [jobId]);
  assert.equal((recorded.failure as Json).check, 'overflow', 'the attempt kept its check failure before end ran');
  await allowEnd();
  await w.giveUp(jobId);
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'ended');
  assert.equal(s?.failure?.kind, 'check');
  assert.equal(s?.failure?.check, 'overflow');
  assert.match(s!.failure!.reason, /overflow/);
});

test('m1 AC2: a save the library refused is kept on the attempt before the job ends, so a crashing end still gives the save failure', async () => {
  const w = await world();
  const { jobId, bookId } = await w.startJob();
  await query('update library_books set disclaimer_rev = 1 where book_id = $1', [bookId]);
  await blockEnd();
  await assert.rejects(w.run(jobId), /end crashed/);
  const [recorded] = await query('select failure from generation_attempts where job_id = $1', [jobId]);
  assert.equal((recorded.failure as Json).kind, 'save', 'the attempt kept the save failure before end ran');
  await allowEnd();
  await w.giveUp(jobId);
  const s = await w.gen.status(jobId);
  assert.equal(s?.state, 'ended');
  assert.equal(s?.failure?.kind, 'save');
  assert.match(s!.failure!.reason, /disclaimer/);
});

test('m1 AC3: status shows the failure only once the job has ended, and none for a job that succeeded', async () => {
  const w = await world({ failPlace: 'cover' });
  const { jobId } = await w.startJob();
  await blockEnd();
  await assert.rejects(w.run(jobId), /end crashed/);
  const running = await w.gen.status(jobId);
  assert.equal(running?.state, 'running');
  assert.equal(running?.failure, undefined, 'the attempt has failed, but the job has not ended');
  await allowEnd();
  await w.giveUp(jobId);
  const done = await w.gen.status(jobId);
  assert.equal(done?.state, 'ended');
  assert.equal(done?.failure?.kind, 'picture');
  const ok = await ended({});
  assert.equal(ok.status?.state, 'succeeded');
  assert.equal(ok.status?.failure, undefined);
});

test('m1 AC5: eraseUser removes every job, attempt and step of the user, and no row holds their id, author or content; another user\'s jobs stay', async () => {
  const w = await world();
  const mine = await w.startJob({ author: 'Erase Me Author', userId: 'user-erase', ownerRef: 'order-erase' });
  const mine2 = await w.startJob({ author: 'Erase Me Author', userId: 'user-erase', ownerRef: 'order-erase-2' });
  const other = await w.startJob({ author: 'Keep Me Author', userId: 'user-keep', ownerRef: 'order-keep' });
  for (const j of [mine, mine2, other]) await w.run(j.jobId);
  const tables = ['generation_jobs', 'generation_attempts', 'generation_steps'];
  assert.ok((await count('generation_steps')) > 0);
  const keptRows = async (jobId: string) =>
    Number(
      (
        await query(
          'select (select count(*) from generation_jobs where job_id = $1) + (select count(*) from generation_attempts where job_id = $1) + (select count(*) from generation_steps where job_id = $1) as n',
          [jobId],
        )
      )[0].n,
    );
  const keptBefore = await keptRows(other.jobId);
  assert.ok(keptBefore > 2);

  const erased = [mine.jobId, mine2.jobId];
  const erasedBooks = [mine.bookId, mine2.bookId];
  const rowsOf = async (table: string) => Number((await query(`select count(*)::int as n from ${table} where job_id = any($1::uuid[])`, [erased]))[0].n);
  for (const t of ['generation_jobs', 'generation_attempts', 'generation_steps']) assert.ok((await rowsOf(t)) >= 2, `${t}: the erased jobs have rows before the erase`);

  await generation.eraseUser('user-erase', erasedBooks);

  for (const t of ['generation_jobs', 'generation_attempts', 'generation_steps']) assert.equal(await rowsOf(t), 0, `${t} still holds a row of an erased job`);
  assert.equal(Number((await query('select count(*)::int as n from generation_jobs where user_id = $1 or book_id = any($2::text[])', ['user-erase', erasedBooks]))[0].n), 0);
  assert.equal(Number((await query('select count(*)::int as n from generation_attempts where job_id not in (select job_id from generation_jobs)'))[0].n), 0, 'an attempt outlived its job');
  assert.equal(Number((await query('select count(*)::int as n from generation_steps where job_id not in (select job_id from generation_jobs)'))[0].n), 0, 'a step outlived its job');
  for (const bookId of erasedBooks) {
    for (const t of ['generation_attempts', 'generation_steps']) {
      const left = await query(`select 1 from ${t} t where t.job_id in (select job_id from generation_jobs where book_id = $1) or to_jsonb(t)::text like '%' || $1 || '%'`, [bookId]);
      assert.equal(left.length, 0, `${t} still names the erased book ${bookId}`);
    }
  }

  for (const t of tables) {
    const rows = await query(`select to_jsonb(t)::text as row from ${t} t`);
    for (const r of rows) assert.doesNotMatch(String(r.row), /user-erase|Erase Me Author|order-erase/, `${t} still holds the user's data`);
  }
  assert.deepEqual(await query('select job_id::text from generation_jobs where job_id = any($1::uuid[])', [[mine.jobId, mine2.jobId]]), []);
  assert.equal(await count('generation_jobs'), 1);
  assert.equal(await keptRows(other.jobId), keptBefore, "another user's job changed");
  assert.equal(await w.gen.status(mine.jobId), null);
  assert.equal((await w.gen.status(other.jobId))?.state, 'succeeded');
  await generation.eraseUser('user-erase', []);
  assert.equal(await keptRows(other.jobId), keptBefore);
});

test('m1 AC8: a verdict that names one chapter twice cannot take its regenerations below none: the attempt still fails', async () => {
  let calls = 0;
  const twice = (content: Json): Json => {
    if (++calls > 12) throw new Error('test: the rewrite loop did not stop');
    const failing = { passed: false, reason: 'too hard', scores: { simplicity: 2, accuracy: 5, repetition: 5, topicFit: 5 } };
    const report = passingReport(content, (chapter) => (chapter === 0 ? failing : {}));
    // The first verdict names chapter 1 once (one regeneration left), the later ones twice: a bound of exactly 0 is stepped over
    return calls === 1 ? report : { ...report, chapters: [report.chapters[0], report.chapters[0], ...report.chapters.slice(1)] };
  };
  const { status } = await ended({ judge: twice });
  assert.equal(status?.state, 'ended');
  assert.equal(status?.failure?.kind, 'check');
  assert.equal(status?.failure?.check, 'judge');
});
