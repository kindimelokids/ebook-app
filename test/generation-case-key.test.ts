// p6-f05-01-write-case-book.m2-key-column-steps: the case fit measures the real two-column answer key after the cases are written, and
// absorbs its spread of up to 2 pages. The cases are those of `p6-f05-01-write-case-book.m1-key-pages-by-kind` round 2, Medium 1: the
// plan (`writer`'s `casePlan`, MCQs only) reserves a key of 0.20 pages a chapter; the app's key is two columns, each chapter kept whole,
// so on Typst it came to 7 to 10 pages at 38 chapters against 8 planned, 8 at 30 chapters against 6, and 6 at 25 against 5.
//
// Real: `db` (a throwaway Postgres 17) for `generation`'s steps, the writer's own plan (`casePlan`), `layout.imagePlaces`. Fake: the
// writer (the plan's cases, each chapter's MCQs with the explanations each case names), the pictures and the render. The fake render
// counts the pages of what it is given, as the app's case book sets them: cover, title page, copyright page and back cover, a disclaimer
// page when the book has one, the contents at 0.03 pages a line, a page a case, a page of MCQs a chapter, and the answer key as `book.typ`
// `answer-key` sets it: two columns a page, each chapter's answers kept whole in one column, so the key grows in steps of whole chapters.
// Its column sizes are set so each case's key has the pages the reviewer measured on Typst; the attempt sees only the pages.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { inTx } from '../src/modules/db/index.ts';
import * as metering from '../src/modules/metering/index.ts';
import { checkEngine, createRender, settingsFromEnv as renderSettings } from '../src/modules/render/index.ts';
import { imagePlaces } from '../src/modules/layout/index.ts';
import { casePlan } from '../src/modules/writer/case-plan.ts';
import { createAttempt } from '../src/modules/generation/attempt.ts';
import type { AttemptFailure, GenerationDeps, JobSpec, Made } from '../src/modules/generation/index.ts';
import { caseSample, asGeneral } from './helpers/case-book.ts';
import { AUTHOR, NOW, profileFor, resetAll, startAll, stopAll, TIERS, unitsOf, world, type Book, type Json } from '../tests/f05-types/support.ts';

before(startAll);
after(stopAll);
beforeEach(resetAll);

const SAMPLE = asGeneral(caseSample('en'));
/** The sample's QnA model answers (16 to 17 words): explanations "as long as the author's measure". */
const LONG = SAMPLE.body.chapters[0].extras.qna.map((q: Json) => q.modelAnswer as string);
/** The sample's own MCQ explanations (4 to 11 words). */
const SHORT = SAMPLE.body.chapters[0].extras.mcqs.map((m: Json) => m.explanation as string);
/** Explanations of 4 words: a key shorter than the plan's. */
const TERSE = ['Most cases are viral.'];

/** A chapter's heading as long as "Chapter 12: Stomach, fever and urine" (36 characters, one line of a key column), or 2 longer (two). */
const heading = (chapter: number, wraps: boolean) => `Chapter ${String(chapter + 1).padStart(2, '0')}: Stomach, ${wraps ? 'fevers and urines' : 'fever and urine'}`;

// ---- The fake render's page model -------------------------------------------------------------------------------------------------

/** A key column's lines, and the lines the key's title and opening line take from each column of its first page. */
const COLUMN_LINES = 34;
const HEAD_LINES = 4;
/** A heading of more characters than this takes two lines of a column; an explanation takes a line for each of these words. */
const HEADING_CHARS = 36;
const WORDS_A_LINE = 8;

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** The lines of one chapter's answers in a key column: its heading, its letters as chips, each explanation, and the space below. */
function answerLines(chapter: Json): number {
  const mcqs: Json[] = chapter.extras?.mcqs ?? [];
  if (!mcqs.length) return 0;
  return (chapter.title.length > HEADING_CHARS ? 2 : 1) + 1 + mcqs.reduce((n, m) => n + Math.ceil(words(m.explanation ?? '') / WORDS_A_LINE), 0) + 1;
}

/** The answer key's pages: two columns a page, each chapter's answers whole in one column (the next column when they do not fit). */
function keyPages(chapters: readonly Json[]): number {
  const groups = chapters.map(answerLines).filter((n) => n > 0);
  if (!groups.length) return 0;
  let columns = 1;
  let used = 0;
  for (const lines of groups) {
    const room = COLUMN_LINES - (columns <= 2 ? HEAD_LINES : 0);
    if (used + lines > room) {
      columns++;
      used = 0;
    }
    used += lines;
  }
  return Math.ceil(columns / 2);
}

/** The book's pages as the fake render counts them. */
function pagesOf(content: Json): number {
  const chapters: Json[] = content.body.chapters;
  const cases = chapters.reduce((n, c) => n + c.cases.length, 0);
  const key = keyPages(chapters);
  const contentsLines = chapters.length + cases + (key > 0 ? 1 : 0);
  return 4 + (content.disclaimerPage ? 1 : 0) + Math.ceil((3 * contentsLines) / 100) + cases + chapters.length + key;
}

/** The disclaimer page the AI judge adds to a book it finds medical (p6-f04-05): one page more in the same render. */
const withDisclaimer = (content: Json): Json => ({ ...content, disclaimerPage: { wordings: [{ kind: 'medical', heading: 'Medical', paragraphs: ['Not advice.'] }] } });

// ---- One attempt of a case book ---------------------------------------------------------------------------------------------------

type CaseBook = {
  pages: number;
  /** Each chapter's explanations (cycled over its 5 MCQs) and whether its heading wraps, by chapter index. */
  explain: (chapter: number) => readonly string[];
  wraps: (chapter: number) => boolean;
  /** The cases of each chapter, when not the writer's own plan. */
  plan?: number[];
};

const MCQS_ONLY = { tips: false, worksheet: false, mcqs: true, qna: false, checklist: false };

/**
 * An attempt of a case book, MCQs only, on the premium tier (K 45), with no checks; every render's content and pages, in order. Given
 * `real`, the fit renders are the real render's, and the attempt is stopped at its first render with pictures (the fakes' are no images).
 */
async function attemptOf(book: CaseBook, real?: GenerationDeps['render']) {
  const profile = { ...profileFor({ kind: 'case', lang: 'en', pages: book.pages, tier: 'premium', extras: 'none', plan: [] }), extrasOrdered: MCQS_ONLY };
  const tier = TIERS.premium;
  const plan = book.plan ?? casePlan(profile as never, tier.chapterCap);
  assert.ok(plan, `the writer plans no case book of ${book.pages} pages`);
  const outline = {
    title: SAMPLE.cover.title,
    chapters: plan.map((cases, c) => ({ title: heading(c, book.wraps(c)), cases: Array.from({ length: cases }, (_, k) => ({ title: `Case ${c + 1}.${k + 1}` })) })),
  };
  const renders: { content: Json; pages: number; pictures: number }[] = [];
  const writer = {
    outline: async () => outline,
    async writePart(spec: Json, ref: Json) {
      if (ref.kind === 'back-cover') return { part: structuredClone(SAMPLE.backCover), words: 50 };
      if (ref.kind === 'case') {
        const title = spec.outline.chapters[ref.chapter].cases[ref.case]?.title ?? `New case ${ref.chapter + 1}.${ref.case + 1}`;
        return { part: { title, parts: SAMPLE.body.chapters[0].cases[0].parts }, words: 120, photoDescription: `A photo of ${title}.` };
      }
      if (ref.kind === 'extras') {
        const explanations = book.explain(ref.chapter);
        const mcqs = SAMPLE.body.chapters[0].extras.mcqs.map((m: Json, i: number) => ({ ...m, explanation: explanations[i % explanations.length] }));
        return { part: { mcqs }, words: 200 };
      }
      throw new Error(`a case book has no part ${JSON.stringify(ref)}`);
    },
  };
  let made = 0;
  const images = {
    styleGuide: async (bookId: string) => ({ guideId: 'g', bookId, presetId: 'default', model: 'placeholder-1' }),
    make: async () => ({ ok: true, assetId: `asset-${++made}`, bytes: new Uint8Array([1]), standIn: true }),
  };
  const render = async (content: Json, format: never, request: Json) => {
    if (real && request.pictures?.size) throw new Error('stopped at the pictures stage');
    const pages = real ? (await real(content as never, format, request as never)).pages : pagesOf(content);
    renders.push({ content: structuredClone(content), pages, pictures: made });
    return { bytes: new TextEncoder().encode('%PDF'), pages, overflows: [] };
  };
  const attempt = createAttempt({ now: () => NOW, writer, images, layout: { imagePlaces }, render } as unknown as GenerationDeps);
  const spec = { owner: 'orders', ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile, imageCount: tier.imageCount, chapterCap: tier.chapterCap, presetId: null, author: AUTHOR } as unknown as JobSpec;
  const result = await attempt({ jobId: randomUUID(), attempt: 1, spec }, undefined).catch((e: Error) => {
    if (real && e.message === 'stopped at the pictures stage') return null;
    throw e;
  });
  const fits = renders.filter((r) => r.pictures === 0);
  return { plan, result, renders, fits };
}

/** The key the plan reserves, as `casePlan` counts it: 0.20 pages a chapter, MCQs only, in whole pages. */
const plannedKey = (chapters: number) => Math.ceil((20 * chapters) / 100);
const casesIn = (content: Json) => content.body.chapters.reduce((n: number, c: Json) => n + c.cases.length, 0);

function madeOf(result: Made | { ok: false; failure: AttemptFailure } | null): Made {
  assert.ok(result?.ok, `the attempt failed: ${JSON.stringify((result as { failure: AttemptFailure }).failure)}`);
  return result;
}

/**
 * Checks a case of the reviewer's: the plan's chapters and key, the real key's pages, the first render's pages; then the book the attempt
 * made is in N to N+1, leaving a page for the disclaimer page the AI judge may add, and in N to N+2 with it.
 */
async function reviewerCase(book: CaseBook, expected: { chapters: number; plannedKey: number; realKey: number; firstRender: number }) {
  const { plan, result, fits } = await attemptOf(book);
  const N = book.pages;
  assert.equal(plan.length, expected.chapters, 'the writer plans the reviewer\'s chapters');
  assert.equal(plannedKey(plan.length), expected.plannedKey, 'the plan reserves the reviewer\'s key pages');
  assert.equal(keyPages(fits[0].content.body.chapters), expected.realKey, 'the first fit render\'s key has the pages the reviewer measured');
  assert.equal(fits[0].pages, expected.firstRender, 'the first fit render has the plan\'s N+1 less the planned key, plus the real key');
  const made = madeOf(result);
  const pages = made.rendered.pages;
  assert.ok(pages >= N && pages <= N + 1, `the book has ${pages} pages: the case fit stops in ${N} to ${N + 1}, leaving a page for the judge's disclaimer page (fit renders: ${fits.map((f) => f.pages).join(', ')})`);
  const judged = pagesOf(withDisclaimer(made.content as Json));
  assert.equal(judged, pages + 1);
  assert.ok(judged >= N && judged <= N + 2, `with the disclaimer page the judge adds the book has ${judged} pages: it must have ${N} to ${N + 2}`);
  return { made, fits };
}

// ---- AC3: the reviewer's cases ----------------------------------------------------------------------------------------------------

test('AC3: N=300, K=45, MCQs only, 38 chapters, explanations as long as the sample\'s QnA sentences, headings that wrap: key 10 pages against 8 planned, first render N+3, the book in N to N+2 with and without the judge\'s disclaimer page', async () => {
  const { fits } = await reviewerCase({ pages: 300, explain: () => LONG, wraps: () => true }, { chapters: 38, plannedKey: 8, realKey: 10, firstRender: 303 });
  assert.equal(casesIn(fits[0].content) - casesIn(fits[fits.length - 1].content), 2, 'the 2 pages the key came over are 2 cases removed');
});

test('AC3: N=240, 30 chapters, the same explanations and headings: key 8 pages against 6 planned, the book in N to N+2 with and without the judge\'s disclaimer page', async () => {
  await reviewerCase({ pages: 240, explain: () => LONG, wraps: () => true }, { chapters: 30, plannedKey: 6, realKey: 8, firstRender: 243 });
});

for (const wraps of [false, true]) {
  test(`AC3: N=200, 25 chapters, headings ${wraps ? 'that wrap' : 'of one line'}: key 6 pages against 5 planned, first render N+2, the book in N to N+1 without the judge's disclaimer page and N to N+2 with it`, async () => {
    // Half the chapters' explanations as long as the QnA sentences, half the sample's own: 6 pages at either heading length
    const { fits } = await reviewerCase({ pages: 200, explain: (c) => (c < 13 ? LONG : SHORT), wraps: () => wraps }, { chapters: 25, plannedKey: 5, realKey: 6, firstRender: 202 });
    assert.equal(fits.length, 2, 'the first render, at N+2, is fitted once: one case removed for the judge\'s page');
    assert.equal(casesIn(fits[0].content) - casesIn(fits[1].content), 1);
  });
}

test('AC3: N=300, 38 chapters, the sample\'s own shorter MCQ explanations: key 7 pages against 8 planned, the book at N after one fit render', async () => {
  const { made, fits } = await reviewerCase({ pages: 300, explain: () => SHORT, wraps: () => false }, { chapters: 38, plannedKey: 8, realKey: 7, firstRender: 300 });
  assert.equal(fits.length, 1, 'a first render at N is kept: no case added or removed');
  assert.equal(made.rendered.pages, 300);
});

// ---- AC1, AC2: the fit moves by the key the render measured -----------------------------------------------------------------------

test('AC1: the fit renders come after every case and extras is written, each with every chapter\'s answers, and the fit moves by the pages the render measured, not the plan\'s key', async () => {
  // The same plan of 38 chapters, two keys: 10 pages (the long explanations) and 7 (the sample's)
  const long = await attemptOf({ pages: 300, explain: () => LONG, wraps: () => true });
  await resetAll();
  const short = await attemptOf({ pages: 300, explain: () => SHORT, wraps: () => false });
  assert.deepEqual(long.plan, short.plan, 'one plan for both books');
  for (const { fits, plan } of [long, short]) {
    const first = fits[0].content.body.chapters as Json[];
    assert.equal(first.length, plan.length);
    assert.ok(first.every((c, i) => c.cases.length === plan[i] && c.extras?.mcqs?.length === 5 && c.extras.mcqs.every((m: Json) => m.explanation)), 'the first fit render has every case and every chapter\'s MCQs with their explanations: the key it sets is the real one');
  }
  assert.deepEqual([long.fits[0].pages, short.fits[0].pages], [303, 300], 'the two first renders differ by the keys\' pages alone');
  assert.equal(casesIn(long.fits[long.fits.length - 1].content), casesIn(long.fits[0].content) - 2, 'the long key: 2 cases removed');
  assert.equal(long.fits.length, 2);
  assert.equal(short.fits.length, 1, 'the short key: nothing to change');
});

test('AC2: a key 2 pages under the plan (N-1) is absorbed by cases added, the book in N to N+1', async () => {
  // 38 chapters, 30 of them with 4-word explanations: a key of 6 pages against 8 planned
  const book: CaseBook = { pages: 300, explain: (c) => (c < 30 ? TERSE : SHORT), wraps: () => false };
  const { fits, result } = await attemptOf(book);
  assert.equal(keyPages(fits[0].content.body.chapters), 6, 'the key is 6 pages');
  assert.equal(fits[0].pages, 299, 'the first render is N-1');
  assert.equal(casesIn(fits[fits.length - 1].content) - casesIn(fits[0].content), 2, 'the 2 pages missing are 2 cases added');
  const pages = madeOf(result).rendered.pages;
  assert.ok(pages >= 300 && pages <= 301, `${pages} pages`);
});

test('AC2: a book at N+2 with no chapter that can spare a case is kept at N+2, not failed', async () => {
  // 3 chapters of one case each: the key of 3 long chapters is 1 page; the render is N+2 whatever the fit does
  const N = 10;
  const { result, fits } = await attemptOf({ pages: N, plan: [1, 1, 1], explain: () => LONG, wraps: () => true });
  assert.equal(fits[0].pages, N + 2, 'the fake book is N+2');
  assert.equal(fits.length, 1, 'no case can go, so the first render is kept');
  assert.equal(madeOf(result).rendered.pages, N + 2);
});

test('AC2: a case book still at N+2 on its last fit render is kept there, not failed on the page fit', async () => {
  // The f05 types suite's case book (30 cases, 5 chapters, N = 44): 5 fit renders at N+5, each followed by 4 cases removed, then N+2
  const book: Book = { kind: 'case', lang: 'en', pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] };
  const w = await world(book, { pagesOf: (_content, n) => (n < 6 ? book.pages + 5 : book.pages + 2) });
  const result = await w.attempt();
  assert.ok(result.made, `the attempt made the book: ${JSON.stringify(result.failure ?? String(result.thrown))}`);
  assert.equal(w.fitRenders().length, 6, 'six fit renders');
  assert.equal(result.made.rendered.pages, book.pages + 2);
  assert.equal(unitsOf('case', result.made.content), 30 - 5 * 4, 'a case remains to spare, and the sixth render is kept all the same');
});

test('AC2: the page left for the judge\'s disclaimer page is the case fit\'s alone: a picture book\'s first render at N+2 is kept', async () => {
  const book: Book = { kind: 'picture', lang: 'en', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  const w = await world(book, { delta: 1 });
  const result = await w.attempt();
  assert.ok(result.made, `the attempt made the book: ${JSON.stringify(result.failure ?? String(result.thrown))}`);
  assert.deepEqual(w.fitRenders().map((r) => r.pages), [book.pages + 2], 'one fit render, at N+2');
});

// ---- On the real Typst render ------------------------------------------------------------------------------------------------------

const typst = renderSettings(process.env);
const absent = typst.binaryPath && typst.fontDir && existsSync(typst.binaryPath) ? false : "needs the real Typst 0.15.1 and the case theme's fonts: set RENDER_TYPST_PATH and RENDER_FONT_DIR";

for (const [name, book] of [
  ['N=300, 38 chapters, long explanations, headings that wrap', { pages: 300, explain: () => LONG, wraps: () => true }],
  ['N=240, 30 chapters, long explanations, headings that wrap', { pages: 240, explain: () => LONG, wraps: () => true }],
  ['N=200, 25 chapters, half the explanations long, headings of one line', { pages: 200, explain: (c: number) => (c < 13 ? LONG : SHORT), wraps: () => false }],
  ['N=300, 38 chapters, the sample\'s own explanations', { pages: 300, explain: () => SHORT, wraps: () => false }],
] as [string, CaseBook][]) {
  test(`AC1, AC3 on real Typst: ${name}: the fit renders the real two-column key and stops in N to N+1`, { skip: absent }, async () => {
    await metering.setup();
    const real = createRender({ engine: await checkEngine(typst), inTx });
    const { fits } = await attemptOf(book, real);
    const last = fits[fits.length - 1].pages;
    assert.ok(fits.length <= 6 && last >= book.pages && last <= book.pages + 1, `fit renders ${fits.map((f) => f.pages).join(', ')}: the last must be in ${book.pages} to ${book.pages + 1}`);
  });
}
