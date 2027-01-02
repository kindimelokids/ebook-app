// p6-f05-08 AC2: a case or picture book is fitted to N to N+2 pages by whole cases or story pages, before its pictures are made, on a
// render whose frames are empty (f05 plan Risk 6): a case or story page added through `writePart` or the last removed, each change one
// fit render, at most 6; `status().images.total` = m fixed from the images stage; a book still outside after 6 renders fails the attempt
// and never reaches the save. The fake render counts each case or story page as one page (support.ts `pageModel`), its first render
// `delta` pages from N+1. Each test is named after the `p6-f05-09` criterion it checks.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../../src/modules/book-model/index.ts';
import { decoded, madeOf, outlineOf, placesIn, range, resetAll, startAll, stopAll, unitsOf, versionsOf, world, type Book, type Json, type World } from './support.ts';

before(startAll);
after(stopAll);
beforeEach(resetAll);

const unitName = (book: Book) => (book.kind === 'case' ? 'cases' : 'story pages');
const label = (book: Book, delta: number) =>
  `${book.lang === 'hi' ? 'Hindi' : 'English'} ${book.kind === 'case' ? 'case' : 'picture'} book, N = ${book.pages}${book.extras === 'all' ? ' with every extra' : ' with none'}, first render N${delta >= -1 ? '+' : ''}${delta + 1}`;

/**
 * Checks the whole-page fit of a book an attempt made: the fit renders come first, on empty frames, at most 6, each after a change of whole
 * units, the last in N to N+2 and none before it; then the m pictures, with m fixed in `status`; then one render with every picture, the
 * book answered. Returns the fit renders.
 */
function checkFit(w: World, made: Json, book: Book): Json[] {
  const [low, high] = range(book.pages);
  const renders = w.of('render');
  assert.ok(renders.length > 0, 'no render at all');
  assert.equal(renders[0].imagesBefore, 0, `the first render came after ${renders[0].imagesBefore} pictures were made: the fit runs before the images stage, on a render whose frames are empty (09 AC3, f05 plan Risk 6)`);
  const fits = w.fitRenders();
  assert.ok(fits.length <= 6, `${fits.length} fit renders: at most 6`);
  for (const r of fits) {
    const shown = placesIn(book.kind, r.content).filter((p) => p.asset && r.pictures?.has(p.asset));
    assert.deepEqual(shown.map((p) => p.where), [], `fit render ${r.n} was given pictures: its frames must be empty`);
  }
  const pages = fits.map((r) => r.pages);
  assert.ok(pages[pages.length - 1] >= low && pages[pages.length - 1] <= high, `the fit renders had ${pages.join(', ')} pages: the last must be in ${low} to ${high}`);
  assert.ok(pages.slice(0, -1).every((p) => p < low || p > high), `the fit renders had ${pages.join(', ')} pages: the fit ends at the first render in ${low} to ${high}`);
  const units = fits.map((r) => unitsOf(book.kind, r.content));
  for (let i = 1; i < units.length; i++) assert.notEqual(units[i], units[i - 1], `fit renders ${i} and ${i + 1} both had ${units[i]} ${unitName(book)}: each fit render follows a change of whole ${unitName(book)}`);

  // The images stage: after the fit, m pictures, no part written after the first, m fixed in status
  const calls = w.calls;
  const firstImage = calls.findIndex((c) => c.step === 'image');
  const lastFit = calls.indexOf(fits[fits.length - 1]);
  assert.ok(firstImage > lastFit, 'a picture was made before the fit ended');
  const writesAfter = calls.slice(firstImage).filter((c) => c.step === 'part' && (c.ref.kind === 'case' || c.ref.kind === 'story-part'));
  assert.deepEqual(writesAfter.map((c) => c.ref), [], `${unitName(book)} written after the images stage began: m is fixed from then`);
  const m = 1 + units[units.length - 1];
  assert.equal(w.of('image').length, m, `${w.of('image').length} pictures made, not m = 1 + ${units[units.length - 1]} ${unitName(book)}: no picture is thrown away`);
  for (const s of w.statuses) {
    assert.equal(s.status?.images.total, m, `status().images.total at ${s.at} ${s.n} was ${s.status?.images.total}, not m = ${m}, fixed once the images stage starts (09 AC3, feature-03 A6)`);
    if (s.at === 'image') assert.equal(s.status?.stage, 'images', `status().stage while picture ${s.n} was made`);
  }

  // The book answered is the one rendered last, with every picture, as the fit left it
  const last = renders[renders.length - 1];
  const assets = placesIn(book.kind, last.content).map((p) => p.asset);
  assert.ok(assets.every((a) => a && last.pictures?.has(a)), `the last render, the book answered, was not given every picture: ${assets.filter((a) => !a || !last.pictures?.has(a)).length} missing`);
  assert.equal(decoded(made.rendered.bytes), `%PDF render ${last.n}`, 'the PDF answered is the last render\'s, with its pictures');
  assert.ok(made.rendered.pages >= low && made.rendered.pages <= high, `${made.rendered.pages} pages`);
  assert.equal(unitsOf(book.kind, made.content), units[units.length - 1], `the book answered has the ${unitName(book)} the fit left`);
  assert.deepEqual(validate(made.content, made.createdAt), { valid: true });
  return fits;
}

/** A case book's cases by chapter, as titles. */
const caseTitles = (content: Json): string[][] => content.body.chapters.map((c: Json) => c.cases.map((k: Json) => k.title));

/** Each chapter kept its outline's cases, in order, and every case past them came from `writePart` for one more of that chapter. */
function checkCasesAdded(w: World, made: Json, book: Book): void {
  const outline = outlineOf(book);
  const final = caseTitles(made.content);
  let added = 0;
  final.forEach((titles, c) => {
    const planned = outline.chapters[c].cases.map((k: Json) => k.title);
    assert.deepEqual(titles.slice(0, planned.length), planned, `chapter ${c + 1} kept its outline's cases, in order`);
    for (let index = planned.length; index < titles.length; index++) {
      const writes = w.of('part').filter((p) => p.ref.kind === 'case' && p.ref.chapter === c && p.ref.case === index);
      assert.ok(writes.length > 0, `case ${index + 1} of chapter ${c + 1} was not written through writePart({kind: 'case', chapter: ${c}, case: ${index}})`);
      added++;
    }
  });
  assert.ok(added > 0, 'no case was added');
}

/** Each chapter's cases are the first of its outline's: only a chapter's last cases were removed, and no case was written anew. */
function checkCasesRemoved(made: Json, book: Book): void {
  const outline = outlineOf(book);
  const final = caseTitles(made.content);
  assert.equal(final.length, outline.chapters.length, 'every chapter is kept');
  final.forEach((titles, c) => {
    const planned = outline.chapters[c].cases.map((k: Json) => k.title);
    assert.deepEqual(titles, planned.slice(0, titles.length), `chapter ${c + 1}'s cases are the first ${titles.length} of its outline's: the last are removed`);
  });
  assert.ok(unitsOf('case', made.content) < outline.chapters.reduce((n: number, c: Json) => n + c.cases.length, 0), 'no case was removed');
}

/** Each part's pages are the first pages of its last write (`writePart({kind: 'story-part', part, pages})`): added by writing, the last removed. */
function checkStoryPages(w: World, made: Json, book: Book, grew: boolean): void {
  const outline = outlineOf(book);
  made.content.body.parts.forEach((part: Json, p: number) => {
    const writes = w.storyWrites.get(p) ?? [];
    assert.ok(writes.length > 0, `part ${p + 1} was never written`);
    const last = writes[writes.length - 1];
    const texts = part.pages.map((g: Json) => g.text);
    assert.deepEqual(texts, last.slice(0, texts.length), `part ${p + 1}'s pages are the first ${texts.length} its last write gave`);
  });
  const total = unitsOf('picture', made.content);
  const planned = outline.parts.reduce((n: number, p: Json) => n + p.pages, 0);
  assert.ok(grew ? total > planned : total < planned, `${total} story pages against ${planned} planned: the fit ${grew ? 'adds' : 'removes'} whole pages`);
}

// ---- Case books ------------------------------------------------------------------------------------------------------------------

for (const lang of ['en', 'hi'] as const) {
  const book: Book = { kind: 'case', lang, pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] };
  test(`09 AC3: a case book short of N gets whole cases added, each through writePart for one more, before its pictures, on empty frames, at most 6 fit renders, m fixed (${label(book, -4)})`, async () => {
    const w = await world(book, { delta: -4 });
    const made = madeOf(await w.attempt(), book);
    checkFit(w, made, book);
    checkCasesAdded(w, made, book);
  });
}

for (const [book, delta] of [
  [{ kind: 'case', lang: 'en', pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] }, 4],
  // N = 300 with no extra: 38 chapters (page-fit's max(3, round(N/8)) under K 45), 290 cases, first render N+3, one page over
  [{ kind: 'case', lang: 'hi', pages: 300, tier: 'premium', extras: 'none', plan: Array.from({ length: 38 }, (_, c) => (c < 24 ? 8 : 7)) }, 2],
] as [Book, number][]) {
  test(`09 AC3: a case book over N+2 has its last cases removed before its pictures, on empty frames, at most 6 fit renders, m fixed (${label(book, delta)})`, async () => {
    const w = await world(book, { delta });
    const made = madeOf(await w.attempt(), book);
    checkFit(w, made, book);
    checkCasesRemoved(made, book);
  });
}

// ---- Picture books ---------------------------------------------------------------------------------------------------------------

for (const lang of ['en', 'hi'] as const) {
  const book: Book = { kind: 'picture', lang, pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  test(`09 AC3: a picture book short of N gets whole story pages added through writePart before its pictures, on empty frames, at most 6 fit renders, m fixed (${label(book, -3)})`, async () => {
    const w = await world(book, { delta: -3 });
    const made = madeOf(await w.attempt(), book);
    checkFit(w, made, book);
    checkStoryPages(w, made, book, true);
  });
}

for (const [book, delta] of [
  // N = 24 with every extra a picture book takes: 16 story pages planned; Let's talk and play's fourth page makes it N+3 (p6-f05-07 round 2, Medium 2)
  [{ kind: 'picture', lang: 'en', pages: 24, tier: 'basic', extras: 'all', plan: [4, 4, 4, 4] }, 2],
  [{ kind: 'picture', lang: 'hi', pages: 24, tier: 'basic', extras: 'all', plan: [4, 4, 4, 4] }, 5],
] as [Book, number][]) {
  test(`09 AC3: a picture book over N+2 has its last story pages removed before its pictures, on empty frames, at most 6 fit renders, m fixed (${label(book, delta)})`, async () => {
    const w = await world(book, { delta });
    const made = madeOf(await w.attempt(), book);
    checkFit(w, made, book);
    checkStoryPages(w, made, book, false);
  });
}

// ---- Still outside after 6 renders ------------------------------------------------------------------------------------------------

for (const [book, pages] of [
  [{ kind: 'case', lang: 'en', pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] }, 49],
  [{ kind: 'picture', lang: 'hi', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] }, 27],
] as [Book, number][]) {
  test(`09 AC3: a ${book.kind === 'case' ? 'case' : 'picture'} book still outside N to N+2 after its fit renders (every render ${pages} pages, N = ${book.pages}) fails the attempt on the page fit, with no picture made, and never reaches the save`, async () => {
    const w = await world(book, { pagesOf: () => pages });
    // The queue's handler runs attempt 1 with its checks and the save. What the job does next (ended, or attempt 2 enqueued) is the
    // caller's policy (p6-f03-12), so only attempt 1 is read: run again, a failed attempt answers the failure it recorded (round 1, Medium 2)
    const crash = await w.handle();
    assert.equal(crash, undefined, `the queue's handler threw: ${crash instanceof Error ? crash.message : String(crash)}`);
    const rendered = w.of('render').length;
    const attempt1 = await w.attempt();
    const failure = attempt1.failure;
    assert.ok(!attempt1.made, 'attempt 1 answered a book outside N to N+2');
    assert.equal(
      failure?.kind,
      'page-fit',
      `attempt 1 ended on "${failure?.kind}" at ${failure?.stage}: ${failure?.reason ?? (attempt1.thrown instanceof Error ? attempt1.thrown.message : String(attempt1.thrown))}; a book still outside N to N+2 after its fit renders must end it on the page fit (09 AC3)`,
    );
    assert.equal(w.of('render').length, rendered, 'attempt 1, run again, rendered again instead of answering its failure');
    const renders = w.of('render');
    assert.ok(renders.length >= 2 && renders.length <= 6, `${renders.length} renders: the fit tries a change, and stops at 6`);
    assert.equal(w.of('image').length, 0, 'a picture was made: the attempt fails before any picture is made');
    assert.equal(w.of('free-checks').length + w.of('judge').length, 0, 'the checks ran on a book outside N to N+2');
    assert.deepEqual(await versionsOf(w.bookId), [], 'a version was saved');
  });
}

// ---- A fixed box's overflow is no page ---------------------------------------------------------------------------------------------

test('09 AC3: a case part longer than its box moves no page: the fit neither adds nor removes a case for it, and the overflow, naming the case, reaches the book answered', async () => {
  const book: Book = { kind: 'case', lang: 'en', pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] };
  const w = await world(book, { longPart: { chapter: 1, case: 2 } });
  const made = madeOf(await w.attempt(), book);
  const fits = checkFit(w, made, book);
  assert.equal(fits.length, 1, 'the first render is in N to N+2: one fit render');
  assert.deepEqual(caseTitles(made.content), outlineOf(book).chapters.map((c: Json) => c.cases.map((k: Json) => k.title)), 'the cases the outline planned');
  assert.deepEqual(
    made.rendered.overflows.map((f: Json) => f.partRef),
    [{ kind: 'case', chapter: 1, case: 2 }],
    'the overflow names the case, for the checks to write it again (feature-05 AC28)',
  );
});

test('09 AC3: a picture-book page of 4 sentences moves no page: the fit neither adds nor removes a story page for it, and the overflow, naming the page, reaches the book answered', async () => {
  const book: Book = { kind: 'picture', lang: 'hi', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  const w = await world(book, { fourSentences: { part: 0, page: 2 } });
  const made = madeOf(await w.attempt(), book);
  const fits = checkFit(w, made, book);
  assert.equal(fits.length, 1, 'the first render is in N to N+2: one fit render');
  assert.deepEqual((made.content as Json).body.parts.map((p: Json) => p.pages.length), book.plan, 'the story pages the outline planned');
  const named = made.rendered.overflows.map((f: Json) => f.partRef);
  assert.ok(
    named.length === 1 && (named[0] === 'body.parts[0].pages[2]' || (named[0]?.kind === 'story-part' && named[0]?.part === 0)),
    `the overflow names page 3 of part 1 (render's 'body.parts[0].pages[2]', or its part as {kind: 'story-part', part: 0}): ${JSON.stringify(named)}`,
  );
});
