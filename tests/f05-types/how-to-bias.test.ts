// p6-f05-08 AC3: the how-to's fit by words (f03-10 AC2's loop) on the real Typst templates (`p6-f05-06`), with a writer biased +75% and
// −29% on every chapter, `p4-08`'s measured extremes (`known-issues-architecture.md` §p4-12-architecture-gate round 2, finding 1), at 24,
// 50 and 300 pages: each book lands in N to N+2 within 6 fit renders, or the attempt fails on the page fit; no book answered, the book a
// save keeps, is outside N to N+2; the renders each book took are written to the test report (`t.diagnostic`).
//
// Real: Typst 0.15.1 and the themes' fonts (RENDER_TYPST_PATH, RENDER_FONT_DIR; skipped without them, as `test/generation.test.ts`'s real
// engine tests are), `layout`, `render`, the placeholder pictures, and the writer's own how-to outline (its plan, `howToPlan`, through
// `ai-text`'s fake adapter). Fake: the writer's chapters, biased. No network, no key: the dummy key below names no account and the fetch
// throws. Named after the `p6-f05-09` criterion it checks (09 AC4).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { inTx } from '../../src/modules/db/index.ts';
import * as metering from '../../src/modules/metering/index.ts';
import * as images from '../../src/modules/images/index.ts';
import { imagePlaces } from '../../src/modules/layout/index.ts';
import { createAiText, fakeAdapter, settingsFromEnv as aiSettings } from '../../src/modules/ai-text/index.ts';
import { createWriter, WriterError } from '../../src/modules/writer/index.ts';
import { checkEngine, createRender, settingsFromEnv as renderSettings } from '../../src/modules/render/index.ts';
import { validate } from '../../src/modules/book-model/index.ts';
import * as generation from '../../src/modules/generation/index.ts';
import { howToSample } from '../../test/helpers/how-to-book.ts';
import { AUTHOR, fitRendersOf, NOW, profileFor, resetAll, startAll, stopAll, TIERS, wordsIn, type Book, type Json } from './support.ts';

const real = renderSettings(process.env);
const absent =
  real.binaryPath && real.fontDir && existsSync(real.binaryPath)
    ? false
    : "needs the real Typst 0.15.1 and the themes' fonts (milestones §A, the owner's setup): set RENDER_TYPST_PATH and RENDER_FONT_DIR";

before(async () => {
  await startAll();
});
after(async () => {
  images.close();
  await stopAll();
});
beforeEach(async () => {
  await resetAll();
  await metering.setup();
  await images.setup();
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
});

/** The writer's how-to outline, its plan and all, through the text-AI port's fake adapter: it answers the chapters the prompt plans. */
function outlineWriter() {
  const ai = createAiText({
    settings: aiSettings({ DEEPSEEK_API_KEY: 'sk-test-f05-08-not-a-key' }),
    adapter: fakeAdapter((request) => {
      const planned = /Plan exactly (\d+) chapters/.exec(request.prompt);
      assert.ok(planned, 'the how-to outline prompt names its chapter count');
      return { title: 'Fix a Flat', chapters: Array.from({ length: Number(planned[1]) }, (_, i) => ({ title: `Chapter ${i + 1}: the wheel, part ${i + 1}` })) };
    }),
    record: async () => {},
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  return createWriter({ ai });
}

const sample = howToSample('en');
const pool: string[] = sample.body.chapters.flatMap((c: Json) => c.steps.flatMap((s: Json) => s.text.join(' ').split(/\s+/)));

/**
 * A how-to chapter of about `words` words as the writer counts them: the sample chapter's four other parts and the extras ordered, and
 * steps of 35 words (a title and its text from the sample's steps' words) for the rest, one step at the least; each step's figure `null`.
 */
function howToChapter(title: string, words: number, profile: Json): Json {
  const from = sample.body.chapters[0];
  const extras = Object.fromEntries(Object.entries(from.extras).filter(([k]) => profile.extrasOrdered[k]));
  const chapter: Json = { title, achieve: from.achieve, needs: from.needs, steps: [], mistakes: from.mistakes, check: from.check, extras };
  const steps = Math.max(1, Math.round((words - wordsIn(chapter)) / 35));
  let k = 0;
  chapter.steps = Array.from({ length: steps }, (_, s) => {
    const stepTitle = sample.body.chapters[s % sample.body.chapters.length].steps[s % 4].title;
    const text = Array.from({ length: 35 - wordsIn(stepTitle) }, () => pool[k++ % pool.length]).join(' ');
    return { title: stepTitle, text: [text], figure: null };
  });
  return chapter;
}

/** One attempt of the how-to on the real render, its writer `bias` over every chapter it writes; the pages of each render, in order, and each chapter write. */
async function biasedAttempt(book: Book, bias: number) {
  const profile = profileFor(book);
  const planner = outlineWriter();
  const asked: { ref: Json; asked: number; wrote: number }[] = [];
  const writer = {
    outline: planner.outline,
    async writePart(spec: Json, ref: Json, feedback?: Json) {
      if (ref.kind === 'back-cover') return { part: structuredClone(sample.backCover), words: wordsIn(sample.backCover) };
      if (ref.kind !== 'howto-chapter') {
        throw new WriterError('unsupported', `a how-to has no part ${JSON.stringify(ref)}: generation asks for {kind: 'howto-chapter', chapter} and {kind: 'back-cover'} (f05 plan §Type interface)`);
      }
      const target = feedback?.targetWords ?? spec.outline.chapters[ref.chapter].targetWords;
      const part = howToChapter(spec.outline.chapters[ref.chapter].title, Math.round(target * (1 + bias)), profile);
      const words = wordsIn(part);
      asked.push({ ref, asked: target, wrote: words });
      return { part, words, figureDescriptions: part.steps.map((_: Json, s: number) => `Hands doing step ${s + 1} of chapter ${ref.chapter + 1}.`) };
    },
  };
  const rendered = createRender({ engine: await checkEngine(real), inTx });
  const renders: { pages: number; pictures: number }[] = [];
  const render: typeof rendered = async (content, format, request) => {
    const made = await rendered(content, format, request);
    renders.push({ pages: made.pages, pictures: request.pictures?.size ?? 0 });
    return made;
  };
  const jobs = { defineQueue: async () => {}, enqueue: async () => {} };
  const unreached = async () => assert.fail('the checks run in the queue\'s handler, not in an attempt');
  const gen = await generation.createGeneration({ now: () => NOW, jobs, writer, images, layout: { imagePlaces }, render, validator: { judge: unreached }, freeChecks: unreached } as unknown as generation.GenerationDeps);
  const tier = TIERS[book.tier];
  const spec = { owner: 'orders' as const, ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile: profile as never, imageCount: tier.imageCount, chapterCap: tier.chapterCap, presetId: null, author: AUTHOR };
  let result: generation.AttemptResult | undefined;
  let thrown: unknown;
  try {
    result = await gen.attempt({ jobId: randomUUID(), attempt: 1, spec });
  } catch (e) {
    thrown = e;
  }
  return { result, thrown, renders, asked };
}

const BOOKS: Book[] = [
  { kind: 'how-to', lang: 'en', pages: 24, tier: 'basic', extras: 'all', plan: [] },
  { kind: 'how-to', lang: 'en', pages: 50, tier: 'basic', extras: 'all', plan: [] },
  { kind: 'how-to', lang: 'en', pages: 300, tier: 'premium', extras: 'none', plan: [] },
];

for (const bias of [0.75, -0.29]) {
  for (const book of BOOKS) {
    const name = `${bias > 0 ? '+' : '−'}${Math.round(Math.abs(bias) * 100)}%`;
    test(`09 AC4: a how-to of N = ${book.pages} (${book.extras === 'all' ? 'every extra' : 'no extra'}), its writer ${name} on every chapter, lands in N to N+2 within 6 fit renders on the real templates, or the attempt fails on the page fit; no book answered is outside N to N+2`, { skip: absent }, async (t) => {
      const { result, thrown, renders, asked } = await biasedAttempt(book, bias);
      // A chapter's writes after its first are its regenerations; the fit renders are those up to the first in N to N+2 (round 1, Low 4)
      const chaptersWritten = new Set(asked.map((a) => a.ref.chapter)).size;
      const regenerations = asked.length - chaptersWritten;
      const fits = fitRendersOf(renders, book.pages);
      const outcome = thrown ? `threw: ${thrown instanceof Error ? thrown.message : String(thrown)}` : result!.ok ? `made, ${result!.rendered.pages} pages` : `failed (${result!.failure.kind}): ${result!.failure.reason}`;
      t.diagnostic(`how-to N=${book.pages} bias ${name}: ${renders.length} renders, pages ${renders.map((r) => r.pages).join(', ') || 'none'}; ${fits.length} fit renders; ${asked.length} chapter writes, ${regenerations} of them regenerations; ${outcome}`);

      assert.equal(thrown, undefined, `generation does not make a how-to yet (p6-f05-09): the attempt threw, a crash and not a book: ${outcome}`);
      const [low, high] = [book.pages, book.pages + 2];
      if (!result!.ok) {
        assert.equal(result!.failure.kind, 'page-fit', `generation did not fit the how-to (p6-f05-09): the attempt ${outcome}; only the page fit may fail it here`);
        assert.ok(renders.length >= 1, 'the fit failed the book without rendering it');
        const lastPages = fits[fits.length - 1].pages;
        assert.ok(lastPages < low || lastPages > high, `the attempt failed on the page fit with its last render at ${lastPages} pages, inside ${low} to ${high}`);
      } else {
        const made = result!;
        assert.ok(made.rendered.pages >= low && made.rendered.pages <= high, `the book answered has ${made.rendered.pages} pages, outside ${low} to ${high}`);
        assert.equal(made.rendered.pages, renders[renders.length - 1].pages, 'the book answered is the last render');
        assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
      }
      assert.ok(fits.length <= 6, `${fits.length} fit renders (pages ${renders.map((r) => r.pages).join(', ')}): at most 6`);
      // A first render outside N to N+2 is fitted (round 1, High 1): rendered again after chapters are regenerated, not failed at once
      // nor rendered again unchanged
      if (renders[0].pages < low || renders[0].pages > high) {
        assert.ok(fits.length >= 2, `the first render had ${renders[0].pages} pages and the attempt ${outcome} after ${fits.length} fit render: a book outside ${low} to ${high} is fitted and rendered again (f03-10 AC2's loop)`);
        assert.ok(regenerations > 0, `the first render had ${renders[0].pages} pages and no chapter was regenerated in ${fits.length} fit renders: each fit change regenerates chapters with their word targets`);
      }
      assert.ok(asked.length > 0 && asked.every((a) => a.ref.kind === 'howto-chapter'), 'every chapter is written as a how-to chapter');
    });
  }
}
