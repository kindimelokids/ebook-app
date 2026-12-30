// p6-f03-17b: a part of an order's book that fails a free check or the AI judge is written again, rendered and checked again, within
// the 2 regenerations a part has in an attempt, its fit changes among them (feature-04 AC18, AC19); a part still failing after them
// fails the attempt as p6-f03-17 AC3 does. A judged sensitive kind and checks that cannot run are never rewritten. The queue's handler
// runs as the runner would run it, on fakes of the writer, the pictures, the render and the judge, against a real database, library and
// free checks (a test may answer the free checks itself). No paid call.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, close, query, tx, inTx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import * as validator from '../src/modules/validator/index.ts';
import * as generation from '../src/modules/generation/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from './helpers/course-book.ts';

type Json = Record<string, any>;

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-rewrite-blobs-'));
  blobs.connect(blobs.localFolder(blobDir));
});
after(async () => {
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(blobDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await validator.setup();
  await library.setup();
  await generation.setup();
});

const NOW = Date.parse('2026-12-31T20:00:00Z');
const PLACES = [
  { placeRef: 'cover', widthPx: 1800, heightPx: 2400 },
  { placeRef: 'chapter-opener', widthPx: 1800, heightPx: 900 },
  { placeRef: 'section-figure', widthPx: 1200, heightPx: 900 },
];
const POLICY = { maxAttempts: 4, lateAt: new Date(NOW + 30 * 60_000), endAt: new Date(NOW + 24 * 3_600_000) };
const CH0 = { kind: 'chapter', chapter: 0 };
const CH1 = { kind: 'chapter', chapter: 1 };
const BACK = { kind: 'back-cover' };

type Options = {
  /** the render's pages at its call n (from 1); N by default */
  pages?: (n: number) => number;
  /** an error the render throws at its call n (from 1): a crash */
  renderError?: (n: number) => Error | undefined;
  /** the free checks' report at their call n (from 1); the real free checks when it answers undefined */
  free?: (n: number) => Json | undefined;
  /** the judge's report for the content at its call n (from 1); every chapter passing by default */
  judge?: (content: Json, n: number) => Json;
  /** called as the writer writes a part, with how many times that part was written before */
  onWrite?: (ref: Json, before: number) => Promise<void>;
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
const failing = (reason: string): Json => ({ passed: false, scores: { simplicity: 2, accuracy: 5, repetition: 5, topicFit: 5 }, reason });
/** A judge that fails `chapter` at its first `times` calls, and passes everything after. */
const judgeFails = (chapter: number, times: number) => (content: Json, n: number) =>
  passingReport(content, (c) => (c === chapter && n <= times ? failing(`too hard, try ${n}`) : {}));
const overflowOn = (partRef: Json): Json => ({ passed: false, failures: [{ partRef, check: 'overflow', detail: { neededPt: 120, boxPt: 80 } }] });

async function world(o: Options = {}) {
  const log: { step: string; inTx: boolean; args?: Json }[] = [];
  const note = (step: string, args?: Json) => log.push({ step, inTx: inTx(), args });
  const writes = new Map<string, number>();
  const writer = {
    async outline(spec: Json) {
      note('outline', { costRef: spec.costRef });
      return outlineAnswer('en', 2);
    },
    async writePart(spec: Json, ref: Json, feedback?: Json) {
      const name = JSON.stringify(ref);
      const n = writes.get(name) ?? 0;
      writes.set(name, n + 1);
      note('part', { ref, feedback, costRef: spec.costRef });
      await o.onWrite?.(ref, n);
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 120 };
      return { part: chapterAnswer('en', ref.chapter), words: 1500 };
    },
  };
  let assets = 0;
  const images = {
    async styleGuide(bookId: string) {
      return { guideId: `guide-${bookId}`, bookId, presetId: 'default', model: 'placeholder-1' };
    },
    async make(_guide: Json, request: Json, costRef: Json) {
      note('image', { placeRef: request.placeRef, costRef });
      const assetId = `asset-${++assets}`;
      return { ok: true, assetId, bytes: new TextEncoder().encode(assetId), standIn: request.placeRef !== 'cover' };
    },
  };
  let renders = 0;
  const render = async (content: Json, _format: string, request: Json) => {
    const n = ++renders;
    note('render', { costRef: request.costRef });
    const e = o.renderError?.(n);
    if (e) throw e;
    return { bytes: new TextEncoder().encode(`%PDF render ${n}`), pages: o.pages ? o.pages(n) : content.profile.pagesOrdered, overflows: [] };
  };
  let judged = 0;
  const judge = async (content: Json, parts: unknown, costRef: Json) => {
    const n = ++judged;
    note('judge', { parts, costRef });
    return o.judge ? o.judge(content, n) : passingReport(content);
  };
  let checked = 0;
  const freeChecks: typeof validator.freeChecks = async (content, pageCounts, overflows, ctx) => {
    const n = ++checked;
    note('freeChecks', { costRef: ctx.costRef });
    return (o.free?.(n) as validator.FreeChecksReport | undefined) ?? validator.freeChecks(content, pageCounts, overflows, ctx);
  };
  let handler: (payload: Json) => Promise<void> = async () => {};
  const jobs = {
    async defineQueue(_name: string, _owner: string, h: typeof handler) {
      handler = h;
    },
    async enqueue() {},
  };
  const gen = await generation.createGeneration({
    now: () => NOW,
    jobs,
    writer,
    images,
    layout: { imagePlaces: () => structuredClone(PLACES) },
    render,
    validator: { judge },
    freeChecks,
  } as unknown as generation.GenerationDeps);
  const started: { jobId: string; bookId: string } = { jobId: '', bookId: '' };
  const startJob = async () => {
    const ids = await tx(async () => {
      const profile = { ...profileOf('en'), pagesOrdered: 24 } as Parameters<typeof library.createBook>[1];
      const bookId = await library.createBook('user-1', profile);
      const spec = { owner: 'orders', ownerRef: 'order-1', userId: 'user-1', bookId, profile, imageCount: 3, chapterCap: 7, presetId: null, author: 'Asha Rao' };
      return { jobId: await gen.start(spec as generation.JobSpec, POLICY), bookId };
    });
    Object.assign(started, ids);
    return ids;
  };
  const run = () => handler({ jobId: started.jobId, attempt: 1 });
  const of = (step: string) => log.filter((l) => l.step === step);
  /** The writes of `ref`, in order, with the feedback each was given. */
  const writesOf = (ref: Json) => of('part').filter((l) => JSON.stringify(l.args!.ref) === JSON.stringify(ref));
  return { gen, log, of, writesOf, startJob, started, run };
}

const versions = async (bookId: string) => query('select version_id from library_versions where book_id = $1', [bookId]);
const libraryFiles = (): string[] => (existsSync(join(blobDir, 'library')) ? readdirSync(join(blobDir, 'library'), { recursive: true }).map(String) : []);

/** Runs one job to its end on fakes; answers the world, the job's status, and the files the library held before. */
async function made(o: Options) {
  const w = await world(o);
  const { jobId, bookId } = await w.startJob();
  const filesBefore = libraryFiles().length;
  await w.run();
  return { w, jobId, bookId, status: await w.gen.status(jobId), filesBefore };
}

async function assertKept(bookId: string, status: generation.JobStatus | null) {
  const [v] = await versions(bookId);
  assert.ok(v, 'the book is kept in the library');
  assert.equal(status?.state, 'succeeded');
  assert.equal(status?.versionId, String(v.version_id));
  return library.version(String(v.version_id));
}

async function assertFailed(r: Awaited<ReturnType<typeof made>>, failure: Json) {
  assert.deepEqual(await versions(r.bookId), [], 'a version of a failed attempt is in the library');
  assert.equal(libraryFiles().length, r.filesBefore, 'a file of a failed attempt is in the library');
  assert.equal(r.status?.state, 'ended');
  assert.equal(r.status?.endedReason, 'attempts-failed');
  assert.deepEqual({ ...r.status!.failure, reason: '' }, { ...failure, reason: '' });
  assert.ok(r.status!.failure!.reason.length > 0, 'the failure says why');
}

// ---- AC1 ------------------------------------------------------------------------------------------------------------------------

test('AC1: a chapter the judge fails is written again, rendered and checked again, and the book that then passes is kept', async () => {
  const { w, bookId, status } = await made({ judge: judgeFails(1, 1) });
  assert.equal(w.writesOf(CH1).length, 2, 'the failing chapter is written once more');
  assert.equal(w.writesOf(CH0).length, 1, 'a passing chapter is not written again');
  assert.equal(w.of('render').length, 2, 'the book is rendered again');
  assert.equal(w.of('freeChecks').length, 2, 'the free checks run again');
  assert.equal(w.of('judge').length, 2, 'the judge runs again');
  const steps = w.log.map((l) => l.step).filter((s) => ['part', 'render', 'freeChecks', 'judge'].includes(s));
  assert.deepEqual(steps.slice(-5), ['judge', 'part', 'render', 'freeChecks', 'judge'], 'written, rendered, then checked again');
  const kept = await assertKept(bookId, status);
  assert.equal((kept?.checkRecord as Json).judge.passed, true, 'the check record is the passing one');
  assert.equal((kept?.checkRecord as Json).freeChecks.passed, true);
});

test('AC1: the rewrite is asked with the writer\'s existing feedback only, the part\'s last word target', async () => {
  const { w } = await made({ judge: judgeFails(1, 1) });
  const [first, again] = w.writesOf(CH1);
  assert.deepEqual(Object.keys(again.args!.feedback), ['targetWords']);
  assert.equal(again.args!.feedback.targetWords, first.args!.feedback.targetWords, "the rewrite is asked for the part's last target");
});

test('AC1: a chapter a free check fails is written again before the judge is asked, and the book is kept', async () => {
  const { w, bookId, status } = await made({ free: (n) => (n === 1 ? overflowOn(CH0) : undefined) });
  assert.equal(w.writesOf(CH0).length, 2);
  assert.equal(w.writesOf(CH1).length, 1);
  assert.equal(w.of('judge').length, 1, 'the judge is asked only of the book that passed the free checks');
  await assertKept(bookId, status);
});

test('AC1: the back cover a free check fails is written again', async () => {
  const { w, bookId, status } = await made({ free: (n) => (n === 1 ? overflowOn(BACK) : undefined) });
  assert.equal(w.writesOf(BACK).length, 2);
  assert.equal(w.writesOf(CH0).length + w.writesOf(CH1).length, 2, 'no chapter is written again');
  await assertKept(bookId, status);
});

test('AC1: every failing part of one check is written again in the same round', async () => {
  const both = (content: Json, n: number) => passingReport(content, () => (n === 1 ? failing('too hard') : {}));
  const { w, bookId, status } = await made({ judge: both });
  assert.equal(w.writesOf(CH0).length, 2);
  assert.equal(w.writesOf(CH1).length, 2);
  assert.equal(w.of('render').length, 2, 'one render for the round');
  assert.equal(w.of('judge').length, 2);
  await assertKept(bookId, status);
});

test('AC1: a part may be rewritten twice: a chapter failing the judge twice passes at its third write', async () => {
  const { w, bookId, status } = await made({ judge: judgeFails(1, 2) });
  assert.equal(w.writesOf(CH1).length, 3);
  assert.equal(w.of('judge').length, 3);
  await assertKept(bookId, status);
});

test('AC1: a fit change is one of the 2: a chapter fitted once has one rewrite left', async () => {
  // 23 pages of 24 to 26: the fit lengthens chapter 2 (index 1) alone, then the book fits
  const pages = (n: number) => (n === 1 ? 23 : 24);
  const once = await made({ pages, judge: judgeFails(1, 1) });
  assert.equal(once.w.writesOf(CH1).length, 3, 'first write, its fit change, one rewrite');
  await assertKept(once.bookId, once.status);

  await query('drop schema public cascade');
  await query('create schema public');
  await validator.setup();
  await library.setup();
  await generation.setup();
  const twice = await made({ pages, judge: judgeFails(1, 2) });
  assert.equal(twice.w.writesOf(CH1).length, 3, 'no third change');
  assert.equal(twice.w.of('judge').length, 2);
  await assertFailed(twice, { stage: 'checking', kind: 'check', check: 'judge', partRef: CH1, reason: '' });
});

test('AC1: a rewrite that leaves N to N+2 pages is fitted again before it is checked', async () => {
  // the first render fits; the render after the rewrite has 22 pages; the fit then lengthens a chapter and the book fits
  const pages = (n: number) => (n === 2 ? 22 : 24);
  const { w, bookId, status } = await made({ pages, judge: judgeFails(0, 1) });
  assert.equal(w.of('render').length, 3);
  assert.equal(w.of('judge').length, 2, 'the judge is not asked of a book outside N to N+2');
  await assertKept(bookId, status);
});

// ---- AC2 ------------------------------------------------------------------------------------------------------------------------

test('AC2: a chapter still failing the judge after its 2 rewrites fails the attempt, naming the judge and the chapter; nothing is kept', async () => {
  const r = await made({ judge: judgeFails(1, 99) });
  assert.equal(r.w.writesOf(CH1).length, 3);
  assert.equal(r.w.of('judge').length, 3);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'judge', partRef: CH1, reason: '' });
  assert.match(r.status!.failure!.reason, /chapter 2/);
  assert.match(r.status!.failure!.reason, /too hard, try 3/, 'the reason is the last report\'s');
  assert.match(r.status!.failure!.reason, /no regeneration left/);
});

test('AC2: a part still failing a free check after its 2 rewrites fails the attempt, naming the check, the part and the report\'s failures', async () => {
  const report = overflowOn(CH0);
  const r = await made({ free: () => report });
  assert.equal(r.w.writesOf(CH0).length, 3);
  assert.equal(r.w.of('judge').length, 0);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'overflow', partRef: CH0, failures: report.failures, reason: '' });
});

for (const kind of ['medical', 'legal', 'financial']) {
  test(`AC2: a judged sensitive kind (${kind}) is never rewritten: the attempt fails at once`, async () => {
    const r = await made({ judge: (content) => passingReport(content, (c) => (c === 1 ? { kinds: [kind] } : {})) });
    assert.equal(r.w.writesOf(CH1).length, 1);
    assert.equal(r.w.of('judge').length, 1);
    await assertFailed(r, { stage: 'checking', kind: 'check', check: 'sensitive', partRef: CH1, reason: '' });
  });
}

test('AC2: a sensitive kind beside a failing chapter is not rewritten either', async () => {
  const r = await made({ judge: (content) => passingReport(content, (c) => (c === 0 ? failing('too hard') : { kinds: ['medical'] })) });
  assert.equal(r.w.writesOf(CH0).length, 1);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'sensitive', partRef: CH1, reason: '' });
});

test('AC2: a judge that is unavailable is never rewritten: the attempt fails at once', async () => {
  const r = await made({ judge: () => ({ passed: false, unavailable: true, reason: 'the text AI timed out', chapters: [], images: [] }) });
  assert.equal(r.w.of('part').length, 3, 'two chapters and the back cover, each written once');
  assert.equal(r.w.of('judge').length, 1);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'judge', reason: '' });
});

test('AC2: free checks that cannot run are never rewritten: the attempt fails at once', async () => {
  const r = await made({ free: () => ({ passed: false, unavailable: true, reason: 'a check could not run', failures: [] }) });
  assert.equal(r.w.of('part').length, 3);
  assert.equal(r.w.of('freeChecks').length, 1);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'free-checks', failures: [], reason: '' });
});

test('AC2: a free check failing on a part no writer call makes (the cover) is not rewritten: the attempt fails at once', async () => {
  const report = { passed: false, failures: [{ partRef: 'cover', check: 'schema', detail: { part: 'cover.title', problem: 'too long' } }] };
  const r = await made({ free: () => report });
  assert.equal(r.w.of('part').length, 3);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'schema', partRef: 'cover', failures: report.failures, reason: '' });
});

test('AC2: when one failing part has no regeneration left, the attempt fails naming that part, and no other part is written again', async () => {
  // chapter 2 (index 1) is fitted once and rewritten once; then both chapters fail
  const pages = (n: number) => (n === 1 ? 23 : 24);
  const judge = (content: Json, n: number) => passingReport(content, (c) => (n === 1 ? (c === 1 ? failing('first') : {}) : failing(`again ${c}`)));
  const r = await made({ pages, judge });
  assert.equal(r.w.writesOf(CH0).length, 1, 'chapter 1 is not written again once the attempt cannot pass');
  assert.equal(r.w.writesOf(CH1).length, 3);
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'judge', partRef: CH1, reason: '' });
  assert.match(r.status!.failure!.reason, /again 1/);
});

// ---- p6-f03-10-attempt-makes-book.m4: a check after the fit spent a part's regenerations -----------------------------------------
// Decided by the spec (the card's AC1): a fit change is one of a part's 2 regenerations (feature-04 AC19), so a check failure on a part
// the fit wrote twice ends the attempt (AC20); the next attempt gives the part 2 again.

/**
 * 23, 23, 23 then 24 pages of 24 to 26: the fit writes chapter 2 (index 1) twice and chapter 1 once, and its 4th render fits. Both m4
 * tests hang on which chapter the fit picks at each change, through `wordTargets` in fit.ts: a fit that picks otherwise fails their
 * write and render counts, not the rule they test, and this pattern must then be found again.
 */
const fitSpendsCh1 = (n: number) => (n <= 3 ? 23 : 24);

test('m4 AC1 AC2: a chapter the fit wrote twice that the judge then fails ends the attempt: it is not written a 4th time', async () => {
  const r = await made({ pages: fitSpendsCh1, judge: judgeFails(1, 1) });
  assert.equal(r.w.of('render').length, 4, 'the fit renders 4 times, and only the 4th fits');
  assert.equal(r.w.writesOf(CH1).length, 3, 'chapter 2: its first write and the fit\'s 2; no rewrite for the judge');
  assert.equal(r.w.writesOf(CH0).length, 2, 'chapter 1: its first write and the fit\'s 1; not written again once the attempt cannot pass');
  assert.equal(r.w.of('judge').length, 1, 'the judge is asked once, of the book that fits');
  const steps = r.w.log.map((l) => l.step);
  assert.equal(steps.lastIndexOf('part') < steps.indexOf('judge'), true, 'no part is written after the judge');
  assert.equal(steps.lastIndexOf('render') < steps.indexOf('judge'), true, 'no render after the judge');
  await assertFailed(r, { stage: 'checking', kind: 'check', check: 'judge', partRef: CH1, reason: '' });
  assert.match(r.status!.failure!.reason, /too hard, try 1/, 'the reason is the judge\'s');
  assert.match(r.status!.failure!.reason, /chapter 2 has no regeneration left/, 'and names the part whose regenerations the fit spent');
});

test('m4 AC2: on the same fit, a judge failure on the chapter the fit wrote once spends its last regeneration, and the book is kept', async () => {
  const r = await made({ pages: fitSpendsCh1, judge: judgeFails(0, 1) });
  assert.equal(r.w.writesOf(CH0).length, 3, 'chapter 1: its first write, the fit\'s 1, and the judge\'s rewrite');
  assert.equal(r.w.writesOf(CH1).length, 3, 'chapter 2 is not written again');
  assert.equal(r.w.of('judge').length, 2);
  await assertKept(r.bookId, r.status);
});

// ---- AC3 ------------------------------------------------------------------------------------------------------------------------

test('AC3: during a rewrite, status shows the stage checking with the counts unchanged', async () => {
  const seen: Json[] = [];
  let w: Awaited<ReturnType<typeof world>>;
  w = await world({
    judge: judgeFails(1, 1),
    onWrite: async (ref, before) => {
      if (ref.kind === 'chapter' && ref.chapter === 1 && before === 1) seen.push((await w.gen.status(w.started.jobId))!);
    },
  });
  await w.startJob();
  await w.run();
  assert.deepEqual(seen, [
    { state: 'running', attempt: 1, maxAttempts: 4, stage: 'checking', chapters: { done: 2, total: 2 }, images: { done: 3, total: 3 }, late: false },
  ]);
  assert.equal((await w.gen.status(w.started.jobId))?.state, 'succeeded');
});

test('AC3: every AI call and render of a rewrite carries the attempt\'s costRef, and none runs inside a db.tx', async () => {
  const { w, jobId, bookId } = await made({ judge: judgeFails(1, 1), free: (n) => (n === 1 ? overflowOn(CH0) : undefined) });
  const costRef = { bookId, jobId, attempt: 1 };
  assert.equal(w.of('judge').length, 2);
  const metered = w.log.filter((l) => ['outline', 'part', 'image', 'render', 'freeChecks', 'judge'].includes(l.step));
  for (const l of metered) assert.deepEqual(l.args!.costRef, costRef, `${l.step} without the attempt's costRef`);
  for (const l of w.log) assert.equal(l.inTx, false, `${l.step} ran inside a db.tx`);
});

test('AC3: a crash during the re-render resumes the rewrite: no check, write or render that finished runs again', async () => {
  const w = await world({ judge: judgeFails(1, 1), renderError: (n) => (n === 2 ? new Error('the engine was killed') : undefined) });
  const { bookId, jobId } = await w.startJob();
  await assert.rejects(w.run(), /engine was killed/);
  await w.run();
  assert.equal(w.writesOf(CH1).length, 2, 'the rewrite is not written twice');
  assert.equal(w.of('render').length, 3, 'render 1 once, render 2 crashed then ran again');
  assert.equal(w.of('freeChecks').length, 2);
  assert.equal(w.of('judge').length, 2, 'the first judge is not paid for again');
  await assertKept(bookId, await w.gen.status(jobId));
});
