// p6-f05-08 AC3, on the fakes (round 1, High 1): a how-to is fitted by words, f03-10 AC2's loop (09 AC4). A book whose first render is
// outside N to N+2 is rendered again only after a fit change, and each change regenerates named chapters, each with a word target of its
// own that moves its words the way the pages must go; a chapter is regenerated at most twice (its 2 regenerations, feature-04 AC19); at
// most 6 fit renders. The fake render counts a how-to by its words (support.ts `HOWTO_WORDS_PER_PAGE`), so a fit that never changes the
// book, or gives up after one render, fails here. Named after the `p6-f05-09` criterion it checks.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../../src/modules/book-model/index.ts';
import { decoded, fitRendersOf, outlineOf, range, resetAll, startAll, stopAll, world, type Book, type Json, type World } from './support.ts';

before(startAll);
after(stopAll);
beforeEach(resetAll);

/**
 * Checks that the how-to was fitted by words: at least 2 fit renders, at most 6; before each fit render after the first, one or more
 * named chapters regenerated, each with a new word target of its own, below the words it last wrote when the render before was over
 * N+2 and above them when it was under N; no chapter regenerated more than twice. Returns the regenerations.
 */
function checkWordFit(w: World, book: Book): Json[] {
  const [low, high] = range(book.pages);
  const renders = w.of('render');
  assert.ok(renders.length > 0, 'no render at all');
  assert.ok(renders[0].pages < low || renders[0].pages > high, `the fixture's first render has ${renders[0].pages} pages: it must be outside ${low} to ${high}`);
  const fits = fitRendersOf(renders, book.pages);
  assert.ok(fits.length >= 2, `${fits.length} fit render, at ${fits[0].pages} pages: a first render outside ${low} to ${high} is fitted, changed and rendered again (09 AC4, f03-10 AC2)`);
  assert.ok(fits.length <= 6, `${fits.length} fit renders: at most 6`);

  const chapters = outlineOf(book).chapters;
  const writes = w.of('part').filter((c) => c.ref.kind === 'howto-chapter');
  // Each chapter's last words written and last target asked, as the calls went
  const lastWords = new Map<number, number>();
  const lastAsked = new Map<number, number>(chapters.map((c: Json, i: number) => [i, c.targetWords]));
  const regenerations: Json[] = [];
  let at = 0;
  for (let i = 0; i < fits.length; i++) {
    const until = w.calls.indexOf(fits[i]);
    const between = w.calls.slice(at, until).filter((c) => c.step === 'part' && c.ref.kind === 'howto-chapter');
    const again = between.filter((c) => c.n > 1);
    if (i > 0) {
      const before = fits[i - 1].pages;
      assert.ok(again.length > 0, `fit render ${i + 1} came after no chapter was regenerated: the book of ${before} pages was rendered again unchanged; each fit change regenerates chapters (f03-10 AC2's loop)`);
      for (const c of again) {
        const chapter = c.ref.chapter;
        const target = c.feedback?.targetWords;
        assert.ok(Number.isFinite(target) && target > 0, `chapter ${chapter + 1} was regenerated with no word target of its own: ${JSON.stringify(c.feedback)}`);
        assert.notEqual(target, lastAsked.get(chapter), `chapter ${chapter + 1} was regenerated with the target it was last asked (${target} words): a fit change asks for new words`);
        const wrote = lastWords.get(chapter)!;
        if (before > high) assert.ok(target < wrote, `the book had ${before} pages, over ${high}, and chapter ${chapter + 1}, which wrote ${wrote} words, was asked for ${target}: a cut asks for fewer`);
        else assert.ok(target > wrote, `the book had ${before} pages, under ${low}, and chapter ${chapter + 1}, which wrote ${wrote} words, was asked for ${target}: a book short of N asks for more`);
      }
    }
    for (const c of between) {
      if (c.feedback?.targetWords !== undefined) lastAsked.set(c.ref.chapter, c.feedback.targetWords);
      lastWords.set(c.ref.chapter, c.words);
    }
    regenerations.push(...again);
    at = until + 1;
  }
  for (const [chapter] of chapters.entries()) {
    const times = writes.filter((c) => c.ref.chapter === chapter && c.n > 1).length;
    assert.ok(times <= 2, `chapter ${chapter + 1} was regenerated ${times} times: 2 at most in an attempt (feature-04 AC19)`);
  }
  return regenerations;
}

const label = (book: Book) => `${book.lang === 'hi' ? 'Hindi' : 'English'} how-to, N = ${book.pages}, ${book.plan.length} chapters`;

for (const lang of ['en', 'hi'] as const) {
  const book: Book = { kind: 'how-to', lang, pages: 50, tier: 'basic', extras: 'all', plan: [8, 8, 8, 8, 8] };
  test(`09 AC4: a how-to over N+2 at its first render (its writer 75% over at first, then what it is asked) is fitted by words: each change regenerates named chapters with new word targets, at most 2 each, and it lands in N to N+2 within 6 fit renders (${label(book)})`, async () => {
    const w = await world(book, { howToWords: (asked, n) => (n === 1 ? Math.round(asked * 1.75) : asked) });
    const result = await w.attempt();
    const renders = w.of('render').map((r) => r.pages);
    assert.ok(result.made, `generation did not fit the how-to (p6-f05-09): ${result.failure ? `the attempt failed at ${result.failure.stage} (${result.failure.kind}): ${result.failure.reason}` : `the attempt threw: ${result.thrown instanceof Error ? result.thrown.message : String(result.thrown)}`} (renders: ${renders.join(', ') || 'none'})`);
    checkWordFit(w, book);
    const made = result.made as Json;
    const [low, high] = range(book.pages);
    const last = w.of('render').at(-1)!;
    assert.ok(made.rendered.pages >= low && made.rendered.pages <= high, `the book answered has ${made.rendered.pages} pages`);
    assert.equal(decoded(made.rendered.bytes), `%PDF render ${last.n}`, 'the book answered is the last render');
    assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
  });
}

for (const lang of ['en', 'hi'] as const) {
  const book: Book = { kind: 'how-to', lang, pages: 50, tier: 'basic', extras: 'all', plan: [8, 8, 8, 8, 8] };
  test(`09 AC4: a how-to under N at its first render (its writer 29% short on every write) is fitted by words: each change regenerates named chapters with new word targets, at most 2 each, within 6 fit renders; it lands in N to N+2 or the attempt fails on the page fit (${label(book)})`, async () => {
    // Two pages of front matter more than the plan counted, so every chapter's lost words show as pages short, in either language
    const w = await world(book, { delta: -2, howToWords: (asked) => Math.round(asked * 0.71) });
    const result = await w.attempt();
    const renders = w.of('render').map((r) => r.pages);
    const [low, high] = range(book.pages);
    if (!result.made) {
      const why = result.failure ? `failed at ${result.failure.stage} (${result.failure.kind}): ${result.failure.reason}` : `threw: ${result.thrown instanceof Error ? result.thrown.message : String(result.thrown)}`;
      assert.equal(result.failure?.kind, 'page-fit', `generation did not fit the how-to (p6-f05-09): the attempt ${why} (renders: ${renders.join(', ') || 'none'}); only the page fit may fail it here`);
    }
    checkWordFit(w, book);
    if (result.made) {
      const made = result.made as Json;
      assert.ok(made.rendered.pages >= low && made.rendered.pages <= high, `the book answered has ${made.rendered.pages} pages`);
      assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
    } else {
      const lastFit = fitRendersOf(w.of('render'), book.pages).at(-1)!;
      assert.ok(lastFit.pages < low || lastFit.pages > high, `the attempt failed on the page fit with its last render at ${lastFit.pages} pages, inside ${low} to ${high}`);
    }
  });
}
