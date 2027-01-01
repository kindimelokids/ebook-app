// Shared by the f05 types suite (p6-f05-08). Test-first: `generation`'s attempt makes only a Course book when this is written, so each
// test drives the public `createGeneration` and names, in its failure, the behaviour that is missing (never an import error).
//
// Real: `db` (a throwaway Postgres 17), `generation`'s steps and status, `library` and `blob-store` (a temp folder), `validator.freeChecks`
// and `layout.imagePlaces`. Fake: the writer, the pictures, the render and the judge (module map §Allowed calls, row `generation`). No
// network, no key, no `.env.local`. Shapes are plan `feature-05-book-types.md` §Type interface and plan `feature-03-generation.md`
// §Generation interface only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, close, query, tx, inTx } from '../../src/modules/db/index.ts';
import * as blobs from '../../src/modules/blob-store/index.ts';
import * as library from '../../src/modules/library/index.ts';
import * as validator from '../../src/modules/validator/index.ts';
import { imagePlaces } from '../../src/modules/layout/index.ts';
import { WriterError } from '../../src/modules/writer/index.ts';
import * as generation from '../../src/modules/generation/index.ts';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';
import { asGeneral, caseSample } from '../../test/helpers/case-book.ts';
import { howToSample } from '../../test/helpers/how-to-book.ts';
import { pictureGenerated } from '../../test/helpers/picture-book.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from '../../test/helpers/course-book.ts';

export type Json = Record<string, any>;
export type Lang = 'en' | 'hi';
export type Kind = 'case' | 'how-to' | 'picture' | 'course';

/** `book-model`'s profile type and `layout`'s template type of each kind. */
export const PROFILE_TYPE: Record<Kind, string> = { case: 'reference-case-book', 'how-to': 'how-to-guide', picture: 'picture-book', course: 'course-workbook' };
export const LAYOUT_TYPE: Record<Kind, string> = { case: 'reference-case-book', 'how-to': 'how-to-guide', picture: 'picture-book', course: 'course' };
const NAME: Record<Kind, string> = { case: 'case book', 'how-to': 'how-to', picture: 'picture book', course: 'Course book' };

/** The tiers as `catalog` seeds them (`p6-f02-06` AC2): T, the image count, and K, the chapter cap. */
export const TIERS = { basic: { imageCount: 5, chapterCap: 7 }, premium: { imageCount: 10, chapterCap: 45 } } as const;
export type Tier = keyof typeof TIERS;

export const NOW = Date.parse('2027-01-02T06:00:00Z');
export const AUTHOR = 'Asha Rao';
export const POLICY = { maxAttempts: 4, lateAt: new Date(NOW + 30 * 60_000), endAt: new Date(NOW + 24 * 3_600_000) };

// ---- Fixtures ---------------------------------------------------------------------------------------------------------------------

/**
 * One order's book. `plan` is what the fake writer's outline plans: a case book's cases by chapter, a picture book's pages by part, a
 * how-to's steps by chapter (each chapter written with that many steps), or a Course book's chapter count (one number).
 */
export type Book = { kind: Kind; lang: Lang; pages: number; tier: Tier; extras: 'all' | 'none'; plan: number[] };

const ALL = { tips: true, worksheet: true, mcqs: true, qna: true, checklist: true };
const NONE = { tips: false, worksheet: false, mcqs: false, qna: false, checklist: false };

/** The sample book of the kind and language, as the fakes copy their parts from it: every one valid against `book-model`. */
function sampleOf(kind: Kind, lang: Lang): Json {
  if (kind === 'case') return asGeneral(caseSample(lang));
  if (kind === 'how-to') return howToSample(lang);
  if (kind === 'picture') return pictureGenerated(lang);
  return { profile: profileOf(lang), backCover: backCoverAnswer(lang) };
}

/** The order's profile: the sample's, at the book's pages, tier and extras (a picture book is never ordered with the checklist, AC16). */
export function profileFor(book: Book): Json {
  const profile = structuredClone(sampleOf(book.kind, book.lang).profile);
  const extras = book.extras === 'all' ? { ...ALL } : { ...NONE };
  if (book.kind === 'picture') extras.checklist = false;
  return { ...profile, type: PROFILE_TYPE[book.kind], pagesOrdered: book.pages, tier: book.tier, extrasOrdered: extras };
}

const ordered = (profile: Json): string[] => Object.entries(profile.extrasOrdered).filter(([, on]) => on).map(([k]) => k);
const onlyOrdered = (extras: Json, profile: Json): Json => Object.fromEntries(ordered(profile).filter((k) => k in extras).map((k) => [k, structuredClone(extras[k])]));

/** Words as the writer counts them (`writer`'s `countWords`): every text, split on white space, but a block's `kind`. */
export const wordsIn = (x: unknown): number =>
  typeof x === 'string' ? x.split(/\s+/).filter(Boolean).length
    : Array.isArray(x) ? x.reduce((n: number, v) => n + wordsIn(v), 0)
    : x && typeof x === 'object' ? Object.entries(x).reduce((n: number, [k, v]) => (k === 'kind' ? n : n + wordsIn(v)), 0) : 0;

/** The fake writer's outline of the book, in the writer's shape for its type (plan §Type interface, `writer.outline`). */
export function outlineOf(book: Book): Json {
  const s = sampleOf(book.kind, book.lang);
  const hi = book.lang === 'hi';
  if (book.kind === 'course') return outlineAnswer(book.lang, book.plan[0]);
  if (book.kind === 'case') {
    return {
      title: s.cover.title,
      chapters: book.plan.map((cases, c) => ({
        title: `${s.body.chapters[c % s.body.chapters.length].title} ${c + 1}`,
        cases: Array.from({ length: cases }, (_, k) => ({ title: `${s.body.chapters[0].cases[k % s.body.chapters[0].cases.length].title} ${c + 1}.${k + 1}` })),
      })),
    };
  }
  if (book.kind === 'how-to') {
    const profile = profileFor(book);
    return {
      title: s.cover.title,
      chapters: book.plan.map((steps, c) => {
        const title = `${hi ? 'अध्याय' : 'Chapter'} ${c + 1}: ${s.body.chapters[c % s.body.chapters.length].title}`;
        return { title, targetWords: wordsIn(howToOther(s.body.chapters[0], title, profile)) + STEP_WORDS * steps };
      }),
    };
  }
  return {
    title: s.cover.title,
    chapters: [],
    parts: book.plan.map((pages, p) => ({ title: `${s.body.parts[p % s.body.parts.length].title} ${p + 1}`, pages })),
    letsTalkAndPlay: ordered(profileFor(book)).length > 0,
  };
}

/** The words of one step the fake writes when its words are asked (`Options.howToWords`): a title and its text. */
export const STEP_WORDS = 35;

/** A how-to chapter's parts but its steps, from the sample's first chapter: the four other parts and the extras ordered. */
function howToOther(from: Json, title: string, profile: Json): Json {
  return { title, achieve: from.achieve, needs: from.needs, mistakes: from.mistakes, check: from.check, extras: onlyOrdered(from.extras, profile) };
}

/**
 * The words the fake render sets on a how-to page. A chapter starts a page and takes a page for each of these words or part of them, its
 * step pictures' captions not counted: the model the fit's words move, as the how-to template's pages are moved by words.
 */
export const HOWTO_WORDS_PER_PAGE = 250;
const howToPages = (chapter: Json): number => {
  const text = { ...chapter, steps: (chapter.steps ?? []).map((st: Json) => ({ title: st.title, text: st.text })) };
  return Math.max(1, Math.ceil(wordsIn(text) / HOWTO_WORDS_PER_PAGE));
};

/** The units a book's pages are counted in by the fake render: its cases, its story pages; 0 for a how-to or Course book. */
export function unitsOf(kind: Kind, content: Json): number {
  if (kind === 'case') return content.body.chapters.reduce((n: number, c: Json) => n + c.cases.length, 0);
  if (kind === 'picture') return content.body.parts.reduce((n: number, p: Json) => n + p.pages.length, 0);
  return 0;
}
export const plannedUnits = (book: Book): number => (book.kind === 'case' || book.kind === 'picture' ? book.plan.reduce((a, b) => a + b, 0) : 0);

/** A case part far longer than its box: the render clips it and lists it in `overflows` (ADR 0003 Decision 5). */
export const LONG_PART: Record<Lang, string> = {
  en: Array.from({ length: 24 }, (_, i) => `Sentence ${i + 1} of a history that runs on well past the room its box gives it on the case page.`).join(' '),
  hi: Array.from({ length: 24 }, (_, i) => `यह इतिहास का वाक्य ${i + 1} है जो केस पन्ने पर अपने डिब्बे से बहुत आगे चला जाता है।`).join(' '),
};
/** A story page of 4 sentences, one more than a page holds (feature-05 AC15, AC28). */
export const FOUR_SENTENCES: Record<Lang, string> = {
  en: 'Pip ran up the hill. Pip jumped over a log. Pip sat on the grass. Pip smiled at the sky.',
  hi: 'पिप पहाड़ी पर दौड़ा। पिप लकड़ी पर कूदा। पिप घास पर बैठा। पिप आसमान को देखकर मुस्कुराया।',
};

// ---- The world --------------------------------------------------------------------------------------------------------------------

export type Options = {
  /** The pages the render reports for the content of its call n (from 1); by default the page model of `pageModel`. */
  pagesOf?: (content: Json, n: number) => number;
  /** The first render's pages less N+1, for the page model: each case or story page is one page more or less from there. */
  delta?: number;
  /** A case (chapter, case, from 0) whose first write has a part longer than its box. */
  longPart?: { chapter: number; case: number };
  /** A story page (part, page, from 0) whose part's first write gives it 4 sentences. */
  fourSentences?: { part: number; page: number };
  /**
   * The how-to chapter's words at its write n (from 1), for the words asked; steps of `STEP_WORDS` fill it. Given, the render's page model
   * counts the how-to by its words (`HOWTO_WORDS_PER_PAGE`): a book whose every chapter holds its outline target's words has N+1+`delta`.
   */
  howToWords?: (asked: number, n: number) => number;
  /** The parts written and pictures made at once (`GenerationDeps.concurrency`); the module's default when absent. */
  concurrency?: number;
};

export type Call = { step: 'outline' | 'part' | 'image' | 'render' | 'free-checks' | 'judge'; inTx: boolean; [k: string]: any };

let testPg: TestPg;
let blobDir: string;

/** Starts the suite's database and blob folder; call from `before`. */
export async function startAll(): Promise<void> {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-f05-types-blobs-'));
  blobs.connect(blobs.localFolder(blobDir));
}
export async function stopAll(): Promise<void> {
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(blobDir, { recursive: true, force: true });
}
/** A clean schema for each test. */
export async function resetAll(): Promise<void> {
  await query('drop schema public cascade');
  await query('create schema public');
  await validator.setup();
  await library.setup();
  await generation.setup();
}

const image = (asset: string) => ({ asset, source: 'generated' });

/**
 * A world for one order of `book`: the fakes, `generation` built on them, and the job started as `orders` starts it (a book being made
 * and its job in one db.tx). Every fake call is logged in order in `calls`; each picture made and each render also log `gen.status`.
 */
export async function world(book: Book, o: Options = {}) {
  const calls: Call[] = [];
  const statuses: { at: 'image' | 'render'; n: number; status: Json | null }[] = [];
  const sample = sampleOf(book.kind, book.lang);
  const profile = profileFor(book);
  let jobId = '';
  const count = new Map<string, number>();
  const nth = (key: string) => {
    const n = (count.get(key) ?? 0) + 1;
    count.set(key, n);
    return n;
  };
  const unsupported = (ref: Json): never => {
    const parts: Record<Kind, string> = {
      case: "{kind: 'case', chapter, case}, {kind: 'extras', chapter} and {kind: 'back-cover'}",
      'how-to': "{kind: 'howto-chapter', chapter} and {kind: 'back-cover'}",
      picture: "{kind: 'story-part', part, pages}, {kind: 'lets-talk-and-play'} and {kind: 'back-cover'}",
      course: "{kind: 'chapter', chapter} and {kind: 'back-cover'}",
    };
    throw new WriterError('unsupported', `a ${NAME[book.kind]} has no part ${JSON.stringify(ref)}: generation asks for ${parts[book.kind]} (f05 plan §Type interface)`);
  };

  // What each part is written from: the sample's parts, in the book's language
  const caseTemplate = book.kind === 'case' ? sample.body.chapters[0].cases[0] : null;
  const caseExtras = book.kind === 'case' ? onlyOrdered(sample.body.chapters[0].extras, profile) : {};
  const howTo = book.kind === 'how-to' ? sample.body.chapters[0] : null;
  const howToSteps: Json[] = book.kind === 'how-to' ? sample.body.chapters.flatMap((c: Json) => c.steps) : [];
  const stepPool: string[] = howToSteps.flatMap((st) => st.text.join(' ').split(/\s+/));
  const storyTexts: string[] = book.kind === 'picture' ? sample.body.parts.flatMap((p: Json) => p.pages.map((g: Json) => g.text)) : [];
  /** Each story part's page texts at each of its writes, in order. */
  const storyWrites = new Map<number, string[][]>();

  const writer = {
    async outline(spec: Json) {
      calls.push({ step: 'outline', inTx: inTx(), spec: structuredClone(spec) });
      return outlineOf(book);
    },
    async writePart(spec: Json, ref: Json, feedback?: Json) {
      const n = nth(`part:${JSON.stringify(ref.kind === 'story-part' ? { kind: ref.kind, part: ref.part } : ref)}`);
      const call: Call = { step: 'part', inTx: inTx(), ref: structuredClone(ref), feedback: structuredClone(feedback), outline: structuredClone(spec?.outline), costRef: spec?.costRef, n };
      calls.push(call);
      if (ref.kind === 'back-cover') return { part: structuredClone(sample.backCover), words: wordsIn(sample.backCover) };
      if (book.kind === 'course') {
        if (ref.kind !== 'chapter') unsupported(ref);
        return { part: chapterAnswer(book.lang, ref.chapter), words: 1500 };
      }
      if (book.kind === 'case') {
        if (ref.kind === 'extras') return { part: structuredClone(caseExtras), words: wordsIn(caseExtras) };
        if (ref.kind !== 'case') unsupported(ref);
        const chapter = spec.outline?.chapters?.[ref.chapter];
        assert.ok(chapter && Array.isArray(chapter.cases), `generation wrote case ${JSON.stringify(ref)} from an outline with no such chapter`);
        assert.ok(Number.isInteger(ref.case) && ref.case >= 0 && ref.case <= chapter.cases.length, `case ${ref.case} of chapter ${ref.chapter}: one more case has the index of the chapter's case count (${chapter.cases.length})`);
        const title = ref.case < chapter.cases.length ? chapter.cases[ref.case].title : `${caseTemplate!.title} ${ref.chapter + 1}.${ref.case + 1} (${book.lang === 'hi' ? 'नया' : 'new'} ${n})`;
        const parts = structuredClone(caseTemplate!.parts);
        if (o.longPart && o.longPart.chapter === ref.chapter && o.longPart.case === ref.case && n === 1) parts[0] = [{ kind: 'paragraph', text: LONG_PART[book.lang] }];
        const part = { title, parts };
        return { part, words: wordsIn(part), photoDescription: `A clinical photo for the case ${title}.` };
      }
      if (book.kind === 'how-to') {
        if (ref.kind !== 'howto-chapter') unsupported(ref);
        const asked = feedback?.targetWords ?? spec.outline.chapters[ref.chapter].targetWords;
        const other = howToOther(howTo!, spec.outline.chapters[ref.chapter].title, profile);
        // Asked its words, the fake writes steps of exactly STEP_WORDS words (a sample step's title, then the steps' own words)
        const steps = o.howToWords
          ? Array.from({ length: Math.max(1, Math.round((o.howToWords(asked, n) - wordsIn(other)) / STEP_WORDS)) }, (_, s) => {
              const from = howToSteps[(ref.chapter + s) % howToSteps.length];
              const words = Array.from({ length: STEP_WORDS - wordsIn(from.title) }, (_, k) => stepPool[(s * 7 + k) % stepPool.length]);
              return { title: from.title, text: [words.join(' ')], figure: null };
            })
          : Array.from({ length: book.plan[ref.chapter] }, (_, s) => {
              const from = howToSteps[(ref.chapter + s) % howToSteps.length];
              return { title: from.title, text: structuredClone(from.text), figure: null };
            });
        const chapter = { ...structuredClone(other), steps };
        call.words = wordsIn(chapter);
        return { part: chapter, words: call.words, figureDescriptions: chapter.steps.map((_: Json, s: number) => `Hands doing step ${s + 1} of chapter ${ref.chapter + 1}.`) };
      }
      // A picture book
      if (ref.kind === 'lets-talk-and-play') {
        if (!spec.outline?.letsTalkAndPlay) throw new WriterError('unsupported', "the book has no extras ordered, so no Let's talk and play: it is null");
        const extras = onlyOrdered(sample.body.letsTalkAndPlay, profile);
        return { part: extras, words: wordsIn(extras) };
      }
      if (ref.kind !== 'story-part') unsupported(ref);
      const outlined = spec.outline?.parts?.[ref.part];
      assert.ok(outlined, `generation wrote story part ${JSON.stringify(ref)} from an outline with no such part`);
      assert.ok(Number.isInteger(ref.pages) && ref.pages >= 1, `a story part is written with 1 page or more, not ${ref.pages}`);
      // Each write of a part starts its texts at a place of its own, so a page kept from one write is told from another's
      const texts = Array.from({ length: ref.pages }, (_, q) => storyTexts[(ref.part * 5 + q + (n - 1) * 3) % storyTexts.length]);
      if (o.fourSentences && o.fourSentences.part === ref.part && n === 1 && o.fourSentences.page < ref.pages) texts[o.fourSentences.page] = FOUR_SENTENCES[book.lang];
      storyWrites.set(ref.part, [...(storyWrites.get(ref.part) ?? []), texts]);
      const part = { title: outlined.title, pages: texts.map((text) => ({ text })) };
      return { part, words: wordsIn(part), pictureDescriptions: texts.map((_, q) => `A picture for page ${q + 1} of part ${ref.part + 1}.`) };
    },
  };

  let assets = 0;
  const layoutCalls: [string, string][] = [];
  const images = {
    async styleGuide(bookId: string, presetId?: string | null) {
      return { guideId: `guide-${bookId}`, bookId, presetId: presetId ?? 'default', model: 'placeholder-1' };
    },
    async make(_guide: Json, request: Json, costRef: Json) {
      const call: Call = { step: 'image', inTx: inTx(), request: structuredClone(request), costRef };
      calls.push(call);
      const n = calls.filter((c) => c.step === 'image').length;
      statuses.push({ at: 'image', n, status: jobId ? structuredClone(await gen.status(jobId)) : null });
      call.assetId = `asset-${++assets}`;
      return { ok: true, assetId: call.assetId, bytes: new TextEncoder().encode(call.assetId), standIn: true };
    },
  };
  const layout = {
    imagePlaces: (type: string, format: string) => {
      layoutCalls.push([type, format]);
      return imagePlaces(type as never, format as never);
    },
  };
  const units0 = plannedUnits(book);
  const outlined = outlineOf(book);
  const pageModel = (content: Json) => {
    const base = book.pages + 1 + (o.delta ?? 0);
    if (book.kind !== 'how-to' || !o.howToWords) return base + (unitsOf(book.kind, content) - units0);
    // A how-to counted by its words: each chapter's pages against those of its outline target's words
    const planned = (c: number) => Math.max(1, Math.ceil(outlined.chapters[c].targetWords / HOWTO_WORDS_PER_PAGE));
    return base + content.body.chapters.reduce((n: number, chapter: Json, c: number) => n + howToPages(chapter) - planned(c), 0);
  };
  let renders = 0;
  const render = async (content: Json, format: string, request: Json) => {
    const n = ++renders;
    const call: Call = {
      step: 'render',
      inTx: inTx(),
      n,
      format,
      content: structuredClone(content),
      pictures: request?.pictures as ReadonlyMap<string, Uint8Array> | undefined,
      costRef: request?.costRef,
      imagesBefore: calls.filter((c) => c.step === 'image').length,
    };
    calls.push(call);
    if (calls.filter((c) => c.step === 'image').length > 0) statuses.push({ at: 'render', n, status: jobId ? structuredClone(await gen.status(jobId)) : null });
    const pages = o.pagesOf ? o.pagesOf(content, n) : pageModel(content);
    call.pages = pages;
    return { bytes: new TextEncoder().encode(`%PDF render ${n}`), pages, overflows: overflowsIn(book, content) };
  };
  const judge = async (content: Json, parts: unknown, costRef: Json, marks: Json) => {
    calls.push({ step: 'judge', inTx: inTx(), parts, costRef, marks });
    return { passed: true, chapters: [], images: [] };
  };
  const freeChecks: typeof validator.freeChecks = async (content, pageCounts, overflows, ctx) => {
    calls.push({ step: 'free-checks', inTx: inTx(), pageCounts, overflows });
    return validator.freeChecks(content, pageCounts, overflows, ctx);
  };
  const queues = new Map<string, { handler: (payload: any) => Promise<void>; settings: Json }>();
  const jobs = {
    async defineQueue(name: string, _owner: string, handler: (payload: any) => Promise<void>, settings: Json) {
      queues.set(name, { handler, settings });
    },
    async enqueue() {},
  };
  const at = o.concurrency === undefined ? {} : { concurrency: o.concurrency };
  const gen = await generation.createGeneration({ now: () => NOW, jobs, writer, images, layout, render, validator: { judge }, freeChecks, ...at } as unknown as generation.GenerationDeps);

  const tier = TIERS[book.tier];
  const spec: Json = { owner: 'orders', ownerRef: 'order-1', userId: 'user-1', profile, imageCount: tier.imageCount, chapterCap: tier.chapterCap, presetId: null, author: AUTHOR };
  const bookId = await tx(async () => library.createBook(spec.userId, profile as never));
  spec.bookId = bookId;
  jobId = await tx(async () => gen.start(spec as generation.JobSpec, POLICY as generation.Policy));
  const job = { jobId, attempt: 1, spec: structuredClone(spec) as generation.JobSpec };

  /** One attempt, as the queue's handler calls it, without the checks: the book made, or why not (a failure, or a crash it threw). */
  const attempt = async (): Promise<{ made?: generation.Made; failure?: Json; thrown?: unknown }> => {
    try {
      const result = await gen.attempt(structuredClone(job));
      return result.ok ? { made: result } : { failure: result.failure };
    } catch (e) {
      return { thrown: e };
    }
  };
  /** The queue's handler on the job's one entry: the attempt, its checks and the save. */
  const handle = async (): Promise<unknown> => {
    try {
      await queues.get('generation.attempts')!.handler({ jobId, attempt: 1 });
      return undefined;
    } catch (e) {
      return e;
    }
  };
  const of = (step: Call['step']) => calls.filter((c) => c.step === step);
  const fitRenders = () => of('render').filter((r) => r.imagesBefore === 0);
  return { gen, calls, statuses, of, fitRenders, layoutCalls, storyWrites, job, jobId, bookId, spec, profile, attempt, handle, book };
}
export type World = Awaited<ReturnType<typeof world>>;

/** The overflows the fake render reports: a case holding `LONG_PART`, a story page holding `FOUR_SENTENCES` (render's shapes). */
function overflowsIn(book: Book, content: Json): Json[] {
  const found: Json[] = [];
  if (book.kind === 'case') {
    content.body.chapters.forEach((c: Json, i: number) =>
      c.cases.forEach((k: Json, j: number) => {
        if (JSON.stringify(k.parts).includes(LONG_PART[book.lang].slice(0, 40))) found.push({ partRef: { kind: 'case', chapter: i, case: j }, neededPt: 820.5, boxPt: 611.2 });
      }),
    );
  }
  if (book.kind === 'picture') {
    content.body.parts.forEach((p: Json, i: number) =>
      p.pages.forEach((g: Json, j: number) => {
        if (g.text === FOUR_SENTENCES[book.lang]) found.push({ partRef: `body.parts[${i}].pages[${j}]`, neededPt: 97.4, boxPt: 72.0 });
      }),
    );
  }
  return found;
}

// ---- Reading what was made ------------------------------------------------------------------------------------------------------

/** What a book's content shows in each of its picture places, in book order: the place's kind and the asset in it (or `null`, unfilled). */
export function placesIn(kind: Kind, content: Json): { kind: string; where: string; asset: string | null }[] {
  const out: { kind: string; where: string; asset: string | null }[] = [{ kind: 'cover', where: 'cover', asset: content.cover?.image?.asset ?? null }];
  const chapters: Json[] = content.body?.chapters ?? [];
  if (kind === 'course') {
    chapters.forEach((c, i) => {
      out.push({ kind: 'chapter-opener', where: `chapter ${i + 1} opener`, asset: c.openerImage?.asset ?? null });
      (c.sections ?? []).forEach((s: Json, j: number) => out.push({ kind: 'section-figure', where: `section ${i + 1}.${j + 1}`, asset: s.figure?.image?.asset ?? null }));
    });
  }
  if (kind === 'case') chapters.forEach((c, i) => (c.cases ?? []).forEach((k: Json, j: number) => out.push({ kind: 'case-photo', where: `case ${i + 1}.${j + 1}`, asset: k.photo?.asset ?? null })));
  if (kind === 'how-to') chapters.forEach((c, i) => (c.steps ?? []).forEach((s: Json, j: number) => out.push({ kind: 'step-figure', where: `step ${i + 1}.${j + 1}`, asset: s.figure?.image?.asset ?? null })));
  if (kind === 'picture') (content.body?.parts ?? []).forEach((p: Json, i: number) => (p.pages ?? []).forEach((g: Json, j: number) => out.push({ kind: 'story-picture', where: `page ${i + 1}.${j + 1}`, asset: g.picture?.asset ?? null })));
  return out;
}

/** R, the required places: the cover and each course chapter opener, case photo or story page (plan §Type interface, m and R). */
export function requiredOf(kind: Kind, content: Json): number {
  if (kind === 'course') return 1 + content.body.chapters.length;
  if (kind === 'how-to') return 1;
  return 1 + unitsOf(kind, content);
}

/**
 * The book an attempt made, or a failure that names what `generation` does not do yet (`p6-f05-09`): its failure's stage, kind and reason,
 * or the error it threw.
 */
export function madeOf(result: { made?: generation.Made; failure?: Json; thrown?: unknown }, book: Book): generation.Made {
  if (result.made) return result.made;
  const what = `generation did not make the ${book.lang === 'hi' ? 'Hindi' : 'English'} ${NAME[book.kind]} of ${book.pages} pages (p6-f05-09)`;
  if (result.failure) assert.fail(`${what}: the attempt failed at ${result.failure.stage} (${result.failure.kind}): ${result.failure.reason}`);
  assert.fail(`${what}: the attempt threw, a crash and not a book: ${result.thrown instanceof Error ? result.thrown.message : String(result.thrown)}`);
}

/**
 * The renders of the fit: up to and with the first in N to N+2, or all of them when none is. A render after that one (the book with its
 * pictures, when the pictures come after the fit) is not a fit render (round 1, Low 4).
 */
export function fitRendersOf<R extends Json>(renders: readonly R[], pages: number): R[] {
  const [low, high] = range(pages);
  const landed = renders.findIndex((r) => r.pages >= low && r.pages <= high);
  return landed < 0 ? [...renders] : renders.slice(0, landed + 1);
}

export const decoded = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes ?? new Uint8Array());
export const range = (pages: number): [number, number] => [pages, pages + 2];
export const versionsOf = async (bookId: string) => query('select version_id from library_versions where book_id = $1', [bookId]);
