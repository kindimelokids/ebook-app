// p6-f03-10: one attempt of an order job writes, illustrates and renders a Course book within N to N+2 pages. The attempt is called
// directly, on fakes (the queues and the policy are p6-f03-17's and p6-f03-12's), against a real database for its steps and progress.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
  /** words a chapter is written with: the first write, then each rewrite with its feedback */
  words?: (chapter: number, feedback: Json | undefined) => number;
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
};

const wordsOf = (chapter: Json): number => Number(/\((\d+) words\)/.exec(chapter.intro)?.[1] ?? 0);
const modelPages = (content: Json): number => FRONT + content.body.chapters.reduce((n: number, c: Json) => n + Math.ceil(wordsOf(c) / WPP), 0);

function world(o: Options = {}) {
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
      await enter({ step: 'outline', costRef: spec.costRef, inTx: inTx(), spec });
      const e = o.writeError?.({ kind: 'outline' }, count('outline'));
      if (e) throw e;
      return outlineAnswer('en', chapters);
    },
    async writePart(spec: Json, ref: Json, feedback?: Json) {
      await enter({ step: 'part', costRef: spec.costRef, inTx: inTx(), ref, feedback, outline: spec.outline });
      const n = count(`part:${JSON.stringify(ref)}`);
      const e = o.writeError?.(ref, n);
      if (e) throw e;
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 120 };
      const words = o.words ? o.words(ref.chapter, feedback) : (feedback?.targetWords ?? 1500);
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
      await enter({ step: 'image', costRef, inTx: inTx(), guide, request });
      const what = o.image?.(request.placeRef, count(`image:${request.placeRef}`));
      if (what instanceof Error) throw what;
      if (what === 'fail') return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: 'test: no picture' } };
      const assetId = `asset-${costRef.jobId}-${costRef.attempt}-${request.placeRef}-${request.attempt}`;
      return { ok: true, assetId, bytes: new TextEncoder().encode(assetId), standIn: what?.standIn ?? true };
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
  const gen = generation.createGeneration({ now: () => NOW, writer, images: imgs, layout, render } as unknown as generation.GenerationDeps);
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
    },
  });
  const of = (step: Call['step']) => calls.filter((c) => c.step === step);
  return { gen, calls, of, job };
}

const placesOf = (w: ReturnType<typeof world>) => w.of('image').map((c) => c.request.placeRef);
const regenerationsOf = (w: ReturnType<typeof world>) => w.of('part').filter((c) => c.feedback !== undefined);

// ---- AC1 ------------------------------------------------------------------------------------------------------------------------

test('AC1: an attempt writes the outline, each chapter and the back cover, makes the cover and every opener first, then renders the screen PDF', async () => {
  const w = world({ chapters: 3, imageCount: 5 });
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
  const assets = w.of('image').map((c) => `asset-${job.jobId}-1-${c.request.placeRef}-1`);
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
  const w = world({ chapters: 2, imageCount: 7 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(placesOf(w), ['cover', 'chapter-opener:1', 'chapter-opener:2', 'section-figure:1.1', 'section-figure:1.2', 'section-figure:1.3', 'section-figure:2.1']);
  if (!made.ok) return;
  const figures = (made.content as Json).body.chapters.map((ch: Json) => ch.sections.map((s: Json) => s.figure !== null));
  assert.deepEqual(figures, [[true, true, true], [true, false, false]]);
});

test('AC1: with T below the required places, every required place still gets its picture: m = 1 + chapters', async () => {
  const w = world({ chapters: 4, imageCount: 2 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  assert.deepEqual(placesOf(w), ['cover', 'chapter-opener:1', 'chapter-opener:2', 'chapter-opener:3', 'chapter-opener:4']);
});

test('AC1: an outline over the chapter cap fails the attempt before any chapter is written', async () => {
  const w = world({ chapters: 4, chapterCap: 3 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.equal(made.failure.stage, 'contents');
  assert.match(made.failure.reason, /4 chapters.*at most 3/);
  assert.equal(w.of('part').length, 0);
});

test("AC1: a writer's typed failure fails the attempt and names the stage and the part; nothing after it runs", async () => {
  const w = world({ writeError: (ref) => (ref.kind === 'chapter' && ref.chapter === 1 ? new WriterError('invalid-answer', 'no valid answer') : undefined) });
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
  const w = world({
    writeError: (ref) => crash(ref.kind === 'chapter' && ref.chapter === 1),
    image: (placeRef) => ({ standIn: placeRef !== 'chapter-opener:2' }),
    renderError: () => (renderCrashes++ < 1 ? new Error('the engine was killed') : undefined),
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
  const w = world({ chapters: 3, pages: 24, words: (_c, f) => f?.targetWords ?? 1000 });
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
  // 7 pages missing at 3,000 words in 18 pages: 1,167 words. The last chapter takes what doubles it, the one before it the rest
  assert.deepEqual(rewrites.slice(0, 2).map((r) => [r.ref.chapter, r.feedback.targetWords]), [[2, 2000], [1, 1167]]);
  for (const r of rewrites) assert.ok(Number.isInteger(r.feedback.targetWords) && r.feedback.targetWords > 1000, 'each a longer word target');
  const used: Record<string, number> = {};
  for (const r of rewrites) used[`chapter:${r.ref.chapter}`] = (used[`chapter:${r.ref.chapter}`] ?? 0) + 1;
  assert.deepEqual(made.regenerations, used, 'each change is one of that chapter\'s regenerations');
  for (const n of Object.values(used)) assert.ok(n <= 2);
  assert.deepEqual(w.of('render').at(-1)!.content, made.content, 'the book answered is the one last rendered');
});

test('AC2: a render over N+2 pages asks for shorter chapters', async () => {
  const w = world({ chapters: 3, pages: 24, words: (_c, f) => f?.targetWords ?? 2500 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  if (!made.ok) return;
  assert.ok(made.rendered.pages <= 26);
  for (const r of regenerationsOf(w)) assert.ok(r.feedback.targetWords < 2500);
});

for (const [bias, first] of [[1.76, 700], [0.71, 2600]] as const) {
  test(`AC2: a writer that writes ${Math.round((bias - 1) * 100)}% off every word target still lands in N to N+2: words a page are learnt from the renders`, async () => {
    // p4-08's measured length errors reach -29% and +76% (known-issues-architecture.md §p4-12 round 2, finding 1)
    const w = world({ chapters: 4, pages: 40, words: (_c, f) => (f?.targetWords ? Math.round(f.targetWords * bias) : first) });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
    if (!made.ok) return;
    assert.ok(made.rendered.pages >= 40 && made.rendered.pages <= 42);
    assert.ok(made.renders <= 6);
  });
}

for (const [front, perPage, first, pages] of [[20, 400, 400, 30], [20, 400, 600, 34], [16, 400, 1600, 26], [30, 300, 900, 34], [14, 500, 1500, 30]] as const) {
  test(`AC2: a book whose fixed pages are many (${front}) still lands in N to N+2 (N ${pages}, ${perPage} words a page, chapters of ${first})`, async () => {
    // The contents, openers, pictures and extras take pages no word changes, as the real theme's do: the book's words a page are
    // then far fewer than a body page's, and the fit learns the body's from its own renders
    const w = world({
      chapters: 4,
      pages,
      words: (_c, f) => f?.targetWords ?? first,
      pagesOf: (content) => front + content.body.chapters.reduce((n: number, c: Json) => n + Math.ceil(wordsOf(c) / perPage), 0),
    });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  });
}

test('AC2: still outside N to N+2 after 6 fit renders, the attempt fails and never answers a book', async () => {
  // A book that swings from one side of N to N+2 to the other at every render
  const w = world({ chapters: 6, pages: 24, pagesOf: (_content, n) => (n % 2 ? 27 : 23) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  if (made.ok) return;
  assert.equal(w.of('render').length, 6);
  assert.deepEqual({ stage: made.failure.stage, kind: made.failure.kind }, { stage: 'checking', kind: 'page-fit' });
  assert.match(made.failure.reason, /23 pages after 6 renders/);
  const per = new Map<number, number>();
  for (const r of regenerationsOf(w)) per.set(r.ref.chapter, (per.get(r.ref.chapter) ?? 0) + 1);
  for (const [chapter, n] of per) assert.ok(n <= 2, `chapter ${chapter} regenerated ${n} times`);
});

test('AC2: with no regeneration left to spend, the attempt fails at once, before the 6th render', async () => {
  const w = world({ chapters: 1, pages: 24, pagesOf: () => 40 });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, false);
  assert.equal(regenerationsOf(w).length, 2);
  assert.equal(w.of('render').length, 3);
});

for (const [label, after, imageCount, figures, held] of [
  ['gains', 3, 6, [[true], [true, true, false]], 6],
  ['loses', 1, 6, [[true], [true]], 5],
] as const) {
  test(`AC2: a fit rewrite whose chapter ${label} sections places the section pictures again in book order, up to m`, async () => {
    // Chapter 1 has 1 section; chapter 2, the one the fit rewrites, has 4 - after sections at its first write and `after` after it
    const w = world({
      chapters: 2,
      imageCount,
      words: (_c, f) => f?.targetWords ?? 1000,
      sections: (chapter, n) => (chapter === 0 ? 1 : n === 1 ? 4 - after : after),
      pagesOf: (_content, n) => (n === 1 ? 20 : 24),
    });
    const made = await w.gen.attempt(w.job());
    assert.equal(made.ok, true);
    if (!made.ok) return;
    assert.deepEqual(regenerationsOf(w).map((r) => r.ref.chapter), [1]);
    const placed = (made.content as Json).body.chapters.map((ch: Json) => ch.sections.map((s: Json) => s.figure !== null));
    assert.deepEqual(placed, figures);
    assert.equal(Object.keys(made.marks).length, held, 'every place the book has, up to m');
    const last = w.of('render').at(-1)!;
    assert.equal(last.pictures.size, held, 'the render is given the pictures placed, and no other');
  });
}

// ---- AC3 ------------------------------------------------------------------------------------------------------------------------

test('AC3: a picture that fails is made again, up to 2 times; made on its third try, the attempt goes on', async () => {
  const w = world({ image: (placeRef, n) => (placeRef === 'chapter-opener:2' && n < 3 ? 'fail' : undefined) });
  const made = await w.gen.attempt(w.job());
  assert.equal(made.ok, true);
  const tries = w.of('image').filter((c) => c.request.placeRef === 'chapter-opener:2').map((c) => c.request.attempt);
  assert.deepEqual(tries, [1, 2, 3], 'each try is asked for as the next attempt, so the fake draws another picture');
});

test('AC3: a picture still failing after 2 more tries fails the attempt; no book goes on with a picture missing', async () => {
  const w = world({ image: (placeRef) => (placeRef === 'chapter-opener:2' ? 'fail' : undefined) });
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
  let gen: ReturnType<typeof world>['gen'];
  const w = world({
    chapters: 3,
    imageCount: 5,
    hook: async (call) => {
      if (call.step === 'guide') return;
      const s = await gen.status(jobId);
      const what = call.step === 'part' ? `part:${call.ref.kind === 'chapter' ? call.ref.chapter : 'back'}` : call.step === 'image' ? call.request.placeRef : call.step;
      seen.push(`${what} ${s?.attempt} ${s?.stage} ${s?.chapters.done}/${s?.chapters.total} ${s?.images.done}/${s?.images.total}`);
    },
  });
  gen = w.gen;
  const job = w.job();
  jobId = job.jobId;
  assert.equal(await gen.status(jobId), null, 'no attempt, no status');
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
  assert.deepEqual(await gen.status(jobId), { attempt: 1, stage: 'checking', chapters: { done: 3, total: 3 }, images: { done: 5, total: 5 } });

  seen.length = 0;
  await gen.attempt(w.job(2, jobId));
  assert.equal(seen[0], 'outline 2 contents 0/0 0/0', 'attempt 2 starts its stages and counts again');
  assert.deepEqual(await gen.status(jobId), { attempt: 2, stage: 'checking', chapters: { done: 3, total: 3 }, images: { done: 5, total: 5 } });
});

test('AC4: a failed attempt keeps its stage and counts, and status names what failed', async () => {
  const w = world({ image: (placeRef) => (placeRef === 'chapter-opener:1' ? 'fail' : undefined) });
  const job = w.job();
  await w.gen.attempt(job);
  const s = await w.gen.status(job.jobId);
  assert.deepEqual({ ...s, failure: { ...s!.failure, reason: '' } }, {
    attempt: 1,
    stage: 'images',
    chapters: { done: 3, total: 3 },
    images: { done: 1, total: 5 },
    failure: { stage: 'images', kind: 'picture', placeRef: 'chapter-opener:1', reason: '' },
  });
  const again = await w.gen.attempt(job);
  assert.equal(again.ok, false, 'a failed attempt run again answers its failure');
  assert.equal(w.of('image').filter((c) => c.request.placeRef === 'chapter-opener:1').length, 3, 'and runs nothing');
});

// ---- AC5 ------------------------------------------------------------------------------------------------------------------------

test('AC5: every AI call, picture and render carries costRef {bookId, jobId, attempt}, and none runs inside a db.tx', async () => {
  const w = world({ words: (_c, f) => f?.targetWords ?? 1000 });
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
  const w = world();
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
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'sk-test-secret-123456' }),
    adapter: fakeAdapter((request) => (request.purpose === 'outline' ? outlineAnswer('en', 1) : request.prompt.includes('back cover') ? backCoverAnswer('en') : chapterAnswer('en', 0))),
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
  const gen = generation.createGeneration({ now: () => NOW, writer: createWriter({ ai }), images, layout: { imagePlaces }, render });
  const jobId = randomUUID();
  const bookId = randomUUID();
  const spec = { owner: 'orders' as const, ownerRef: 'order-9', userId: 'user-9', bookId, profile: profileOf('en') as any, imageCount: 2, chapterCap: 7, presetId: null };
  const made = await gen.attempt({ jobId, attempt: 1, spec: { ...spec, profile: { ...spec.profile, pagesOrdered: 24 } } });
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  const rows = await query('select kind, cost_ref from metering_usage where book_id = $1 order by id', [bookId]);
  const kinds = rows.map((r) => r.kind as string);
  assert.deepEqual(kinds.filter((k) => k === 'ai-text').length, 3, 'outline, one chapter, back cover');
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

test('real engine, AC1-AC2: an attempt on the real render and placeholder pictures fits a 30-page book, every picture drawn', { skip: absent }, async () => {
  await metering.setup();
  await images.setup();
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
  const words = (x: unknown): number =>
    typeof x === 'string' ? x.split(/\s+/).filter(Boolean).length
      : Array.isArray(x) ? x.reduce((n: number, v) => n + words(v), 0)
      : x && typeof x === 'object' ? Object.entries(x).reduce((n: number, [k, v]) => (k === 'kind' ? n : n + words(v)), 0) : 0;
  // A writer that writes about the words asked for, by repeating a paragraph of the sample chapter: 600 words when none are asked
  const writer = {
    async outline() {
      return outlineAnswer('en', 4);
    },
    async writePart(_spec: unknown, ref: Json, feedback?: Json) {
      if (ref.kind === 'back-cover') return { part: backCoverAnswer('en'), words: 100 };
      const part = chapterAnswer('en', ref.chapter);
      const target = feedback?.targetWords ?? 600;
      for (let k = 0; words(part) < target; k++) part.sections[k % part.sections.length].paragraphs.push(part.sections[0].paragraphs[0]);
      return { part, words: words(part) };
    },
  };
  const render = createRender({ engine: await checkEngine(real), inTx });
  const gen = generation.createGeneration({ now: () => NOW, writer: writer as never, images, layout: { imagePlaces }, render });
  const profile = { ...profileOf('en'), pagesOrdered: 30 } as any;
  const made = await gen.attempt({ jobId: randomUUID(), attempt: 1, spec: { owner: 'orders', ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile, imageCount: 7, chapterCap: 7, presetId: null } });
  assert.equal(made.ok, true, made.ok ? '' : made.failure.reason);
  if (!made.ok) return;
  assert.ok(made.rendered.pages >= 30 && made.rendered.pages <= 32, `${made.rendered.pages} pages`);
  assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
  const pdf = Buffer.from(made.rendered.bytes).toString('latin1');
  assert.equal((pdf.match(/\/Subtype\s*\/Image/g) ?? []).length, 7, 'm = max(7, 1 + 4) pictures, each drawn');
});
