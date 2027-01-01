// p6-f03-10: one attempt of an order job writes, illustrates and renders a Course book within N to N+2 pages. The attempt is called
// directly, on fakes (the queues and the policy are p6-f03-17's and p6-f03-12's), against a real database for its steps and progress.
// p6-f03-17: `createGeneration` also takes the job runner and the checks, and `status` answers for a started job: the fakes below
// give an idle runner and checks the attempt never reaches, and every JobSpec carries the order's author (AC6).
// p6-f03-10-attempt-makes-book.m3-parallel-writes: a test of the order of calls, or of the fit's rewrites in the order asked, runs at
// concurrency 1, which keeps that order (its AC4); the others run at the default, 6 at a time.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { connect, close, query, tx, inTx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as metering from '../src/modules/metering/index.ts';
import * as images from '../src/modules/images/index.ts';
import { imagePlaces } from '../src/modules/layout/index.ts';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { createWriter, WriterError } from '../src/modules/writer/index.ts';
import { checkEngine, createRender, settingsFromEnv as renderSettings } from '../src/modules/render/index.ts';
import { validate, versionTime } from '../src/modules/book-model/index.ts';
import * as generation from '../src/modules/generation/index.ts';
import * as fit from '../src/modules/generation/fit.ts';
import { wordsPerPage, wordTargets } from '../src/modules/generation/fit.ts';
import { createAttempt } from '../src/modules/generation/attempt.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from './helpers/course-book.ts';

type Json = Record<string, any>;

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-generation-blobs-'));
});
after(async () => {
  images.close();
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(blobDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await generation.setup();
});

// ---- The fakes ----------------------------------------------------------------------------------------------------------------
// The render fake's page model: front and back matter, then each chapter on pages of its own, WPP words a page. The writer fake
// writes its word count into the chapter's intro, so the render fake reads the book it is given and nothing else.
const FRONT = 6;
const WPP = 250;
const NOW = Date.parse('2026-12-31T20:00:00Z'); // 2027-01-01 01:30 in India: the year the user sees is 2027
const PLACES = [
  { placeRef: 'cover', widthPx: 1800, heightPx: 2400 },
  { placeRef: 'chapter-opener', widthPx: 1800, heightPx: 900 },
  { placeRef: 'section-figure', widthPx: 1200, heightPx: 900 },
];

type Call = { step: 'outline' | 'part' | 'guide' | 'image' | 'render'; costRef?: Json; inTx: boolean; [k: string]: any };
type Options = {
  chapters?: number;
  pages?: number;
  imageCount?: number;
  chapterCap?: number;
  /** words a chapter is written with, at its call n (from 1); by default 1500 at its first write, then the words asked for */
  words?: (chapter: number, feedback: Json | undefined, n: number) => number;
  /** the outline answered at call n (from 1); by default the sample's */
  outline?: (n: number) => Json;
  /** sections in a written chapter, its call n (from 1) */
  sections?: (chapter: number, n: number) => number;
  /** an error the writer throws on this call */
  writeError?: (ref: Json, n: number) => Error | undefined;
  /** the picture of a place, its try n (from 1) of this test: fail, a crash, or its stand-in mark */
  image?: (placeRef: string, n: number) => 'fail' | Error | { standIn: boolean } | undefined;
  /** pages the render reports; the page model by default */
  pagesOf?: (content: Json, n: number) => number;
  renderError?: (n: number) => Error | undefined;
  /** runs at every call, before it answers */
  hook?: (call: Call) => Promise<void> | void;
  /** a writer in place of the fake */
  writer?: unknown;
  /** the parts written and pictures made at once (`GenerationDeps.concurrency`); the module's default when absent */
  concurrency?: number;
};

/**
 * What `createGeneration` takes beyond the attempt's own fakes: a job runner that runs nothing, and checks no attempt here reaches
 * (they run in the queue's handler, `test/generation-one-attempt.test.ts`).
 */
const UNREACHED = {
  jobs: { defineQueue: async () => {}, enqueue: async () => {} },
  validator: { judge: async () => assert.fail('the judge runs in the queue\'s handler, not in an attempt') },
  freeChecks: async () => assert.fail('the free checks run in the queue\'s handler, not in an attempt'),
};
/** A policy for a started job: nothing in an attempt reads it. */
const POLICY = { maxAttempts: 4, lateAt: new Date(NOW + 1_800_000), endAt: new Date(NOW + 86_400_000) };

const wordsOf = (chapter: Json): number => Number(/\((\d+) words\)/.exec(chapter.intro)?.[1] ?? 0);
const modelPages = (content: Json): number => FRONT + content.body.chapters.reduce((n: number, c: Json) => n + Math.ceil(wordsOf(c) / WPP), 0);

async function world(o: Options = {}) {
  const calls: Call[] = [];
  const seen = new Map<string, number>();
  const count = (key: string) => {
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n;
  };
  const enter = async (call: Call) => {
    calls.push(call);
    await o.hook?.(call);
  };
  const chapters = o.chapters ?? 3;
  const writer = {
    async outline(spec: Json) {
      const n = count('outline');
      await enter({ step: 'outline', costRef: spec.costRef, inTx: inTx(), spec });
      const e = o.writeError?.({ kind: 'outline' }, n);
      if (e) throw e;
      return o.outline ? o.outline(n) : outlineAnswer('en', chapters);
    },
    async writePart(spec: Json, ref: Json, feedback?: Json) {
      const n = count(`part:${JSON.stringify(ref)}`);
      await enter({ step: 'part', costRef: spec.costRef, inTx: inTx(), ref, feedback, outline: spec.outline, n });
      const e = o.writeError?.(ref, n);
      if (e) throw e;
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 120 };
      const words = o.words ? o.words(ref.chapter, feedback, n) : n === 1 ? 1500 : feedback!.targetWords;
      const part = chapterAnswer('en', ref.chapter);
      part.intro = `Chapter ${ref.chapter + 1} (${words} words)`;
      const sections = o.sections?.(ref.chapter, n) ?? part.sections.length;
      part.sections = Array.from({ length: sections }, (_, s) => ({ ...structuredClone(part.sections[s % part.sections.length]), heading: `Heading ${ref.chapter + 1}.${s + 1} v${n}` }));
      return { part, words };
    },
  };
  const imgs = {
    async styleGuide(bookId: string, presetId?: string | null) {
      await enter({ step: 'guide', inTx: inTx(), bookId, presetId });
      return { guideId: `guide-${bookId}`, bookId, presetId: presetId ?? 'default', model: 'placeholder-1' };
    },
    async make(guide: Json, request: Json, costRef: Json) {
      const call: Call = { step: 'image', costRef, inTx: inTx(), guide, request };
      await enter(call);
      const what = o.image?.(request.placeRef, count(`image:${request.placeRef}`));
      if (what instanceof Error) throw what;
      if (what === 'fail') return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: 'test: no picture' } };
      call.assetId = `asset-${costRef.jobId}-${costRef.attempt}-${request.placeRef}-${request.attempt}-${count('asset')}`;
      return { ok: true, assetId: call.assetId, bytes: new TextEncoder().encode(call.assetId), standIn: what?.standIn ?? true };
    },
  };
  const layout = { imagePlaces: (type: string, format: string) => (assert.deepEqual([type, format], ['course', 'screen']), structuredClone(PLACES)) };
  let renders = 0;
  const render = async (content: Json, format: string, request: Json) => {
    const n = ++renders;
    await enter({ step: 'render', costRef: request.costRef, inTx: inTx(), content: structuredClone(content), format, pictures: request.pictures });
    const e = o.renderError?.(n);
    if (e) throw e;
    const pages = o.pagesOf ? o.pagesOf(content, n) : modelPages(content);
    return { bytes: new TextEncoder().encode(`pdf ${n}`), pages, overflows: [] };
  };
  // The fakes answer as the modules do, typed loosely; the real modules' types are checked by the last AC5 test.
  const at = o.concurrency === undefined ? {} : { concurrency: o.concurrency };
  const deps = { now: () => NOW, writer: o.writer ?? writer, images: imgs, layout, render, ...UNREACHED, ...at } as unknown as generation.GenerationDeps;
  const gen = await generation.createGeneration(deps);
  /** The attempt with the checks the queue's handler gives it (`Verify`), for a test of a check round's rewrites. */
  const checked = createAttempt(deps);
  const job = (attempt = 1, jobId: string = randomUUID()) => ({
    jobId,
    attempt,
    spec: {
      owner: 'orders' as const,
      ownerRef: 'order-1',
      userId: 'user-1',
      bookId: 'book-1',
      profile: { ...profileOf('en'), pagesOrdered: o.pages ?? 24 } as any,
      imageCount: o.imageCount ?? 5,
      chapterCap: o.chapterCap ?? 7,
      presetId: 'preset-1',
      author: 'Test Author',
    },
  });
  const of = (step: Call['step']) => calls.filter((c) => c.step === step);
  return { gen, checked, calls, of, job };
}

const placesOf = (w: Awaited<ReturnType<typeof world>>) => w.of('image').map((c) => c.request.placeRef);
/** The writes of a chapter after its first: each a regeneration. */
const regenerationsOf = (w: Awaited<ReturnType<typeof world>>) => w.of('part').filter((c) => c.ref.kind === 'chapter' && c.n > 1);
/** A writer that writes `first` words at a chapter's first write, whatever it is asked, and then the words asked for. */
const firstThen = (first: number) => (_chapter: number, feedback: Json | undefined, n: number) => (n === 1 ? first : feedback!.targetWords);
/**
 * A page model with the approved course theme's figures, as its renders gave them on 2026-12-30 (review round 2, finding 1): 6 pages of
 * front and back matter, and each chapter 4 pages up to about 800 words, then a page more for every 580. Chapters of equal words round
 * their last pages together.
 */
const coursePages = (content: Json): number => 6 + content.body.chapters.reduce((n: number, c: Json) => n + 4 + Math.max(0, Math.ceil((wordsOf(c) - 800) / 580)), 0);

// ---- AC1 ------------------------------------------------------------------------------------------------------------------------

test('AC1: an attempt writes the outline, each chapter and the back cover, makes the cover and every opener first, then renders the screen PDF', async () => {
  const w = await world({ chapters: 3, imageCount: 5, concurrency: 1 });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, true);
  if (!made.ok) return;

  const steps = w.calls.filter((c) => c.step !== 'guide').map((c) => (c.step === 'part' ? `part:${c.ref.kind === 'chapter' ? c.ref.chapter : 'back'}` : c.step));
  assert.deepEqual(steps, ['outline', 'part:0', 'part:1', 'part:2', 'part:back', 'image', 'image', 'image', 'image', 'image', 'render']);
  const outlineSpec = w.of('outline')[0].spec;
  assert.equal(outlineSpec.chapterCap, 7);
  assert.deepEqual(outlineSpec.profile, job.spec.profile);
  for (const c of w.of('part')) assert.deepEqual(c.outline, outlineAnswer('en', 3), 'each part is written from the outline');
  assert.deepEqual(
    w.of('part').map((c) => c.feedback),
    [{ targetWords: 1335 }, { targetWords: 1335 }, { targetWords: 1335 }, undefined],
    "each chapter's first write asks for the first plan's words: 25 pages less 7 of front and back matter, 6 a chapter, 1,335 words on the course theme (m8); the back cover for none",
  );

  // m = max(T, 1 + chapters) = max(5, 4) = 5: the cover, the three openers, then section 1.1
  assert.deepEqual(placesOf(w), ['cover', 'chapter-opener:1', 'chapter-opener:2', 'chapter-opener:3', 'section-figure:1.1']);
  for (const c of w.of('image')) {
    const kind = c.request.placeRef.split(':')[0];
    const frame = PLACES.find((p) => p.placeRef === kind)!;
    assert.deepEqual([c.request.widthPx, c.request.heightPx], [frame.widthPx, frame.heightPx], `${c.request.placeRef} at its frame's size`);
    assert.equal(c.guide.guideId, 'guide-book-1', 'one style guide for every picture');
    assert.equal(c.request.attempt, 1);
    assert.ok(c.request.description.length > 0);
  }
  assert.deepEqual(w.of('guide').map((c) => [c.bookId, c.presetId]), [['book-1', 'preset-1']]);

  const [render] = w.of('render');
  assert.equal(render.format, 'screen');
  const assets = w.of('image').map((c) => c.assetId as string);
  assert.deepEqual([...render.pictures.keys()].sort(), [...assets].sort(), 'the render is given every picture by its asset id');
  for (const a of assets) assert.equal(new TextDecoder().decode(render.pictures.get(a)), a);

  const c = made.content as Json;
  assert.equal(made.createdAt, versionTime(NOW));
  assert.equal(c.copyrightPage.year, 2027, "the year of the version's createdAt, as the user saw it");
  assert.deepEqual(c.profile, job.spec.profile);
  assert.equal(c.cover.title, outlineAnswer('en', 3).title);
  assert.deepEqual(c.cover.image, { asset: assets[0], source: 'generated' });
  assert.deepEqual(c.backCover, backCoverAnswer('en'));
  assert.equal(c.disclaimerPage, null);
  assert.deepEqual(c.body.chapters.map((ch: Json) => ch.openerImage.asset), assets.slice(1, 4));
  const figures = c.body.chapters.flatMap((ch: Json) => ch.sections.map((s: Json) => s.figure));
  assert.deepEqual(figures[0], { image: { asset: assets[4], source: 'generated' }, caption: c.body.chapters[0].sections[0].heading });
  assert.ok(figures.slice(1).every((f: unknown) => f === null), 'no picture past m: the other section places are left empty');
  assert.deepEqual(validate(c, made.createdAt), { valid: true });
  assert.deepEqual(made.content, render.content, 'the content rendered is the content answered');

  assert.equal(made.rendered.pages, 24);
  assert.equal(new TextDecoder().decode(made.rendered.bytes), 'pdf 1');
  assert.deepEqual(made.marks, Object.fromEntries(placesOf(w).map((p) => [p, { standIn: true }])));
  assert.equal(made.renders, 1);
});

test('AC1: with more pictures than required places, section pictures follow in book order up to m, and no more', async () => {
  const w = await world({ chapters: 2, imageCount: 7, pagesOf: () => 24, concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(placesOf(w), ['cover', 'chapter-opener:1', 'chapter-opener:2', 'section-figure:1.1', 'section-figure:1.2', 'section-figure:1.3', 'section-figure:2.1']);
  if (!made.ok) return;
  const figures = (made.content as Json).body.chapters.map((ch: Json) => ch.sections.map((s: Json) => s.figure !== null));
  assert.deepEqual(figures, [[true, true, true], [true, false, false]]);
});

test('AC1: with T below the required places, every required place still gets its picture: m = 1 + chapters', async () => {
  const w = await world({ chapters: 4, imageCount: 2, pagesOf: () => 24, concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(placesOf(w), ['cover', 'chapter-opener:1', 'chapter-opener:2', 'chapter-opener:3', 'chapter-opener:4']);
});

test('AC1: an outline over the chapter cap fails the attempt before any chapter is written', async () => {
  const w = await world({ chapters: 4, chapterCap: 3 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.equal(made.failure.stage, 'contents');
  assert.match(made.failure.reason, /4 chapters.*at most 3/);
  assert.equal(w.of('part').length, 0);
});

test("AC1: a writer's typed failure fails the attempt and names the stage and the part; nothing after it runs", async () => {
  const w = await world({ writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 1 ? new WriterError('invalid-answer', 'no valid answer') : undefined) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual({ ...made.failure, reason: undefined }, { stage: 'chapters', kind: 'writer', partRef: { kind: 'chapter', chapter: 1 }, reason: undefined });
  assert.match(made.failure.reason, /no valid answer/);
  assert.deepEqual([w.of('image').length, w.of('render').length], [0, 0]);
});

test('AC1: after a crash a finished step is not run again; its result, each picture\'s standIn mark included, is read back', async () => {
  let crashes = 0;
  const crash = (when: boolean) => (when && crashes++ < 1 ? new Error('the worker died') : undefined);
  let renderCrashes = 0;
  const w = await world({
    words: () => 1500,
    writeError: (ref) => crash(ref.kind === 'chapter' && ref.chapter === 1),
    image: (placeRef) => ({ standIn: placeRef !== 'chapter-opener:2' }),
    renderError: () => (renderCrashes++ < 1 ? new Error('the engine was killed') : undefined),
    concurrency: 1,
  });
  const job = w.job();
  await assert.rejects(w.gen.attempt(job), /the worker died/, 'a crash is not a typed failure: it is thrown, for the queue to run the attempt again');
  await assert.rejects(w.gen.attempt(job), /the engine was killed/);
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, true);
  if (!made.ok) return;
  assert.equal(w.of('outline').length, 1, 'the outline, written once');
  const parts = w.of('part').map((c) => (c.ref.kind === 'chapter' ? c.ref.chapter : 'back'));
  assert.deepEqual(parts, [0, 1, 1, 2, 'back'], 'chapter 0 is not written again; chapter 1, which crashed, is');
  assert.equal(w.of('image').length, 5, 'each picture made once');
  assert.equal(w.of('render').length, 2, 'the render that crashed, and the last');
  assert.equal(made.marks['chapter-opener:2'].standIn, false, 'the stand-in mark read back');
  assert.equal(made.marks.cover.standIn, true);
  const [first, second] = w.of('render');
  assert.deepEqual([...second.pictures.entries()], [...first.pictures.entries()], 'the picture bytes read back are the bytes made');
  assert.deepEqual(second.content, first.content);

  const again = await w.gen.attempt(job);
  assert.deepEqual(again, made, 'a finished attempt run again answers the same, running nothing');
  assert.equal(w.calls.length, 1 + 5 + 1 + 5 + 2, 'no call after the attempt finished: the guide is read only to make a picture');
});

// ---- AC2 ------------------------------------------------------------------------------------------------------------------------

test('AC2: a render under N pages gives the writer per-chapter word targets from the last chapter, and renders again until N to N+2', async () => {
  const w = await world({ chapters: 3, pages: 24, words: firstThen(1000) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  if (!made.ok) return;
  const pages = w.of('render').map((c) => modelPages(c.content));
  assert.equal(pages[0], 18, 'the first render: 6 + 3 x 4 pages');
  assert.ok(made.rendered.pages >= 24 && made.rendered.pages <= 26, `${made.rendered.pages} pages`);
  assert.ok(made.renders >= 2 && made.renders <= 6);
  const rewrites = regenerationsOf(w);
  assert.ok(rewrites.length > 0);
  assert.equal(rewrites[0].ref.chapter, 2, 'the last chapter first');
  for (const r of rewrites) assert.ok(Number.isInteger(r.feedback.targetWords) && r.feedback.targetWords > 1000, 'each a longer word target');
  const used: Record<string, number> = {};
  for (const r of rewrites) used[`chapter:${r.ref.chapter}`] = (used[`chapter:${r.ref.chapter}`] ?? 0) + 1;
  assert.deepEqual(made.regenerations, used, 'each change is one of that chapter\'s regenerations');
  for (const n of Object.values(used)) assert.ok(n <= 2);
  assert.deepEqual(w.of('render').at(-1)!.content, made.content, 'the book answered is the one last rendered');
});

test('AC2: a render over N+2 pages asks for shorter chapters', async () => {
  const w = await world({ chapters: 3, pages: 24, words: firstThen(2500) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  if (!made.ok) return;
  assert.ok(made.rendered.pages <= 26);
  for (const r of regenerationsOf(w)) assert.ok(r.feedback.targetWords < 2500);
});

test('AC2: a change moves as few chapters as can take the pages missing, by whole pages of words, at most 3 pages each', async () => {
  // A writer that writes what it is asked; the first render is 7 pages short. At 580 words a page, before any render says more:
  // 3 + 2 + 2 pages, from the last chapter, as all have their 2 regenerations and the same words
  const w = await world({ chapters: 3, pages: 24, words: (_c, f) => f!.targetWords, pagesOf: (_content, n) => (n === 1 ? 18 : 25), concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(fit.firstPlan(24, 3), [1335, 1335, 1335]);
  assert.deepEqual(regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[2, 1335 + 3 * 580], [1, 1335 + 2 * 580], [0, 1335 + 2 * 580]]);
});

test('AC2: 2 pages missing move one chapter; the next change takes the chapters with the most regenerations left, the shortest first', async () => {
  // N = 40 in 4 chapters, first written with 2400, 2500, 3000 and 1000 words; each render 2 pages short until the third
  const first = [2400, 2500, 3000, 1000];
  const w = await world({ chapters: 4, pages: 40, words: (c, f, n) => (n === 1 ? first[c] : f!.targetWords), pagesOf: (_content, n) => (n < 3 ? 39 : 41) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  const changes = regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]);
  assert.deepEqual(changes[0], [3, 1000 + 2 * 580], 'the shortest: chapter 4');
  assert.equal(changes.length, 2);
  assert.equal(changes[1][0], 0, 'chapter 4, still the shortest, has one regeneration left and the others two: of them chapter 1 is the shortest');
});

test('AC2: a change never asks a chapter for less than half its words, so pages to lose from short chapters take more of them', async () => {
  // N = 24 in 3 chapters of 1,100 words, 2 pages over: each can lose 1 page at 580 words a page, down to 550 words
  const w = await world({ chapters: 3, pages: 24, words: firstThen(1100), pagesOf: (_content, n) => (n === 1 ? 27 : 25), concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[2, 550], [1, 550]]);
});

test('AC2: still too long once a fit change asked every chapter for the least words, the attempt fails: the book cannot be shorter', async () => {
  // N = 24 in 2 chapters of 980 words; the book has 30 pages whatever its words. The first change asks both for 490
  const w = await world({ chapters: 2, pages: 24, words: firstThen(980), pagesOf: () => 30, concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.match(made.failure.reason, /30 pages after 2 renders.*its 2 chapters are as short as they can be/);
  assert.deepEqual(regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[1, 490], [0, 490]]);
});

test('AC2: a fit change that leaves the page count unchanged makes words a page larger, at most threefold, never smaller', async () => {
  // review round 1, High 1: N = 28, 4 chapters; the first two renders give 27 pages. 2 pages missing at 580 words a page; 1,160 words
  // more moved no page, so a page takes more words than that: by least squares 2,900, at most 3 x 580 = 1,740
  const w = await world({ chapters: 4, pages: 28, words: (_c, f) => f!.targetWords, pagesOf: (_content, n) => (n <= 2 ? 27 : 29), concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  // m8: the first plan sets chapters 1 and 2 on 5 pages and 3 and 4 on 6, so the changes take the shorter chapters, 2 then 1
  assert.deepEqual(fit.firstPlan(28, 4), [895, 895, 1335, 1335]);
  assert.deepEqual(regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[1, 895 + 2 * 580], [0, 895 + 2 * 1740]]);
});

// A page model like the course theme's: front matter, then each chapter's opener and extras pages, and its body at 300 words a page
const themePages = (content: Json): number => FRONT + content.body.chapters.reduce((n: number, c: Json) => n + 3 + Math.ceil(wordsOf(c) / 300), 0);
for (const [pages, chapters, first] of [[28, 4, 568], [28, 2, null], [24, 2, null]] as const) {
  test(`AC2: N = ${pages} in ${chapters} chapters${first ? `, each first written with ${first} words whatever was asked` : ''}, lands in N to N+2 from the first plan`, async () => {
    // review round 1, Highs 1-2: the writer picks fewer chapters than about N/7; the first write asks for the first plan's words
    const w = await world({ chapters, pages, words: (_c, f, n) => (first && n === 1 ? first : f?.targetWords ?? 600), pagesOf: themePages });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
    if (!made.ok) return;
    assert.ok(made.rendered.pages >= pages && made.rendered.pages <= pages + 2);
    for (const c of w.of('part').filter((p) => p.ref.kind === 'chapter' && p.n === 1)) assert.deepEqual(c.feedback, { targetWords: fit.firstPlan(pages, chapters)[c.ref.chapter] });
  });
}

test('AC2: when N leaves no room for the chapters\' bodies, each chapter is first asked for the least words of a whole chapter, 490', async () => {
  // review round 2, Medium 4: N = 24 in 7 chapters, (25 - (6 + 24.5)) x 580 / 7 is below 0. The writer counts the whole chapter, its
  // extras too (296 words in the sample's), so 490 is a chapter of one short section, not one section's words
  const w = await world({ chapters: 7, pages: 24, pagesOf: () => 24 });
  assert.equal((await w.gen.attempt(w.job())).ok, true);
  assert.deepEqual(new Set(w.of('part').filter((c) => c.ref.kind === 'chapter').map((c) => c.feedback.targetWords)), new Set([490]));
});

test('AC2: on the real writer, a chapter asked for the least words and answered with the sample chapter (568 words) is not asked again', async () => {
  // review round 2, Medium 4: at a target of 150, 568 words were off by more than the writer's 20% and it asked twice more per chapter
  await metering.setup();
  let chapterCalls = 0;
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'sk-test-secret-123456' }),
    adapter: fakeAdapter((request) => {
      if (request.purpose === 'outline') return outlineAnswer('en', 7);
      if (request.prompt.includes('back cover')) return backCoverAnswer('en');
      chapterCalls++;
      return chapterAnswer('en', 0);
    }),
    log: () => {},
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  const w = await world({ chapters: 7, pages: 24, pagesOf: () => 24, writer: createWriter({ ai }) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.equal(chapterCalls, 7, 'one AI call a chapter');
});

for (const bias of [1.76, 0.71]) {
  test(`AC2: a writer that writes ${Math.round((bias - 1) * 100)}% off every word target still lands in N to N+2: words a page are learnt from the renders`, async () => {
    // p4-08's measured length errors reach -29% and +76% (known-issues-architecture.md §p4-12 round 2, finding 1)
    const w = await world({ chapters: 4, pages: 40, words: (_c, f) => Math.round(f!.targetWords * bias) });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
    if (!made.ok) return;
    assert.ok(made.rendered.pages >= 40 && made.rendered.pages <= 42);
    assert.ok(made.renders <= 6);
  });
}

// [20, 400, 600, 34] is review round 2's finding 2 (a case dropped in round 1's fix); 30 fixed pages and 4 chapters of 490 words at
// least are 38 pages, so that book is ordered at 40
for (const [front, perPage, first, pages] of [[20, 400, 400, 30], [16, 400, 1600, 26], [30, 300, 900, 40], [14, 500, 1500, 30], [20, 400, 600, 34]] as const) {
  test(`AC2: a book whose fixed pages are many (${front}) still lands in N to N+2 (N ${pages}, ${perPage} words a page, chapters of ${first})`, async () => {
    // The contents, openers, pictures and extras take pages no word changes, as the real theme's do: the book's words a page are
    // then far fewer than a body page's, and the fit learns the body's from its own renders
    const w = await world({
      chapters: 4,
      pages,
      words: firstThen(first),
      pagesOf: (content) => front + content.body.chapters.reduce((n: number, c: Json) => n + Math.ceil(wordsOf(c) / perPage), 0),
    });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  });
}

test('AC2: N = 34 in 4 chapters, each first written with 568 words, fits on a theme whose chapters round their last pages together', async () => {
  // review round 2, finding 2: changes of many words moved few pages, and the book overshot with no regeneration left
  const w = await world({ chapters: 4, pages: 34, words: firstThen(568), pagesOf: coursePages });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  if (!made.ok) return;
  assert.ok(made.rendered.pages >= 34 && made.rendered.pages <= 36, `${made.rendered.pages} pages`);
});

// Themes of other figures than the course theme's: [words a page, front and back pages, pages each chapter takes whatever its words]
for (const [perPage, front, chapterPages] of [[300, 6, 3], [400, 14, 2], [800, 10, 2]] as const) {
  for (const [writer, words] of [
    ['writes what it is asked', (_c: number, f: Json | undefined) => f!.targetWords],
    ['writes 568 words first', firstThen(568)],
    ['writes 30% short', (_c: number, f: Json | undefined) => Math.round(f!.targetWords * 0.7)],
    ['writes 30% over', (_c: number, f: Json | undefined) => Math.round(f!.targetWords * 1.3)],
  ] as const) {
    test(`AC2: words a page come from the book's renders: on a theme of ${perPage} words a page and ${chapterPages} pages a chapter, a writer that ${writer} fits N = 40 in 5 chapters`, async () => {
      const pagesOf = (content: Json) => front + content.body.chapters.reduce((n: number, c: Json) => n + chapterPages + Math.ceil(wordsOf(c) / perPage), 0);
      const w = await world({ chapters: 5, pages: 40, words, pagesOf });
      const made = await w.gen.attempt(w.job());
      assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
      if (!made.ok) return;
      assert.ok(made.rendered.pages >= 40 && made.rendered.pages <= 42, `${made.rendered.pages} pages`);
    });
  }
}

for (const [writer, words, renders, rewrites] of [
  ['writes what it is asked', (_c: number, f: Json | undefined) => f!.targetWords, 1, 0],
  ['writes 568 words first, within the writer\'s 20% of 490', firstThen(568), 1, 0],
  ['writes 30% over', (_c: number, f: Json | undefined) => Math.round(f!.targetWords * 1.3), 2, 6],
] as const) {
  test(`AC2: an outline of more chapters than N holds fails after ${renders} render${renders > 1 ? 's' : ''}, each chapter rewritten at most once: a writer that ${writer}`, async () => {
    // review round 2, Medium 3: N = 27 in 6 chapters (round(27/7) is 4) is 30 pages at least on the course theme
    const w = await world({ chapters: 6, pages: 27, words, pagesOf: coursePages });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, false);
    if (made.ok) return;
    assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind }, { stage: 'checking', kind: 'page-fit' });
    assert.match(made.failure.reason, /30 pages after \d renders.*its 6 chapters are as short as they can be/);
    assert.equal(w.of('render').length, renders);
    assert.equal(regenerationsOf(w).length, rewrites);
    for (const r of regenerationsOf(w)) assert.ok(r.feedback.targetWords <= 490, 'asked for the least words, or fewer of a writer that writes long');
  });
}

test('AC2: still outside N to N+2 after 6 fit renders, the attempt fails and never answers a book', async () => {
  // A book that swings from one side of N to N+2 to the other at every render
  const w = await world({ chapters: 4, pages: 40, words: (_c, f) => f!.targetWords, pagesOf: (_content, n) => (n % 2 ? 43 : 39) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.equal(w.of('render').length, 6);
  assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind }, { stage: 'checking', kind: 'page-fit' });
  assert.match(made.failure.reason, /39 pages after 6 renders/);
  const per = new Map<number, number>();
  for (const r of regenerationsOf(w)) per.set(r.ref.chapter, (per.get(r.ref.chapter) ?? 0) + 1);
  for (const [chapter, n] of per) assert.ok(n <= 2, `chapter ${chapter} regenerated ${n} times`);
});

test('AC2: with no regeneration left to spend, the attempt fails at once, before the 6th render', async () => {
  // a chapter of 4,000 words, each of whose cuts moves a page or two, which a chapter of 800 words or fewer cannot do: the book stays out
  const w = await world({ chapters: 1, pages: 24, words: firstThen(4000), pagesOf: (_content, n) => (n === 1 ? 40 : 38) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  assert.equal(regenerationsOf(w).length, 2);
  assert.equal(w.of('render').length, 3);
});

test('AC2: of the fit renders, only the one in N to N+2, the one read back, keeps its PDF', async () => {
  // review round 1, Medium 4
  const w = await world({ chapters: 3, pages: 24, words: firstThen(1000) });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, true);
  if (!made.ok) return;
  assert.ok(made.renders > 1);
  const rows = await query(`select name, bytes from generation_steps where job_id = $1 and name like 'render:%' order by name`, [job.jobId]);
  assert.deepEqual(rows.map((r) => [r.name, r.bytes !== null]), Array.from({ length: made.renders }, (_, i) => [`render:${i + 1}`, i + 1 === made.renders]));
  assert.deepEqual(await w.gen.attempt(job), made, 'and it is the one a later run answers');
});

for (const [label, after, imageCount, figures, held] of [
  ['gains', 3, 6, [[true], [true, true, false]], 6],
  ['loses', 1, 6, [[true], [true]], 5],
] as const) {
  test(`AC2: a fit rewrite whose chapter ${label} sections places the section pictures again in book order, up to m`, async () => {
    // Chapter 1 has 1 section; chapter 2, the one the fit rewrites, has 4 - after sections at its first write and `after` after it
    const w = await world({
      chapters: 2,
      imageCount,
      words: firstThen(1000),
      sections: (chapter, n) => (chapter === 0 ? 1 : n === 1 ? 4 - after : after),
      pagesOf: (_content, n) => (n === 1 ? 22 : 24),
    });
    const job = w.job(1, await w.gen.start(w.job().spec, POLICY));
    const made = await w.gen.attempt(job);
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.deepEqual(regenerationsOf(w).map((r) => r.ref.chapter), [1]);
    const placed = (made.content as Json).body.chapters.map((ch: Json) => ch.sections.map((s: Json) => s.figure !== null));
    assert.deepEqual(placed, figures);
    assert.equal(Object.keys(made.marks).length, held, 'every place the book has, up to m');
    const last = w.of('render').at(-1)!;
    assert.equal(last.pictures.size, held, 'the render is given the pictures placed, and no other');
    // review round 1, Medium 3: the rewritten chapter's section pictures are made again, from its new headings
    const byAsset = new Map(w.of('image').map((c) => [c.assetId, c.request]));
    const second = (made.content as Json).body.chapters[1].sections.filter((s: Json) => s.figure);
    assert.ok(second.length > 0);
    for (const s of second) {
      const request = byAsset.get(s.figure.image.asset)!;
      assert.match(request.description, / v2"/, 'drawn for the heading the section now has');
      assert.equal(s.figure.caption, s.heading);
    }
    if (label === 'gains') assert.deepEqual((await w.gen.status(job.jobId))!.images, { done: 6, total: 6 }, 'a picture a fit change adds is counted');
  });
}

// ---- AC3 ------------------------------------------------------------------------------------------------------------------------

test('AC3: a picture that fails is made again, up to 2 times; made on its third try, the attempt goes on', async () => {
  const w = await world({ image: (placeRef, n) => (placeRef === 'chapter-opener:2' && n < 3 ? 'fail' : undefined) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  const tries = w.of('image').filter((c) => c.request.placeRef === 'chapter-opener:2').map((c) => c.request.attempt);
  assert.deepEqual(tries, [1, 2, 3], 'each try is asked for as the next attempt, so the fake draws another picture');
});

test('AC3: a picture still failing after 2 more tries fails the attempt; no book goes on with a picture missing', async () => {
  const w = await world({ image: (placeRef) => (placeRef === 'chapter-opener:2' ? 'fail' : undefined), concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind, placeRef: made.failure.placeRef }, { stage: 'images', kind: 'picture', placeRef: 'chapter-opener:2' });
  assert.match(made.failure.reason, /test: no picture/);
  assert.equal(w.of('image').filter((c) => c.request.placeRef === 'chapter-opener:2').length, 3);
  assert.deepEqual(placesOf(w).at(-1), 'chapter-opener:2', 'no picture is asked for after it');
  assert.equal(w.of('render').length, 0);
});

// ---- AC4 ------------------------------------------------------------------------------------------------------------------------

test('AC4: as each step runs, status gives its stage and counts: chapters k of n, pictures k of m, m fixed once the outline is written', async () => {
  const seen: string[] = [];
  let jobId = '';
  let gen: Awaited<ReturnType<typeof world>>['gen'];
  const w = await world({
    chapters: 3,
    imageCount: 5,
    concurrency: 1,
    hook: async (call) => {
      if (call.step === 'guide') return;
      const s = await gen.status(jobId);
      const what = call.step === 'part' ? `part:${call.ref.kind === 'chapter' ? call.ref.chapter : 'back'}` : call.step === 'image' ? call.request.placeRef : call.step;
      seen.push(`${what} ${s?.attempt} ${s?.stage} ${s?.chapters.done}/${s?.chapters.total} ${s?.images.done}/${s?.images.total}`);
    },
  });
  gen = w.gen;
  assert.equal(await gen.status(randomUUID()), null, 'a job nobody started has no status');
  jobId = await gen.start(w.job().spec, POLICY);
  const job = w.job(1, jobId);
  await gen.attempt(job);
  assert.deepEqual(seen, [
    'outline 1 contents 0/0 0/0',
    'part:0 1 chapters 0/3 0/5',
    'part:1 1 chapters 1/3 0/5',
    'part:2 1 chapters 2/3 0/5',
    'part:back 1 chapters 3/3 0/5',
    'cover 1 images 3/3 0/5',
    'chapter-opener:1 1 images 3/3 1/5',
    'chapter-opener:2 1 images 3/3 2/5',
    'chapter-opener:3 1 images 3/3 3/5',
    'section-figure:1.1 1 images 3/3 4/5',
    'render 1 checking 3/3 5/5',
  ]);
  const running = { state: 'running', maxAttempts: 4, late: false };
  assert.deepEqual(await gen.status(jobId), { ...running, attempt: 1, stage: 'checking', chapters: { done: 3, total: 3 }, images: { done: 5, total: 5 } });

  seen.length = 0;
  await gen.attempt(w.job(2, jobId));
  assert.equal(seen[0], 'outline 2 contents 0/0 0/0', 'attempt 2 starts its stages and counts again');
  assert.deepEqual(await gen.status(jobId), { ...running, attempt: 2, stage: 'checking', chapters: { done: 3, total: 3 }, images: { done: 5, total: 5 } });
});

test('AC4: a failed attempt keeps its stage and counts and its failure; status shows no failure while the job still runs (p6-f03-17.m1 AC3)', async () => {
  const w = await world({ image: (placeRef) => (placeRef === 'chapter-opener:1' ? 'fail' : undefined), concurrency: 1 });
  const job = w.job(1, await w.gen.start(w.job().spec, POLICY));
  await w.gen.attempt(job);
  const s = await w.gen.status(job.jobId);
  assert.deepEqual(s, {
    state: 'running',
    maxAttempts: 4,
    late: false,
    attempt: 1,
    stage: 'images',
    chapters: { done: 3, total: 3 },
    images: { done: 1, total: 5 },
  });
  const [row] = await query('select failure from generation_attempts where job_id = $1', [job.jobId]);
  assert.deepEqual({ ...(row.failure as Json), reason: '' }, { stage: 'images', kind: 'picture', placeRef: 'chapter-opener:1', reason: '' }, 'the attempt row keeps the failure');
  const again = await w.gen.attempt(job);
  assert.equal(again.ok, false, 'a failed attempt run again answers its failure');
  assert.equal(w.of('image').filter((c) => c.request.placeRef === 'chapter-opener:1').length, 3, 'and runs nothing');
});

test('AC4: a run after a crash, reading back its finished steps, never moves a stage or a count back', async () => {
  // review round 1, Medium 7 (R6, R7): every write to an attempt's progress, logged by a trigger
  await query('create table attempt_log (n bigserial primary key, stage text, chapters_done integer, images_done integer)');
  await query(`create function log_attempt() returns trigger language plpgsql as $$
    begin insert into attempt_log (stage, chapters_done, images_done) values (new.stage, new.chapters_done, new.images_done); return new; end $$`);
  await query('create trigger log_attempt after update on generation_attempts for each row execute function log_attempt()');
  let writeCrashes = 0;
  let renderCrashes = 0;
  const w = await world({
    words: () => 1500,
    writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 2 && writeCrashes++ < 1 ? new Error('the worker died') : undefined),
    renderError: () => (renderCrashes++ < 1 ? new Error('the engine was killed') : undefined),
  });
  const job = w.job();
  await assert.rejects(w.gen.attempt(job), /the worker died/);
  await assert.rejects(w.gen.attempt(job), /the engine was killed/);
  assert.equal((await w.gen.attempt(job)).ok, true);
  const stages = ['contents', 'chapters', 'images', 'checking', 'files', 'ready'];
  const log = await query('select stage, chapters_done, images_done from attempt_log order by n');
  assert.ok(log.length > 0);
  for (let i = 1; i < log.length; i++) {
    const [a, b] = [log[i - 1], log[i]];
    const where = `write ${i}: ${JSON.stringify(a)} then ${JSON.stringify(b)}`;
    assert.ok(stages.indexOf(b.stage as string) >= stages.indexOf(a.stage as string), where);
    assert.ok((b.chapters_done as number) >= (a.chapters_done as number), where);
    assert.ok((b.images_done as number) >= (a.images_done as number), where);
  }
});

test('AC1: two runs of one attempt at once (a redelivery) go on with the same results: a step that lost the race takes the one kept', async () => {
  // review round 1, Medium 7 (R8): each run's writer answers another outline, and neither answers before both have asked
  let asked = 0;
  let both: () => void = () => {};
  const met = new Promise<void>((resolve) => (both = resolve));
  const w = await world({
    outline: (n) => ({ ...outlineAnswer('en', 3), title: `Book ${n}` }),
    hook: async (call) => {
      if (call.step !== 'outline') return;
      if (++asked === 2) both();
      await met;
    },
  });
  const job = w.job();
  const [one, two] = await Promise.all([w.gen.attempt(job), w.gen.attempt(job)]);
  assert.equal(w.of('outline').length, 2, 'both runs asked');
  assert.equal(one.ok && two.ok, true);
  assert.deepEqual(one, two);
  if (!one.ok) return;
  const [kept] = await query(`select result from generation_steps where job_id = $1 and name = 'outline'`, [job.jobId]);
  assert.equal((one.content as Json).cover.title, (kept.result as Json).title);
  for (const c of w.of('part')) assert.equal(c.outline.title, (kept.result as Json).title, 'every part is written from the outline kept');
});

// ---- AC5 ------------------------------------------------------------------------------------------------------------------------

test('AC5: every AI call, picture and render carries costRef {bookId, jobId, attempt}, and none runs inside a db.tx', async () => {
  const w = await world({ words: firstThen(1000) });
  const job = w.job(3);
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, true);
  assert.ok(w.of('render').length > 1, 'fit renders and rewrites are included');
  for (const c of w.calls) {
    assert.equal(c.inTx, false, `${c.step} inside a db.tx`);
    if (c.step !== 'guide') assert.deepEqual(c.costRef, { bookId: 'book-1', jobId: job.jobId, attempt: 3 }, c.step);
  }
});

test('AC5: an attempt called inside a db.tx is refused before any step runs', async () => {
  const w = await world();
  await assert.rejects(tx(() => w.gen.attempt(w.job())), /db\.tx/);
  assert.equal(w.calls.length, 0);
});

test('AC5: on the real writer (a fake text AI) and the real placeholder pictures, metering records every AI call, picture and render against the attempt', async () => {
  await metering.setup();
  await images.setup();
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
  let aiCalls = 0;
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'sk-test-secret-123456' }),
    adapter: fakeAdapter((request) => {
      aiCalls++;
      return request.purpose === 'outline' ? outlineAnswer('en', 1) : request.prompt.includes('back cover') ? backCoverAnswer('en') : chapterAnswer('en', 0);
    }),
    log: () => {},
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  let renders = 0;
  const render = async (_content: unknown, format: string, request: Json) => {
    renders++;
    await metering.record(request.costRef, 'render', { format, pages: 24 }, 0);
    return { bytes: Uint8Array.of(37, 80, 68, 70), pages: 24, overflows: [] };
  };
  const gen = await generation.createGeneration({ now: () => NOW, writer: createWriter({ ai }), images, layout: { imagePlaces }, render, ...UNREACHED });
  const jobId = randomUUID();
  const bookId = randomUUID();
  const spec = { owner: 'orders' as const, ownerRef: 'order-9', userId: 'user-9', bookId, profile: profileOf('en') as any, imageCount: 2, chapterCap: 7, presetId: null, author: 'Test Author' };
  const made = await gen.attempt({ jobId, attempt: 1, spec: { ...spec, profile: { ...spec.profile, pagesOrdered: 24 } } });
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  const rows = await query('select kind, cost_ref from metering_usage where book_id = $1 order by id', [bookId]);
  const kinds = rows.map((r) => r.kind as string);
  assert.ok(aiCalls >= 3, 'the outline, one chapter (asked again while off its word target), the back cover');
  assert.deepEqual(kinds.filter((k) => k === 'ai-text').length, aiCalls, 'each AI call');
  assert.deepEqual(kinds.filter((k) => k === 'image').length, 2, 'm = max(2, 1 + 1)');
  assert.deepEqual(kinds.filter((k) => k === 'render').length, renders);
  for (const r of rows) assert.deepEqual(r.cost_ref, { bookId, jobId, attempt: 1 }, r.kind as string);
});

// ---- The real engine: Typst 0.15.1 and the theme's fonts, the owner's one-time step (milestones §A) ----------------------------

const real = renderSettings(process.env);
const absent =
  real.binaryPath && real.fontDir && existsSync(real.binaryPath)
    ? false
    : "needs the real Typst 0.15.1 and the course theme fonts (milestones §A, the owner's setup): set RENDER_TYPST_PATH and RENDER_FONT_DIR";

/** Words as the writer counts them. */
const wordsIn = (x: unknown): number =>
  typeof x === 'string' ? x.split(/\s+/).filter(Boolean).length
    : Array.isArray(x) ? x.reduce((n: number, v) => n + wordsIn(v), 0)
    : x && typeof x === 'object' ? Object.entries(x).reduce((n: number, [k, v]) => (k === 'kind' ? n : n + wordsIn(v)), 0) : 0;

const sampleWords = chapterAnswer('en', 0).sections.flatMap((s: Json) => s.paragraphs).join(' ').split(/\s+/).filter(Boolean);
/**
 * A chapter of about `target` words as the writer counts them, the sample chapter's intro, summary and extras with a section for every
 * 350 words (1 to 8), its paragraphs filled with the sample's words: 365 words at the least.
 */
function chapterOf(chapter: number, target: number): Json {
  const part = chapterAnswer('en', chapter);
  const count = Math.max(1, Math.min(8, Math.round(target / 350)));
  const base = part.sections;
  part.sections = Array.from({ length: count }, (_, s) => ({ ...structuredClone(base[s % base.length]), heading: `Heading ${chapter + 1}.${s + 1} (${target})`, paragraphs: [] as string[] }));
  let need = Math.max(count * 10, target - wordsIn(part));
  for (let k = 0, s = 0; need > 0; s++) {
    const words = Array.from({ length: Math.min(need, 80) }, () => sampleWords[k++ % sampleWords.length]);
    part.sections[s % count].paragraphs.push(words.join(' '));
    need -= words.length;
  }
  return part;
}

/** The writers of the real fit matrix: each chapter's words at its first write (n = 1) and after, for the words asked. */
const WRITERS = {
  'writes what it is asked': (asked: number) => asked,
  'writes 30% short': (asked: number) => Math.round(asked * 0.7),
  'writes 30% over': (asked: number) => Math.round(asked * 1.3),
  'writes 568 words first': (asked: number, n: number) => (n === 1 ? 568 : asked),
} as const;

/** One attempt on the real render and the real placeholder pictures, m = max(7, 1 + chapters); the renders' pages, in order. */
async function realAttempt(pages: number, chapters: number, words: (asked: number, n: number) => number) {
  await metering.setup();
  await images.setup();
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
  const written = new Map<number, number>();
  const writer = {
    async outline() {
      return outlineAnswer('en', chapters);
    },
    async writePart(_spec: unknown, ref: Json, feedback?: Json) {
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 100 };
      const n = (written.get(ref.chapter) ?? 0) + 1;
      written.set(ref.chapter, n);
      const part = chapterOf(ref.chapter, words(feedback?.targetWords ?? 600, n));
      return { part, words: wordsIn(part) };
    },
  };
  const renders: number[] = [];
  const rendered = createRender({ engine: await checkEngine(real), inTx });
  const render: typeof rendered = async (content, format, request) => {
    const made = await rendered(content, format, request);
    renders.push(made.pages);
    return made;
  };
  const gen = await generation.createGeneration({ now: () => NOW, writer: writer as never, images, layout: { imagePlaces }, render, ...UNREACHED });
  const profile = { ...profileOf('en'), pagesOrdered: pages } as any;
  const made = await gen.attempt({ jobId: randomUUID(), attempt: 1, spec: { owner: 'orders', ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile, imageCount: 7, chapterCap: 12, presetId: null, author: 'Test Author' } });
  return { made, renders, rewrites: [...written.values()].reduce((a, n) => a + n - 1, 0) };
}

async function fitsOnTheRealRender(pages: number, chapters: number, words: (asked: number, n: number) => number) {
  const { made, renders } = await realAttempt(pages, chapters, words);
  assert.equal(made.ok, true, made.ok ? '' : `${made.failure.reason} (renders ${renders.join(', ')})`);
  if (!made.ok) return;
  assert.ok(made.rendered.pages >= pages && made.rendered.pages <= pages + 2, `${made.rendered.pages} pages`);
  assert.ok(renders.length <= 6, `renders ${renders.join(', ')}`);
  assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
  const pdf = Buffer.from(made.rendered.bytes).toString('latin1');
  assert.equal((pdf.match(/\/Subtype\s*\/Image/g) ?? []).length, Math.max(7, 1 + chapters), 'm pictures, each drawn');
}

// The real fit matrix (review round 2, Highs 1-2), on the approved course theme: four writers, at the outline's suggested chapter count
// (round(N/7), the writer's outline prompt) and at one fewer; every book fits in N to N+2 within 6 renders
for (const pages of [24, 28, 33, 34, 36, 40, 44, 48, 50, 60]) {
  const suggested = Math.max(1, Math.round(pages / 7));
  for (const chapters of [suggested, suggested - 1]) {
    for (const [writer, words] of Object.entries(WRITERS)) {
      test(`real engine, AC1-AC2: N = ${pages} in ${chapters} chapters, a writer that ${writer}, fits on the real render, every picture drawn`, { skip: absent }, () =>
        fitsOnTheRealRender(pages, chapters, words),
      );
    }
  }
}

test('real engine, review round 2 finding 2: N = 34 in 4 chapters, each first written with 568 words, fits', { skip: absent }, () =>
  fitsOnTheRealRender(34, 4, WRITERS['writes 568 words first']),
);

for (const [writer, words] of [['writes what it is asked', WRITERS['writes what it is asked']], ['writes 30% over', WRITERS['writes 30% over']]] as const) {
  test(`real engine, review round 2 Medium 3: N = 33 in 7 chapters, which it cannot hold, fails after at most 2 renders, each chapter rewritten at most once (${writer})`, { skip: absent }, async () => {
    const { made, renders, rewrites } = await realAttempt(33, 7, words);
    assert.equal(made.ok, false);
    if (made.ok) return;
    assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind }, { stage: 'checking', kind: 'page-fit' });
    assert.match(made.failure.reason, /its 7 chapters are as short as they can be/);
    assert.ok(renders.length <= 2, `renders ${renders.join(', ')}`);
    assert.ok(rewrites <= 7, `${rewrites} rewrites`);
  });
}

// ---- p6-f03-10-attempt-makes-book.m1-gathered -----------------------------------------------------------------------------------

// AC4 (round 2, Medium 5): the pictures a fit rewrite makes again. Chapter 2 has 1 section at its first write and 3 after the fit's
// rewrite, with m = 6: its section 2.1 is drawn again for its new heading, and 2.2 is a new place, both while the attempt is at `checking`
const REWRITTEN = {
  chapters: 2,
  imageCount: 6,
  words: firstThen(1000),
  sections: (chapter: number, n: number) => (chapter === 0 ? 1 : n === 1 ? 1 : 3),
  pagesOf: (_content: Json, n: number) => (n === 1 ? 22 : 24),
};
const afterRewrite = ['section-figure:2.1', 'section-figure:2.2'];

test('AC4: a picture made again after a fit rewrite is retried like any other: made on its third try, the attempt goes on', async () => {
  // the second call for 2.1 is its remake, the first for 2.2 its first make: both fail twice
  const failing = (placeRef: string, n: number) => (placeRef === 'section-figure:2.1' ? n >= 2 && n <= 3 : placeRef === 'section-figure:2.2' ? n <= 2 : false);
  const w = await world({ ...REWRITTEN, image: (placeRef, n) => (failing(placeRef, n) ? 'fail' : undefined) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.deepEqual(regenerationsOf(w).map((r) => r.ref.chapter), [1], 'the fit rewrote chapter 2 once');
  for (const placeRef of afterRewrite) {
    const tries = w.of('image').filter((c) => c.request.placeRef === placeRef).map((c) => c.request.attempt);
    assert.deepEqual(tries.slice(-3), [1, 2, 3], `${placeRef}: each try asked for as the next attempt`);
  }
  assert.equal(w.of('image').filter((c) => c.request.placeRef === 'section-figure:2.1').length, 1 + 3, 'made once before the rewrite, three tries after');
});

test('AC4: a picture made again after a fit rewrite that still fails after 2 more tries fails the attempt at stage checking, naming its place', async () => {
  const w = await world({ ...REWRITTEN, image: (placeRef) => (placeRef === 'section-figure:2.2' ? 'fail' : undefined) });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind, placeRef: made.failure.placeRef }, { stage: 'checking', kind: 'picture', placeRef: 'section-figure:2.2' });
  assert.match(made.failure.reason, /3 tries/);
  assert.equal(w.of('image').filter((c) => c.request.placeRef === 'section-figure:2.2').length, 3, 'one make, and two more tries');
  const [row] = await query('select stage, failure from generation_attempts where job_id = $1', [job.jobId]);
  assert.deepEqual({ stage: row.stage, failure: (row.failure as Json).stage }, { stage: 'checking', failure: 'checking' }, 'the row and its failure agree');
  assert.equal(w.of('render').length, 1, 'no render after it');
});

test("AC4: every picture made again after a fit rewrite carries the attempt's costRef, and runs outside a db.tx", async () => {
  const w = await world(REWRITTEN);
  const job = w.job(2);
  assert.equal((await w.gen.attempt(job)).ok, true);
  const again = w.of('image').filter((c) => afterRewrite.includes(c.request.placeRef));
  assert.equal(again.length, 3, '2.1 before and after the rewrite, and the new 2.2');
  for (const c of again) {
    assert.deepEqual(c.costRef, { bookId: 'book-1', jobId: job.jobId, attempt: 2 }, c.request.placeRef);
    assert.equal(c.inTx, false);
  }
});

// AC5 (round 2, Low 6)
test('AC5: a run after a crash in the pictures, reading back the ones it made, never moves the count of pictures done back', async () => {
  // every write to an attempt's progress, logged by a trigger: the run after the crash starts its count again from the first picture
  await query('create table attempt_log (n bigserial primary key, stage text, images_done integer)');
  await query(`create function log_attempt() returns trigger language plpgsql as $$
    begin insert into attempt_log (stage, images_done) values (new.stage, new.images_done); return new; end $$`);
  await query('create trigger log_attempt after update on generation_attempts for each row execute function log_attempt()');
  let crashes = 0;
  const w = await world({ image: (placeRef) => (placeRef === 'chapter-opener:3' && crashes++ < 1 ? new Error('the image service died') : undefined), concurrency: 1 });
  const job = w.job();
  await assert.rejects(w.gen.attempt(job), /the image service died/);
  const before = await query('select max(images_done) as most from attempt_log');
  assert.equal(before[0].most, 3, 'the cover and two openers were made before the crash');
  assert.equal((await w.gen.attempt(job)).ok, true);
  const log = await query('select stage, images_done from attempt_log order by n');
  for (let i = 1; i < log.length; i++) {
    assert.ok((log[i].images_done as number) >= (log[i - 1].images_done as number), `write ${i}: ${JSON.stringify(log[i - 1])} then ${JSON.stringify(log[i])}`);
  }
  assert.equal(log.at(-1)!.images_done, 5);
});

// AC6 (f1 round 1, Medium 1): the finding's inputs. N = 34 in 6 chapters, a writer that writes what it is asked, the first plan's 773
// words a chapter, and a theme on which a chapter is 4 pages up to 800 words and a page more for every 450: 7 front and back pages, so
// the renders are the finding's real ones, 31, 37, 37, 37, 35
const theme450 = (content: Json): number => 7 + content.body.chapters.reduce((n: number, c: Json) => n + 4 + Math.max(0, Math.ceil((wordsOf(c) - 800) / 450)), 0);

test('AC6: a change that loses pages never rewrites a chapter of 800 words or fewer, whose cut cannot move a page (N = 34 in 6 chapters)', async () => {
  const last: number[] = [];
  const cuts: { chapter: number; from: number; to: number }[] = [];
  const w = await world({
    chapters: 6,
    pages: 34,
    pagesOf: theme450,
    // m8: the first plan no longer asks 773 words a chapter (it asks 490 and 895, which land on this theme), so the writer writes the
    // finding's 773 at each chapter's first write, and then what it is asked
    words: (chapter, f, n) => {
      const got = n === 1 ? 773 : f!.targetWords;
      if (last[chapter] !== undefined && got < last[chapter]) cuts.push({ chapter, from: last[chapter], to: got });
      last[chapter] = got;
      return got;
    },
  });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  if (!made.ok) return;
  assert.ok(made.rendered.pages >= 34 && made.rendered.pages <= 36);
  assert.ok(cuts.length > 0, 'the book first overshoots, so some chapter is cut');
  for (const c of cuts) assert.ok(c.from > 800, `chapter ${c.chapter + 1} of ${c.from} words cut to ${c.to}: no page moves`);
  assert.ok(made.renders <= 4, `${made.renders} renders`);
});

test('AC6: to lose pages, the chapters that can lose a page come before any with more regenerations left', () => {
  // chapters 3 and 4 have used one regeneration each; 1 and 2 have both, but are 773 words, which come after the chapters over 800 words
  const targets = wordTargets(30, [24, 26], 580, [773, 773, 2400, 2400], [2, 2, 1, 1]);
  assert.deepEqual(targets.map((t) => t.chapter).sort(), [2, 3]);
  // m2: 640 words, not 773, in the next two: since p6-f03-05b.m1 the course theme sets a chapter of 773 words on 5 pages, and of 490 on 4
  assert.deepEqual(wordTargets(30, [24, 26], 580, [640, 640, 640, 640], [2, 2, 2, 2]), [], 'nothing to cut: no chapter can lose a page');
  // a chapter just over the 4 pages can lose one
  assert.deepEqual(wordTargets(27, [24, 26], 580, [900, 640], [2, 2]), [{ chapter: 0, targetWords: 490 }]);
});

// AC7 (f1 round 1, Medium 2): the finding's inputs. Recorded, not fixed: the first writes' bias is not learnt
test('AC7: a one-chapter book of N = 50 with a writer 30% over runs out of changes: the bias of the first writes is not learnt, on purpose', async () => {
  // 6 front and back pages, a chapter 4 pages up to 800 words and a page more for every 550: the finding's real renders, 66, 62, 53.
  // `askFor` learns from the fit changes' answers only. The first writes were asked the first plan (a guess from the theme's figures),
  // and a writer that does not follow it (the sample chapter's 568 words whatever it is asked, review round 2, finding 2) would show a
  // bias that is not one: its later answers would be asked for far too much. A one-chapter outline is far from the suggested round(N/7),
  // and the book has 2 regenerations; the fit is for the outlines the writer is asked for (N = 40 in 1 chapter fits, below).
  const model = (content: Json) => 6 + content.body.chapters.reduce((n: number, c: Json) => n + 4 + Math.max(0, Math.ceil((wordsOf(c) - 800) / 550)), 0);
  const asks: number[] = [];
  // m8: the first plan now asks 20,475 words (m8.m1: 50 + 1 - 7 pages, 3,475 for 10 and 500 a page past them; m8 asked 19,900 on
  // 2,900 for 10), so the first write is the finding's: 30% over the 24,070 words the first plan asked before
  const w = await world({ chapters: 1, pages: 50, words: (_c, f, n) => (asks.push(f!.targetWords), Math.round((n === 1 ? 24070 : f!.targetWords) * 1.3)), pagesOf: model });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual(w.of('render').map((c) => model(c.content)), [66, 62, 53]);
  assert.deepEqual(asks, [20475, 22591, 18464]);
  assert.match(made.failure.reason, /53 pages after 3 renders.*no chapter has a regeneration left/);
  for (const bias of [1.3, 1, 0.7]) {
    const again = await world({ chapters: 1, pages: 40, words: (_c, f) => Math.round(f!.targetWords * bias), pagesOf: model });
    const book = await again.gen.attempt(again.job());
    assert.equal(book.ok, true, `N = 40, ${bias}: ${book.ok ? '' : book.failure.reason}`);
  }
});

// AC8 (f1 round 1, Medium 3): mutants F20, F3, F24
test('AC8: a book over N+2 pages after a growth change asks the chapters that can lose pages for fewer words, not every chapter for the least (F20)', async () => {
  // N = 24 in 7 chapters, each first asked 490. The first render is 5 pages short: chapters 7 and 6 grow, and the book then overshoots
  // by 4. Chapters 1 to 5 were asked 490 and cannot lose a page; chapters 6 and 7 can, so the others' being at the least must not decide
  const w = await world({ chapters: 7, pages: 24, words: (_c, f) => f!.targetWords, pagesOf: (_content, n) => (n === 1 ? 20 : n === 2 ? 30 : 25), concurrency: 1 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.deepEqual(
    regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]),
    [[6, 490 + 3 * 580], [5, 490 + 2 * 580], [6, 1343], [5, 1059]],
    'grown by 3 and 2 pages; then cut by the 3 and 2 pages that 10 pages for 2,900 words (296 words a page) say they hold',
  );
});

test("AC8: words a page come from every change between the book's renders, by least squares, not from the last change alone (F3)", () => {
  // The start figure, 580 words for 1 page; then +1,160 words for +2 pages, then +300 words for +1 page (a chapter's last page filled):
  // (580^2 + 1160^2 + 300^2) / (580 + 1160 x 2 + 300) = 553.75. The last change alone says 300
  const perPage = wordsPerPage([
    { words: 10000, pages: 30 },
    { words: 11160, pages: 32 },
    { words: 11460, pages: 33 },
  ]);
  assert.ok(Math.abs(perPage - 553.75) < 0.01, `${perPage}`);
  assert.equal(wordsPerPage([{ words: 10000, pages: 30 }]), 580, 'no change yet: the start figure');
});

test('AC8: one render moves the words a page at most threefold down as well as up (F24)', () => {
  // +100 words moved +30 pages: (580^2 + 100^2) / (580 + 100 x 30) = 96.8 words a page; at most a third of 580 is 193.33
  const down = wordsPerPage([
    { words: 10000, pages: 30 },
    { words: 10100, pages: 60 },
  ]);
  assert.ok(Math.abs(down - 580 / 3) < 0.01, `${down}`);
  const up = wordsPerPage([
    { words: 10000, pages: 30 },
    { words: 20000, pages: 31 },
  ]);
  assert.ok(Math.abs(up - 580 * 3) < 0.01, `${up}`);
});

// ---- p6-f03-10-attempt-makes-book.m3-parallel-writes ----------------------------------------------------------------------------
// The attempt writes its parts, makes its pictures and writes a fit's chapters again several at a time, at most `concurrency` at once
// (`GENERATION_CONCURRENCY`, default 6). Each call is held a set time by the fakes' hook, which counts the calls under way at once.

/**
 * Each part write and picture held `ms(call)`, with the calls under way at once counted by kind, and when each began and ended. With
 * `gate`, a call first waits, up to 2 s, until `gate` calls of its kind are under way, so a test of how many run at once does not hang on
 * how soon each begins.
 */
function held(ms: (call: Call) => number, gate = 0) {
  const busy = { part: 0, image: 0 };
  const most = { part: 0, image: 0 };
  const spans: { call: Call; start: number; end: number }[] = [];
  const hook = async (call: Call) => {
    if (call.step !== 'part' && call.step !== 'image') return;
    const kind = call.step;
    most[kind] = Math.max(most[kind], ++busy[kind]);
    for (const until = performance.now() + 2000; busy[kind] < gate && performance.now() < until; ) await sleep(5);
    const start = performance.now();
    await sleep(ms(call));
    busy[kind]--;
    spans.push({ call, start, end: performance.now() });
  };
  /** From the first of `calls` beginning to the last ending, in ms. */
  const wall = (calls: Call[]) => {
    const of = spans.filter((s) => calls.includes(s.call));
    return Math.max(...of.map((s) => s.end)) - Math.min(...of.map((s) => s.start));
  };
  /** The most of `calls` under way at once. */
  const atOnce = (calls: Call[]) => {
    const of = spans.filter((s) => calls.includes(s.call));
    return Math.max(...of.map((a) => of.filter((b) => b.start <= a.start && a.start < b.end).length));
  };
  return { hook, most, wall, atOnce, spans };
}

/**
 * A stage of `calls` calls of DELAY ms each, in `waves` (ceil(calls/k) when k at a time): at least waves x DELAY, and at most 4 x DELAY
 * more (the margin: the steps' database work between waves, on a loaded machine; round 1 measured 457-500 ms for 3 waves at load 12).
 * Each test's calls are enough more than waves + 4 that one after another does not fit the margin.
 */
const DELAY = 150;
function inWaves(wall: number, calls: number, waves: number, what: string) {
  assert.ok(calls > waves + 4, `${what}: ${calls} calls one after another must take longer than the margin allows`);
  assert.ok(wall >= waves * DELAY - 5, `${what}: ${Math.round(wall)} ms, under ${waves} x ${DELAY}: too many at once`);
  assert.ok(wall <= (waves + 4) * DELAY, `${what}: ${Math.round(wall)} ms, over (${waves} + 4) x ${DELAY}; one after another takes ${calls * DELAY}`);
}

const firstWrites = (w: Awaited<ReturnType<typeof world>>) => w.of('part').filter((c) => c.n === 1);

test('m3 AC1: with concurrency 4, the 12 first writes and the 12 pictures each take ceil(12/4) x the call time, 4 at a time', async () => {
  const h = held(() => DELAY);
  const w = await world({ chapters: 11, imageCount: 12, chapterCap: 12, pagesOf: () => 24, concurrency: 4, hook: h.hook });
  // the most at once is checked apart (m3 AC4), with every call held until the others have begun: here the time is the point
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.equal(firstWrites(w).length, 12, '11 chapters and the back cover');
  assert.equal(w.of('image').length, 12);
  assert.ok(h.most.part <= 4 && h.most.image <= 4, `never more than 4 at once: ${JSON.stringify(h.most)}`);
  inWaves(h.wall(firstWrites(w)), 12, Math.ceil(12 / 4), 'the first writes');
  inWaves(h.wall(w.of('image')), 12, Math.ceil(12 / 4), 'the pictures');
});

test("m3 AC1: a fit change writes its first chapter alone, to learn the writer's bias, then the others 4 at a time; each chapter's regenerations are its own", async () => {
  const h = held(() => DELAY);
  // 30 pages short of N = 48: every one of the 8 chapters grows, then the book fits
  const w = await world({ chapters: 8, pages: 48, imageCount: 9, chapterCap: 8, pagesOf: (_c, n) => (n === 1 ? 18 : 48), concurrency: 4, hook: h.hook });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  if (!made.ok) return;
  const again = regenerationsOf(w);
  assert.equal(again.length, 8, 'each chapter written again once');
  assert.equal(new Set(again.map((c) => c.ref.chapter)).size, 8);
  assert.ok(again.slice(1).every((c) => h.spans.find((s) => s.call === c)!.start >= h.spans.find((s) => s.call === again[0])!.end), 'the first alone');
  assert.ok(h.atOnce(again) <= 4 && h.atOnce(again) > 1, `${h.atOnce(again)} at once`);
  inWaves(h.wall(again), 8, 1 + Math.ceil(7 / 4), 'the fit change');
  assert.deepEqual(made.regenerations, Object.fromEntries(again.map((c) => [`chapter:${c.ref.chapter}`, 1])));
});

test("m3 AC1: a check round's rewrites run 4 at a time, after the first alone, each kept in its place; then the book is checked again", async () => {
  const h = held(() => DELAY);
  const w = await world({ chapters: 8, imageCount: 9, chapterCap: 8, pagesOf: () => 24, concurrency: 4, hook: h.hook });
  const rounds: number[] = [];
  const failure = { stage: 'checking' as const, kind: 'check' as const, reason: 'test: the judge failed it' };
  const made = await w.checked(w.job(), async (_made, round) => {
    rounds.push(round);
    if (round > 0) return { checkRecord: { round } } as any;
    return { failure, rewrite: Array.from({ length: 8 }, (_, chapter) => ({ partRef: { kind: 'chapter' as const, chapter }, failure })) };
  });
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  if (!made.ok) return;
  assert.deepEqual(rounds, [0, 1], 'checked again after the rewrites');
  const again = regenerationsOf(w);
  assert.deepEqual(again.map((c) => c.ref.chapter).sort(), [0, 1, 2, 3, 4, 5, 6, 7], 'each chapter the check failed written again once');
  assert.ok(again.slice(1).every((c) => h.spans.find((s) => s.call === c)!.start >= h.spans.find((s) => s.call === again[0])!.end), 'the first alone');
  assert.ok(h.atOnce(again) <= 4 && h.atOnce(again) > 1, `${h.atOnce(again)} at once`);
  inWaves(h.wall(again), 8, 1 + Math.ceil(7 / 4), "the check round's rewrites");
  const c = made.content as Json;
  assert.deepEqual(c.body.chapters.map((ch: Json) => ch.sections[0].heading), Array.from({ length: 8 }, (_, i) => `Heading ${i + 1}.1 v2`), 'each chapter its rewrite, in its place');
});

test('m3 AC1: at concurrency 4 the style guide is asked once, by the first picture, and shared by the pictures under way beside it', async () => {
  const h = held(() => 30, 4);
  // the guide answers slowly, so the pictures begun beside the first are under way before it answers
  const hook = async (call: Call) => (call.step === 'guide' ? sleep(100) : h.hook(call));
  const w = await world({ chapters: 6, imageCount: 8, chapterCap: 6, pagesOf: () => 24, concurrency: 4, hook });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.equal(h.most.image, 4, 'the pictures 4 at a time');
  assert.equal(w.of('guide').length, 1, 'one style guide');
  assert.ok(w.of('image').every((c) => c.guide.guideId === 'guide-book-1'));
});

test('m3 AC2: whatever order the calls finish in, the chapters are kept in chapter order and each picture in its place, as at concurrency 1', async () => {
  const places = ['cover', ...Array.from({ length: 6 }, (_, i) => `chapter-opener:${i + 1}`), 'section-figure:1.1', 'section-figure:1.2'];
  // the later a part or a place, the sooner its call answers
  const reversed = (call: Call) => (call.step === 'part' ? (call.ref.kind === 'chapter' ? 10 - call.ref.chapter : 0) * 15 : 200 - 15 * places.indexOf(call.request.placeRef));
  const books: string[] = [];
  for (const concurrency of [1, 3]) {
    const h = held(reversed);
    const w = await world({ chapters: 6, imageCount: 9, chapterCap: 6, pagesOf: () => 24, concurrency, hook: h.hook });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
    if (!made.ok) return;
    assert.ok(h.most.part <= concurrency && (concurrency === 1 || h.most.part > 1), `${h.most.part} at once`);
    const c = made.content as Json;
    assert.deepEqual(c.body.chapters.map((ch: Json) => ch.intro.split(' (')[0]), ['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5', 'Chapter 6']);
    assert.match(c.cover.image.asset, /-cover-/);
    c.body.chapters.forEach((ch: Json, i: number) => assert.match(ch.openerImage.asset, new RegExp(`-chapter-opener:${i + 1}-`)));
    assert.match(c.body.chapters[0].sections[1].figure.image.asset, /-section-figure:1\.2-/);
    assert.deepEqual(Object.keys(made.marks), places, 'the marks in book order');
    // the same book, its asset ids read as their places
    books.push(JSON.stringify(c).replace(/asset-[0-9a-f-]+-\d+-([a-z-]+(?::[\d.]+)?)-\d+-\d+/g, '$1'));
  }
  assert.equal(books[1], books[0]);
});

test('m3 AC2: after a crash in one write of several under way, the writes that finished are not run again; the rest go on', async () => {
  let crashes = 0;
  // the 3 begin together; chapter 1 fails at once, the other two answer after it
  const h = held((call) => (call.step === 'part' && call.ref.chapter === 1 ? 0 : 60), 3);
  const w = await world({
    chapters: 6,
    chapterCap: 6,
    pagesOf: () => 24,
    concurrency: 3,
    hook: h.hook,
    writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 1 && crashes++ < 1 ? new Error('the worker died') : undefined),
  });
  const job = w.job();
  await assert.rejects(w.gen.attempt(job), /the worker died/);
  const firstRun = w.of('part').map((c) => c.ref.chapter);
  assert.deepEqual([...firstRun].sort(), [0, 1, 2], 'the 3 under way finish; no write begins after the crash');
  assert.equal((await w.gen.attempt(job)).ok, true);
  const parts = w.of('part').map((c) => (c.ref.kind === 'chapter' ? c.ref.chapter : 'back'));
  assert.deepEqual(parts.slice(3).sort(), [1, 3, 4, 5, 'back'].sort(), 'chapters 0 and 2 are read back; chapter 1 is written again');
  const [{ n }] = await query(`select count(*)::int as n from generation_steps where job_id = $1 and name like 'chapter:%'`, [job.jobId]);
  assert.equal(n, 6, 'one kept write a chapter');
});

test('m3 AC2: at concurrency 3, metering records each AI call, picture and render once (the real writer, a fake text AI, the real placeholder)', async () => {
  await metering.setup();
  await images.setup();
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
  let aiCalls = 0;
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'sk-test-secret-123456' }),
    adapter: fakeAdapter(async (request) => {
      aiCalls++;
      await sleep(20);
      if (request.purpose === 'outline') return outlineAnswer('en', 4);
      if (request.prompt.includes('back cover')) return backCoverAnswer('en');
      const chapter = Number(/Write chapter (\d+)/.exec(request.prompt)?.[1] ?? 1) - 1;
      return chapterAnswer('en', chapter);
    }),
    log: () => {},
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  let renders = 0;
  const render = async (_content: unknown, format: string, request: Json) => {
    renders++;
    await metering.record(request.costRef, 'render', { format, pages: 24 }, 0);
    return { bytes: Uint8Array.of(37, 80, 68, 70), pages: 24, overflows: [] };
  };
  const gen = await generation.createGeneration({ now: () => NOW, writer: createWriter({ ai }), images, layout: { imagePlaces }, render, ...UNREACHED, concurrency: 3 });
  const jobId = randomUUID();
  const bookId = randomUUID();
  const profile = { ...profileOf('en'), pagesOrdered: 24 } as any;
  const made = await gen.attempt({ jobId, attempt: 1, spec: { owner: 'orders', ownerRef: 'order-9', userId: 'user-9', bookId, profile, imageCount: 6, chapterCap: 7, presetId: null, author: 'Test Author' } });
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  const rows = await query('select kind, cost_ref from metering_usage where book_id = $1 order by id', [bookId]);
  const kinds = rows.map((r) => r.kind as string);
  assert.ok(aiCalls >= 6, 'the outline, 4 chapters, the back cover');
  assert.equal(kinds.filter((k) => k === 'ai-text').length, aiCalls, 'each AI call once');
  assert.equal(kinds.filter((k) => k === 'image').length, 6, 'each picture once: m = max(6, 1 + 4)');
  assert.equal(kinds.filter((k) => k === 'render').length, renders);
  for (const r of rows) assert.deepEqual(r.cost_ref, { bookId, jobId, attempt: 1 }, r.kind as string);
});

test("m3 AC3: a write that fails fails only itself: the writes under way finish and are kept, the attempt fails naming that part", async () => {
  // the 3 begin together; chapter 1 fails at once, the other two answer after it
  const h = held((call) => (call.step === 'part' && call.ref.chapter === 1 ? 0 : 60), 3);
  const w = await world({
    chapters: 6,
    chapterCap: 6,
    concurrency: 3,
    hook: h.hook,
    writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 1 ? new WriterError('invalid-answer', 'no valid answer') : undefined),
  });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual({ ...made.failure, reason: '' }, { stage: 'chapters', kind: 'writer', partRef: { kind: 'chapter', chapter: 1 }, reason: '' });
  assert.deepEqual(w.of('part').map((c) => c.ref.chapter).sort(), [0, 1, 2], 'no write begins after the failure');
  const kept = await query(`select name from generation_steps where job_id = $1 and name like 'chapter:%' order by name`, [job.jobId]);
  assert.deepEqual(kept.map((r) => r.name), ['chapter:0:0', 'chapter:2:0'], 'the other writes under way are kept');
  assert.equal(w.of('image').length, 0);
});

test('m3 AC3: when two writes fail, the attempt names the first in book order, even when a later one fails first', async () => {
  // the 3 begin together; chapter 2 fails at once, chapter 0 only after chapter 1 has answered
  const h = held((call) => (call.step !== 'part' ? 0 : call.ref.chapter === 2 ? 0 : call.ref.chapter === 0 ? 120 : 40), 3);
  const w = await world({
    chapters: 6,
    chapterCap: 6,
    concurrency: 3,
    hook: h.hook,
    writeError: (ref) => (ref.kind === 'chapter' && (ref.chapter === 0 || ref.chapter === 2) ? new WriterError('invalid-answer', `no valid answer for ${ref.chapter}`) : undefined),
  });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, false);
  if (made.ok) return;
  const ended = h.spans.filter((s) => s.call.step === 'part').sort((a, b) => a.end - b.end).map((s) => s.call.ref.chapter);
  assert.deepEqual(ended, [2, 1, 0], 'chapter 2 failed first in time');
  assert.deepEqual(made.failure.partRef, { kind: 'chapter', chapter: 0 });
  assert.match(made.failure.reason, /no valid answer for 0/);
  const kept = await query(`select name from generation_steps where job_id = $1 and name like 'chapter:%'`, [job.jobId]);
  assert.deepEqual(kept.map((r) => r.name), ['chapter:1:0'], 'the write that answered is kept');
});

test('m3 AC3: a picture that fails fails only itself: its tries are its own, the pictures under way are kept, the attempt fails naming its place', async () => {
  const h = held(() => 30, 3);
  const w = await world({ chapters: 6, chapterCap: 6, imageCount: 7, pagesOf: () => 24, concurrency: 3, hook: h.hook, image: (placeRef) => (placeRef === 'chapter-opener:2' ? 'fail' : undefined) });
  const job = w.job();
  const made = await w.gen.attempt(job);
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind, placeRef: made.failure.placeRef }, { stage: 'images', kind: 'picture', placeRef: 'chapter-opener:2' });
  const tries = (placeRef: string) => w.of('image').filter((c) => c.request.placeRef === placeRef).map((c) => c.request.attempt);
  assert.deepEqual(tries('chapter-opener:2'), [1, 2, 3]);
  for (const placeRef of new Set(placesOf(w))) if (placeRef !== 'chapter-opener:2') assert.deepEqual(tries(placeRef), [1], `${placeRef} made once`);
  const kept = await query(`select name from generation_steps where job_id = $1 and name like 'picture:%'`, [job.jobId]);
  assert.deepEqual(kept.map((r) => r.name).sort(), [...new Set(placesOf(w))].filter((p) => p !== 'chapter-opener:2').map((p) => `picture:${p}`).sort(), 'every other picture made is kept');
  assert.ok(kept.length >= 2, 'the cover and the first opener, under way beside it');
  assert.equal(w.of('render').length, 0);
});

test('m3 AC4: GENERATION_CONCURRENCY is read and checked at start-up: a whole number, 1 or more, default 6', async () => {
  assert.deepEqual(generation.settingsFromEnv({}), { concurrency: 6 });
  assert.deepEqual(generation.settingsFromEnv({ GENERATION_CONCURRENCY: '  ' }), { concurrency: 6 }, 'blank is not set');
  assert.deepEqual(generation.settingsFromEnv({ GENERATION_CONCURRENCY: '1' }), { concurrency: 1 });
  assert.deepEqual(generation.settingsFromEnv({ GENERATION_CONCURRENCY: '12' }), { concurrency: 12 });
  for (const bad of ['0', '-2', '2.5', 'six', '1e3x', '3 4', '1e3', '0x10']) {
    assert.throws(() => generation.settingsFromEnv({ GENERATION_CONCURRENCY: bad }), /GENERATION_CONCURRENCY must be a whole number, 1 or more/, bad);
  }
  let defined = 0;
  const jobs = { defineQueue: async () => void defined++, enqueue: async () => {} };
  for (const bad of [0, -1, 1.5, Number.NaN]) {
    await assert.rejects(
      generation.createGeneration({ ...UNREACHED, jobs, now: () => NOW, concurrency: bad } as unknown as generation.GenerationDeps),
      /concurrency must be a whole number, 1 or more/,
      String(bad),
    );
  }
  assert.equal(defined, 0, 'refused before its queue is defined');
});

test('m3 AC4: without a setting an attempt writes and draws 6 at a time', async () => {
  const h = held(() => 40, 6);
  // 12 parts and 12 pictures: two waves of 6 each
  const w = await world({ chapters: 11, imageCount: 12, chapterCap: 12, pagesOf: () => 24, hook: h.hook });
  assert.equal((await w.gen.attempt(w.job())).ok, true);
  assert.deepEqual(h.most, { part: 6, image: 6 });
});

test("m3 AC4: concurrency 1 gives today's order of calls, one after another, whatever each call's time", async () => {
  const h = held((call) => (call.step === 'part' && call.ref.kind === 'chapter' ? (5 - call.ref.chapter) * 20 : 10));
  const w = await world({ chapters: 4, imageCount: 6, chapterCap: 4, words: firstThen(1000), concurrency: 1, hook: h.hook });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.deepEqual(h.most, { part: 1, image: 1 });
  const first = w.calls.filter((c) => c.step === 'part' || c.step === 'image').slice(0, 11);
  assert.deepEqual(
    first.map((c) => (c.step === 'part' ? `part:${c.ref.kind === 'chapter' ? c.ref.chapter : 'back'}` : c.request.placeRef)),
    ['part:0', 'part:1', 'part:2', 'part:3', 'part:back', 'cover', 'chapter-opener:1', 'chapter-opener:2', 'chapter-opener:3', 'chapter-opener:4', 'section-figure:1.1'],
  );
  assert.ok(regenerationsOf(w).length > 0, 'a fit change runs too');
});

// ---- p6-f03-10-attempt-makes-book.m7-rewrite-k-at-a-time-test -------------------------------------------------------------------
// A fit change's and a check round's rewrites after the first, held as the m3 AC4 tests hold the first writes and the pictures: each
// waits until k are under way, so the most at once is k exactly, not a bound on the time (`inWaves`) that a smaller run still meets.

/**
 * `held(ms, k)` for the rewrites only (a chapter's writes after its first), and only after the first rewrite: that one is written
 * alone, so held until k were under way it would wait out the gate. Every other call runs as it comes.
 */
function rewritesHeld(k: number) {
  const h = held(() => 30, k);
  let first = true;
  const hook = (call: Call) => {
    if (call.step !== 'part' || call.ref.kind !== 'chapter' || call.n === 1) return;
    if (first) return void (first = false);
    return h.hook(call);
  };
  return { ...h, hook };
}

test("m7 AC1: a fit change's rewrites after the first run exactly k at once: 6 chapters at concurrency 3, in 2 runs of 3", async () => {
  const h = rewritesHeld(3);
  // 1 + 2 x 3 chapters, every one grown by the fit change, so each run after the first is a full k
  const w = await world({ chapters: 7, pages: 48, imageCount: 8, chapterCap: 7, pagesOf: (_c, n) => (n === 1 ? 18 : 48), concurrency: 3, hook: h.hook });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  const again = regenerationsOf(w);
  assert.equal(again.length, 7, 'each chapter written again once');
  assert.equal(h.spans.length, 6, 'the rewrites after the first, each held');
  assert.equal(h.most.part, 3, `${h.most.part} rewrites under way at once`);
  assert.equal(h.atOnce(h.spans.map((s) => s.call)), 3, 'and 3 of them writing at once');
});

test("m7 AC1: a check round's rewrites after the first run exactly k at once: 8 chapters at concurrency 4, in 2 runs of 4", async () => {
  const h = rewritesHeld(4);
  const w = await world({ chapters: 9, imageCount: 10, chapterCap: 9, pagesOf: () => 24, concurrency: 4, hook: h.hook });
  const failure = { stage: 'checking' as const, kind: 'check' as const, reason: 'test: the judge failed it' };
  const made = await w.checked(w.job(), async (_made, round) =>
    round > 0
      ? ({ checkRecord: { round } } as any)
      : { failure, rewrite: Array.from({ length: 9 }, (_, chapter) => ({ partRef: { kind: 'chapter' as const, chapter }, failure })) },
  );
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.equal(regenerationsOf(w).length, 9, 'each chapter the check failed written again once');
  assert.equal(h.spans.length, 8, 'the rewrites after the first, each held');
  assert.equal(h.most.part, 4, `${h.most.part} rewrites under way at once`);
  assert.equal(h.atOnce(h.spans.map((s) => s.call)), 4, 'and 4 of them writing at once');
});

// ---- p6-f03-10-attempt-makes-book.m2-long-chapter-cuts --------------------------------------------------------------------------
// The pages a cut loses. The approved course theme was measured on 2026-12-31 (Typst 0.15.1, the theme's fonts, master 0ec8de6): a
// book of 6 chapters, 5 of 490 words and the last of W, as `chapterOf` writes them. The pages its last chapter takes, by W:
// 4 up to 640, 5 from 650 to 1,150, 6 from 1,200 to 1,550, 7 at 1,600, 8 from 1,700 to 2,100, 9 from 2,200 to 2,600, 10 from 2,700
// to 3,100, 11 at 3,200. A fit cut takes a chapter to half its words, at least 490 (`wordTargets`), so these are the pages each cut
// loses on that theme, for chapters over 800 words
const CUTS_MEASURED: readonly (readonly [number, number])[] = [
  [900, 1], [1100, 1], [1300, 1], [1500, 1], [1700, 3], [1900, 3], [2100, 3], [2300, 4], [2500, 3], [2700, 4], [2900, 4], [3100, 4],
];
const cutTo = (words: number) => Math.max(490, Math.round(words / 2));

/** The pages a cut loses by the fit's count against the theme's, each `[words, pages lost]`: none off by more than 1, few off at all. */
function matchesTheTheme(lost: readonly (readonly [number, number])[]) {
  const off = lost.map(([words, pages]) => [words, fit.canLose(words) - pages] as const);
  for (const [words, by] of off) assert.ok(Math.abs(by) <= 1, `a chapter of ${words} words cut to ${cutTo(words)}: counted ${by > 0 ? '+' : ''}${by} pages off the theme's`);
  const total = off.reduce((n, [, by]) => n + by, 0);
  assert.ok(Math.abs(total) <= lost.length / 4, `${total} pages off in all over ${lost.length} cuts: ${off.map(([w, by]) => `${w}: ${by}`).join(', ')}`);
}

test('m2 AC1: a cut of a chapter over 800 words counts the pages the course theme loses, as measured on its renders', () => {
  matchesTheTheme(CUTS_MEASURED);
});

test("m2 AC1: a book whose renders show fewer words a page than the theme's 370 counts a cut's pages at its own rate (round 1, Medium 1)", () => {
  // 2,230 words cut to 1,115: at the theme's 370 words a page, 4 pages over the first four less 1 is 3; at the book's 296, 5 less 1 is 4
  assert.equal(fit.canLose(2230), 3);
  assert.equal(fit.canLose(2230, 296), 4, 'the book\'s rate, lower than the theme\'s');
  assert.equal(fit.canLose(2230, 580), 3, 'a book rate above the theme\'s counts at the theme\'s');
});

test('m2 AC1: chapters of 800 words or fewer are cut only when the longer chapters cannot lose the pages', () => {
  // 2 pages to lose: chapter 3, of 1,500 words, can lose 1 (to 750 words) and chapter 4, of 2,400 words, 3; chapters 1 and 2, of
  // 780 words, have more regenerations left, but the longer chapters lose the pages
  assert.deepEqual(wordTargets(27, [24, 26], 580, [780, 780, 1500, 2400], [2, 2, 1, 1]).map((t) => t.chapter), [3]);
  // 5 pages to lose and the chapters over 800 words can lose 4: one of 780 words, which the theme sets on 5 pages and 490 on 4, is cut too
  const targets = wordTargets(30, [24, 26], 580, [780, 780, 1500, 2400], [2, 2, 1, 1]);
  assert.deepEqual(targets.map((t) => t.chapter), [3, 2, 1]);
  assert.deepEqual(targets.at(-1), { chapter: 1, targetWords: 490 });
  // a chapter of 640 words, which the theme sets on 4 pages as it does one of 490, loses none, so it is never cut
  assert.deepEqual(wordTargets(30, [24, 26], 580, [640, 640, 640, 640], [2, 2, 2, 2]), [], 'nothing to cut: no chapter can lose a page');
});

/** The pages of a book whose chapters are written with `words` (one each) on the real render and pictures: the first render only. */
async function realPages(words: readonly number[]): Promise<number> {
  const stop = new Error('measured');
  let pages = 0;
  const rendered = createRender({ engine: await checkEngine(real), inTx });
  const render: typeof rendered = async (content, format, request) => {
    pages = (await rendered(content, format, request)).pages;
    throw stop;
  };
  await metering.setup();
  await images.setup();
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
  const writer = {
    outline: async () => outlineAnswer('en', words.length),
    async writePart(_spec: unknown, ref: Json) {
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 100 };
      const part = chapterOf(ref.chapter, words[ref.chapter]);
      return { part, words: wordsIn(part) };
    },
  };
  const gen = await generation.createGeneration({ now: () => NOW, writer: writer as never, images, layout: { imagePlaces }, render, ...UNREACHED });
  const profile = { ...profileOf('en'), pagesOrdered: 200 } as any;
  await gen
    .attempt({ jobId: randomUUID(), attempt: 1, spec: { owner: 'orders', ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile, imageCount: 7, chapterCap: 12, presetId: null, author: 'Test Author' } })
    .catch((e) => assert.equal(e, stop));
  assert.ok(pages > 0, 'the book was rendered');
  return pages;
}

test('real engine, m2 AC1: a cut of a chapter over 800 words loses the pages the fit counts, on the real render', { skip: absent }, async () => {
  // the measurement above, made again: a book of 6 chapters, the last cut from W words to half of them, at least 490
  const book = (last: number) => realPages([490, 490, 490, 490, 490, last]);
  const lost: [number, number][] = [];
  for (const [words] of CUTS_MEASURED) lost.push([words, (await book(words)) - (await book(cutTo(words)))]);
  matchesTheTheme(lost);
});

// The reviewer's sweep of p6-f03-10-attempt-makes-book.m1-gathered, round 1, finding 1: three books it found worse at d307b81 than
// at base 20cd46d and three it found better. The course theme has changed since (p6-f03-05b.m1, f7a11bf: a chapter of 773 words is
// now 5 pages, not 4), so the renders are bound by base 20cd46d's cut count (`Math.ceil((words - Math.max(490, words / 2)) / perPage)`)
// run at master 0ec8de6 on today's theme: 69, 64, 60 pages and 8 rewrites; 50, 46, 44 and 6; 56, 54 and 2; 37, 35 and 2; 53, 47 and
// 6; 58. m2 round 1, Low 2: each bound is head's own count, one render fewer than base's on the two books of a writer 30% over. Each chapter of the first three, of 1,350 words or so and 6 pages, loses one page cut to half its words, so the rewrites are
// bound by the pages the first render is over N+1: no chapter is written again for a page it does not lose.
// m8: the first plan aims at N+1 on today's theme, so N = 58 in 10 with a writer 30% short first renders 48 pages, not 58: the old
// plan's overshoot had met the writer's 30% by chance. It fits in 3 renders (base 20cd46d: 4 on the old theme) and 5 rewrites, bound
// as the others by the pages the first render is off N+1 (11 under it)
for (const [pages, chapters, writer, renders] of [
  [58, 10, 'writes 30% over', 2],
  [42, 7, 'writes 30% over', 2],
  [52, 8, 'writes what it is asked', 2],
  [34, 6, 'writes what it is asked', 2],
  [46, 9, 'writes 30% over', 2],
  [58, 10, 'writes 30% short', 3],
] as const) {
  test(`real engine, m2 AC1: N = ${pages} in ${chapters} chapters, a writer that ${writer}, fits in ${renders} renders at most, a rewrite a page off N+1 at most`, { skip: absent }, async () => {
    const { made, renders: got, rewrites } = await realAttempt(pages, chapters, WRITERS[writer]);
    assert.equal(made.ok, true, made.ok ? '' : `${made.failure.reason} (renders ${got.join(', ')})`);
    assert.ok(got.length <= renders, `renders ${got.join(', ')}`);
    assert.ok(rewrites <= Math.abs(got[0] - (pages + 1)), `${rewrites} rewrites (renders ${got.join(', ')})`);
  });
}

// ---- p6-f03-10-attempt-makes-book.m8-first-plan-pages ---------------------------------------------------------------------------
// m2's 48-book grid on the real render: N = 26 to 58, the outline's suggested chapter count (round(N/7)) +1 and +2, three writers
const GRID_WRITERS = { exact: WRITERS['writes what it is asked'], '+30%': WRITERS['writes 30% over'], '-30%': WRITERS['writes 30% short'] } as const;
const GRID = [26, 30, 34, 38, 42, 46, 52, 58].flatMap((pages) =>
  [1, 2].flatMap((more) => Object.keys(GRID_WRITERS).map((writer) => ({ pages, chapters: Math.round(pages / 7) + more, writer: writer as keyof typeof GRID_WRITERS }))),
);

// The course theme's pages for a chapter of `words`, as m2 measured them above (4 up to 640 words, 5 from 650 to 1,150), and for 6 to 10
// pages in books of n chapters all of the same length (m8.m1, 2027-01-01, the same render, the pages between one chapter's start and the
// next in the PDF's outline): 6 up to 1,650, 7 from 1,700 to 2,150, 8 from 2,200 to 2,650, 9 from 2,700 to 3,150, 10 from 3,200 to
// 3,750 and 11 from 3,800, in books of 4, 6, 7 and 13 chapters. m2's 7 pages at 1,600 and 8 from 1,700 were one page over: its book of
// 490-word chapters and one long one counted the contents' extra page as the long chapter's. The front and back matter is the fit's
// count (`fixedPages`), which m8.m1 AC3 below holds to the theme's measures
const THEME_CHAPTER: readonly (readonly [number, number])[] = [[640, 4], [1150, 5], [1650, 6], [2150, 7], [2650, 8], [3150, 9], [3750, 10]];
const themeChapterPages = (words: number) => THEME_CHAPTER.find(([most]) => words <= most)![1];

/**
 * The pages of a book planned as `planned` by the fit's own count: its chapters on the theme's pages and the front and back matter they
 * make. It is N+1, or N where one more chapter page would make the front and back matter a page longer and the book N+2.
 */
function plannedAt(pages: number, chapters: number, planned: readonly number[]) {
  const body = planned.reduce((n, words) => n + themeChapterPages(words), 0);
  const at = fit.fixedPages(chapters, body) + body;
  const label = `N = ${pages} in ${chapters}: ${planned.join(', ')} words, ${at} pages`;
  if (at === pages) assert.ok(body + 1 + fit.fixedPages(chapters, body + 1) > pages + 1, `${label}: N, though a page more fits N+1`);
  else assert.equal(at, pages + 1, label);
}
const cannotHold = (pages: number, chapters: number) => fit.fixedPages(chapters, 4 * chapters) + 4 * chapters > pages + 1;

test('m8 AC1: the first plan sets the chapters on whole pages of the course theme, so each book of the grid that n chapters can hold is planned at N+1', () => {
  for (const { pages, chapters } of GRID.filter((b) => b.writer === 'exact')) {
    const planned = fit.firstPlan(pages, chapters);
    assert.equal(planned.length, chapters);
    if (cannotHold(pages, chapters)) {
      assert.deepEqual(new Set(planned), new Set([490]), `N = ${pages} in ${chapters}: every chapter asked for the least words`);
      continue;
    }
    plannedAt(pages, chapters, planned);
  }
});

test('m8 AC1: N = 34 in 6 chapters is planned as 2 chapters of 4 pages and 4 of 5, each in the middle of the words the theme sets on them', () => {
  // 35 pages less 7 of front and back matter: 28 = 6 x 4 + 4. A chapter of 4 pages is asked for the least words (490, so a writer
  // 30% over, 637, stays on 4 pages); one of 5 for the middle of 640 and 1,150 words; the pages over go to the last chapters
  assert.deepEqual(fit.firstPlan(34, 6), [490, 490, 895, 895, 895, 895]);
  assert.deepEqual(fit.firstPlan(52, 8), [895, 895, 895, 1335, 1335, 1335, 1335, 1335], '53 - 8 = 45 = 8 x 5 + 5');
});

test('m8 AC1: the real fit matrix\'s books of 4 chapters or more, at fewer chapters than the grid\'s, are planned at N+1 too: 7 and 8 pages a chapter', () => {
  // the m1 matrix above: N = 24 to 60, the suggested chapter count and one fewer. A chapter of 7 pages is asked for 1,925 words and
  // one of 8 for 2,425, the middles of the words that set a chapter on them in books of chapters all of the same length (m8.m1)
  for (const pages of [24, 28, 33, 34, 36, 40, 44, 48, 50, 60]) {
    for (const chapters of [Math.round(pages / 7), Math.round(pages / 7) - 1].filter((n) => n >= 4 && !cannotHold(pages, n))) {
      plannedAt(pages, chapters, fit.firstPlan(pages, chapters));
    }
  }
  assert.deepEqual(fit.firstPlan(36, 4), [1925, 1925, 2425, 2425], '37 - 7 = 30 = 4 x 7 + 2');
});

test('m8.m1 AC1: a chapter of 7 to 10 pages is asked for the middle of the words the course theme sets on that many pages, then 500 a page', () => {
  // 7 pages: 1,700 to 2,150 words; 8: 2,200 to 2,650; 9: 2,700 to 3,150; 10: 3,200 to 3,750 (m8.m1, equal chapters)
  assert.deepEqual(fit.firstPlan(44, 4), [2925, 2925, 3475, 3475], '45 - 7 = 38 = 4 x 9 + 2');
  assert.deepEqual(fit.firstPlan(48, 4), [3475, 3475, 3975, 3975], '49 - 7 = 42 = 4 x 10 + 2: 11 pages, 500 words a page past 10');
  // a book of 6 chapters of p pages, p = 7 to 10: each chapter asked for the middle of the words measured on p pages, by 50 words
  for (const chapterPages of [7, 8, 9, 10]) {
    const pages = fit.fixedPages(6, 6 * chapterPages) + 6 * chapterPages - 1;
    const [[under], [top]] = [THEME_CHAPTER[chapterPages - 5], THEME_CHAPTER[chapterPages - 4]];
    assert.deepEqual(fit.firstPlan(pages, 6), Array(6).fill((under + 50 + top) / 2), `N = ${pages} in 6: ${under + 50} to ${top} words`);
  }
});

test('m8 round 1, Medium 2: a check\'s rewrite asks each chapter for its own first plan: N = 52 in 8, chapter 8 for 1,335 and chapter 1 for 895', async () => {
  // the first plan is [895 x 3, 1335 x 5]; the book lands at its first render, so no fit change moves an aim before the check
  const w = await world({ chapters: 8, pages: 52, chapterCap: 8, words: (_c, f) => f!.targetWords, pagesOf: () => 53, concurrency: 1 });
  const failure = { stage: 'checking' as const, kind: 'check' as const, reason: 'test: the judge failed it' };
  const made = await w.checked(w.job(), async (_made, round) =>
    round > 0
      ? ({ checkRecord: { round } } as any)
      : { failure, rewrite: [7, 0].map((chapter) => ({ partRef: { kind: 'chapter' as const, chapter }, failure })) },
  );
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  assert.deepEqual(fit.firstPlan(52, 8), [895, 895, 895, 1335, 1335, 1335, 1335, 1335]);
  assert.deepEqual(regenerationsOf(w).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[7, 1335], [0, 895]]);
});

// The grid at m2's head (2984c20, START's ((N+1) - (6 + 3.5n)) x 580 / n words a chapter), measured on 2026-12-31 on the real
// render: [N, chapters, writer, first render's pages, fits, renders, rewrites]. 18 first renders land in N to N+2; 45 books fit (not
// N = 26 in 6, which 6 chapters of 4 pages and 6 fixed pages cannot hold), in 77 renders and 106 rewrites
const GRID_AT_M2: readonly (readonly [number, number, string, number, boolean, number, number])[] = [
  [26, 5, 'exact', 26, true, 1, 0], [26, 5, '+30%', 27, true, 1, 0], [26, 5, '-30%', 26, true, 1, 0],
  [26, 6, 'exact', 30, false, 1, 0], [26, 6, '+30%', 31, false, 2, 6], [26, 6, '-30%', 30, false, 1, 0],
  [30, 5, 'exact', 31, true, 1, 0], [30, 5, '+30%', 33, true, 2, 2], [30, 5, '-30%', 27, true, 3, 3],
  [30, 6, 'exact', 30, true, 1, 0], [30, 6, '+30%', 31, true, 1, 0], [30, 6, '-30%', 30, true, 1, 0],
  [34, 6, 'exact', 37, true, 2, 2], [34, 6, '+30%', 37, true, 2, 2], [34, 6, '-30%', 31, true, 2, 2],
  [34, 7, 'exact', 36, true, 1, 0], [34, 7, '+30%', 36, true, 1, 0], [34, 7, '-30%', 36, true, 1, 0],
  [38, 6, 'exact', 37, true, 2, 1], [38, 6, '+30%', 43, true, 2, 4], [38, 6, '-30%', 37, true, 2, 1],
  [38, 7, 'exact', 43, true, 2, 4], [38, 7, '+30%', 43, true, 2, 4], [38, 7, '-30%', 36, true, 2, 1],
  [42, 7, 'exact', 43, true, 1, 0], [42, 7, '+30%', 50, true, 2, 7], [42, 7, '-30%', 43, true, 1, 0],
  [42, 8, 'exact', 48, true, 2, 5], [42, 8, '+30%', 48, true, 2, 5], [42, 8, '-30%', 40, true, 2, 1],
  [46, 8, 'exact', 48, true, 1, 0], [46, 8, '+30%', 56, true, 2, 5], [46, 8, '-30%', 48, true, 1, 0],
  [46, 9, 'exact', 44, true, 2, 1], [46, 9, '+30%', 53, true, 2, 6], [46, 9, '-30%', 44, true, 2, 1],
  [52, 8, 'exact', 56, true, 2, 3], [52, 8, '+30%', 65, true, 2, 6], [52, 8, '-30%', 48, true, 2, 2],
  [52, 9, 'exact', 53, true, 1, 0], [52, 9, '+30%', 63, true, 2, 9], [52, 9, '-30%', 53, true, 1, 0],
  [58, 9, 'exact', 63, true, 2, 4], [58, 9, '+30%', 72, true, 2, 7], [58, 9, '-30%', 53, true, 2, 2],
  [58, 10, 'exact', 59, true, 1, 0], [58, 10, '+30%', 69, true, 2, 10], [58, 10, '-30%', 58, true, 1, 0]
];

test('real engine, m8 AC1: on the 48-book grid, more first renders land in N to N+2 than at m2\'s head, no book that fit there fails, no more renders or rewrites in all', { skip: absent }, async (t) => {
  const landed = (first: number, pages: number) => first >= pages && first <= pages + 2;
  const sum = (rows: readonly (readonly [number, number, string, number, boolean, number, number])[], k: 5 | 6) => rows.reduce((n, r) => n + r[k], 0);
  const now: (readonly [number, number, string, number, boolean, number, number])[] = [];
  for (const { pages, chapters, writer } of GRID) {
    const { made, renders, rewrites } = await realAttempt(pages, chapters, GRID_WRITERS[writer]);
    now.push([pages, chapters, writer, renders[0], made.ok, renders.length, rewrites]);
    t.diagnostic(JSON.stringify(now.at(-1)));
  }
  const before = GRID_AT_M2.filter(([pages, , , first]) => landed(first, pages)).length;
  const after = now.filter(([pages, , , first]) => landed(first, pages)).length;
  t.diagnostic(`landed ${before} -> ${after}; fit ${GRID_AT_M2.filter((r) => r[4]).length} -> ${now.filter((r) => r[4]).length}; renders ${sum(GRID_AT_M2, 5)} -> ${sum(now, 5)}; rewrites ${sum(GRID_AT_M2, 6)} -> ${sum(now, 6)}`);
  assert.ok(after > before, `${after} first renders land in N to N+2, ${before} at m2's head`);
  for (const [i, [pages, chapters, writer, , fits]] of GRID_AT_M2.entries()) {
    if (fits) assert.equal(now[i][4], true, `N = ${pages} in ${chapters}, a writer ${writer}: it fit at m2's head`);
  }
  assert.ok(sum(now, 5) <= sum(GRID_AT_M2, 5), `${sum(now, 5)} renders, ${sum(GRID_AT_M2, 5)} at m2's head`);
  assert.ok(sum(now, 6) <= sum(GRID_AT_M2, 6), `${sum(now, 6)} rewrites, ${sum(GRID_AT_M2, 6)} at m2's head`);
});

// ---- p6-f03-10-attempt-makes-book.m8-first-plan-pages.m1-long-chapter-words -----------------------------------------------------

test('real engine, m8.m1 AC1: books of 6 chapters planned at 7, 8, 9 and 10 pages a chapter first render in N to N+2', { skip: absent }, async (t) => {
  // N + 1 = the front and back matter + 6 chapters of p pages, so each chapter is asked for the same words, the middle of p's
  for (const chapterPages of [7, 8, 9, 10]) {
    const pages = fit.fixedPages(6, 6 * chapterPages) + 6 * chapterPages - 1;
    const planned = fit.firstPlan(pages, 6);
    assert.deepEqual(planned.map(themeChapterPages), Array(6).fill(chapterPages), `N = ${pages} in 6: ${planned.join(', ')} words`);
    const got = await realPages(planned);
    t.diagnostic(`N = ${pages} in 6, ${planned[0]} words a chapter: ${got} pages`);
    assert.ok(got >= pages && got <= pages + 2, `N = ${pages} in 6, ${planned[0]} words a chapter: ${got} pages`);
  }
});

for (const [pages, chapters] of [[36, 4], [58, 8]] as const) {
  test(`real engine, m8.m1 AC2: N = ${pages} in ${chapters} chapters, the outline's suggested count, a writer that writes what it is asked, first renders in N to N+2`, { skip: absent }, async (t) => {
    const { made, renders } = await realAttempt(pages, chapters, WRITERS['writes what it is asked']);
    t.diagnostic(`planned ${fit.firstPlan(pages, chapters).join(', ')} words; renders ${renders.join(', ')}`);
    assert.equal(made.ok, true, made.ok ? '' : `${made.failure.reason} (renders ${renders.join(', ')})`);
    assert.ok(renders[0] >= pages && renders[0] <= pages + 2, `the first render: ${renders.join(', ')} pages`);
  });
}

// The course theme's front and back matter, measured on its renders (m8.m1, 2027-01-01, Typst 0.15.1 and the theme's fonts): the pages of
// a book of n chapters all written with the same words, less n times the pages its chapters take (the pages between one chapter's start
// and the next in the PDF's outline, the most common count), for n from 1. It holds the cover, title, copyright and contents pages, the
// answer key, and the page a chapter's pictures add in a book of fewer than 6 chapters (m = max(7, 1 + n) pictures: the chapters' first
// sections get those past one a chapter). [chapter pages, words a chapter, the front and back matter for n = 1, 2, ...]. The 10-page row
// was measured at 3,425 words, before the 10-page range's top (3,750) was known and its middle set at 3,475: both are 10 pages
const FIXED_MEASURED: readonly (readonly [number, number, readonly number[]])[] = [
  [4, 490, [6, 6, 6, 6, 6, 6, 8, 8, 8, 8, 8, 8, 9, 9, 10, 10, 10, 10, 11, 11, 11, 11, 12, 12, 13, 13, 13, 13, 13, 13, 15, 15, 15, 15, 15, 15, 16, 16, 17, 17, 17, 17, 18, 18, 18]],
  [5, 880, [7, 7, 7, 7, 7, 7, 8, 8, 8, 9, 9, 9, 10, 10, 10, 11, 11, 11, 12, 12, 13, 13, 13, 13, 14, 15, 15, 15, 15, 15, 17, 17, 17, 17, 17, 18, 19, 19, 19, 19, 19, 20, 21, 21, 21]],
  [6, 1335, [7, 7, 7, 7, 7, 7, 8, 8, 9, 9, 9, 9, 11, 11, 11, 11, 11, 12, 13, 13, 13, 14, 14, 14, 15, 15, 16, 16, 16, 16, 18, 18, 18, 18, 18, 19, 20, 20, 20, 21, 21, 21, 22, 22, 23]],
  [7, 1925, [7, 7, 8, 7, 7, 7, 9, 9, 9, 10, 10, 10, 11]],
  [8, 2425, [7, 7, 8, 7, 7, 8, 9, 9, 10, 10, 10, 11, 12]],
  [9, 2925, [7, 7, 8, 7, 7, 8, 9, 10, 10, 10, 11, 11, 12]],
  [10, 3425, [7, 7, 8, 7, 7, 8, 9, 10, 10, 10, 11, 11, 12]],
];

test('m8.m1 AC3: the fit counts the front and back matter within a page of the theme\'s, for 1 to 45 chapters of 4 to 6 pages and 1 to 13 of 7 to 10', () => {
  const off: string[] = [];
  for (const [chapterPages, words, measured] of FIXED_MEASURED) {
    measured.forEach((theme, i) => {
      const chapters = i + 1;
      const counted = fit.fixedPages(chapters, chapters * chapterPages);
      assert.ok(Math.abs(counted - theme) <= 1, `${chapters} chapters of ${words} words (${chapterPages} pages): counted ${counted}, the theme's ${theme}`);
      if (counted !== theme) off.push(`${chapters} x ${chapterPages}: ${counted - theme > 0 ? '+' : ''}${counted - theme}`);
    });
  }
  // a page off moves the first render from N+1 to N or N+2, still in N to N+2; the count is as often over as under
  const over = off.filter((o) => o.includes('+')).length;
  assert.ok(Math.abs(over - (off.length - over)) <= off.length / 4, `${over} over, ${off.length - over} under: ${off.join(', ')}`);
});

test('m8.m1 AC3: the front and back matter the fit counts grows with the chapters and with their pages, 7 pages at the least', () => {
  assert.equal(fit.fixedPages(1, 4), 7);
  assert.equal(fit.fixedPages(6, 30), 7, '6 chapters of 5 pages');
  assert.equal(fit.fixedPages(45, 45 * 5), 21, '45 chapters of 5 pages, the premium cap');
  assert.ok(fit.fixedPages(45, 45 * 6) > fit.fixedPages(45, 45 * 4), 'longer chapters: more contents rows');
});
