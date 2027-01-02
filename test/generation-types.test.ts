// p6-f05-09 AC5, AC6 and its handoff log's story-place rewrite, on the f05 types suite's world (tests/f05-types/support.ts, read-only
// here): a crash during the whole-page fit resumes without running a finished step again; a Hindi book of each type completes with every
// AI call, picture and render against the attempt's costRef and none inside a db.tx; two cases added to one chapter are written each
// from an outline that holds the other's title; a story page the checks fail is its part written again, not a final failure.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { imagePlaces } from '../src/modules/layout/index.ts';
import { WriterError } from '../src/modules/writer/index.ts';
import { createAttempt } from '../src/modules/generation/attempt.ts';
import { partName } from '../src/modules/generation/failed.ts';
import { freeVerdict } from '../src/modules/generation/run.ts';
import type { AttemptFailure, GenerationDeps, JobSpec } from '../src/modules/generation/index.ts';
import { AUTHOR, NOW, outlineOf, profileFor, resetAll, startAll, stopAll, TIERS, unitsOf, versionsOf, world, type Book, type Json } from '../tests/f05-types/support.ts';

before(startAll);
after(stopAll);
beforeEach(resetAll);

const CASE_BOOK: Book = { kind: 'case', lang: 'en', pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] };

test('AC5: a crash during the whole-page fit resumes from its last finished step: no part written, and no fit render made, twice', async () => {
  // The fake render's page model, the first render N-3, so the fit adds 4 cases; the second fit render crashes once
  let crashed = false;
  const w = await world(CASE_BOOK, {
    pagesOf: (content, n) => {
      if (n === 2 && !crashed) {
        crashed = true;
        throw new Error('the worker died during fit render 2');
      }
      return CASE_BOOK.pages + 1 - 4 + (unitsOf('case', content) - 30);
    },
  });
  const first = await w.attempt();
  assert.ok(first.thrown instanceof Error && /fit render 2/.test(first.thrown.message), `the crash is thrown for the queue to run again: ${JSON.stringify(first)}`);
  const before = w.calls.length;
  assert.equal(w.of('image').length, 0, 'no picture before the fit ends');

  const second = await w.attempt();
  assert.ok(second.made, `the resumed attempt made the book: ${JSON.stringify(second.failure ?? String(second.thrown))}`);
  const again = w.calls.slice(before);
  assert.deepEqual(again.filter((c) => c.step === 'outline' || c.step === 'part').map((c) => c.ref ?? 'outline'), [], 'the outline and every part written before the crash are read back, not written again');
  const renders = again.filter((c) => c.step === 'render');
  assert.equal(renders[0].imagesBefore, 0, 'the resumed attempt renders the crashed fit render first, with no picture');
  assert.equal(unitsOf('case', renders[0].content), 34, 'the crashed fit render is of the book with its 4 cases added, read back');
  assert.equal(w.of('render').filter((r) => r.imagesBefore === 0).length, 3, 'fit render 1 is not made again: 1, the crashed 2, and 2 again');
  assert.equal(unitsOf('case', second.made.content), 34);
});

for (const kind of ['case', 'how-to', 'picture'] as const) {
  const book: Book =
    kind === 'case' ? { ...CASE_BOOK, lang: 'hi' }
    : kind === 'how-to' ? { kind, lang: 'hi', pages: 24, tier: 'basic', extras: 'all', plan: [3, 3, 3] }
    : { kind, lang: 'hi', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  test(`AC5: a Hindi ${kind} book completes on the fakes, every AI call, picture and render against the attempt's costRef and none inside a db.tx`, async () => {
    const w = await world(book);
    const result = await w.attempt();
    assert.ok(result.made, `the attempt made the book: ${JSON.stringify(result.failure ?? String(result.thrown))}`);
    const costRef = { bookId: w.bookId, jobId: w.jobId, attempt: 1 };
    const spent = w.calls.filter((c) => c.step === 'part' || c.step === 'image' || c.step === 'render');
    assert.ok(spent.length > 0);
    assert.deepEqual(spent.filter((c) => JSON.stringify(c.costRef) !== JSON.stringify(costRef)).map((c) => c.step), [], 'every call is against the attempt\'s costRef');
    assert.deepEqual(w.calls.filter((c) => c.inTx).map((c) => c.step), [], 'no call is made inside a db.tx');
  });
}

test('AC6: two cases added to one chapter: the second is written from an outline holding the first\'s title, and the two titles differ', async () => {
  // Chapter 5 has the fewest cases, so both cases the fit adds go to it
  const book: Book = { ...CASE_BOOK, plan: [6, 6, 6, 6, 4] };
  const w = await world(book, { delta: -2 });
  const result = await w.attempt();
  assert.ok(result.made, `the attempt made the book: ${JSON.stringify(result.failure ?? String(result.thrown))}`);
  const added = w.of('part').filter((c) => c.ref.kind === 'case' && c.ref.chapter === 4 && c.ref.case >= 4);
  assert.deepEqual(added.map((c) => c.ref.case), [4, 5], 'cases 5 and 6 of chapter 5 were written, in order');
  const titles = (result.made.content.body as Json).chapters[4].cases.map((k: Json) => k.title);
  assert.equal(titles.length, 6);
  assert.notEqual(titles[4], titles[5], 'the two new cases have titles of their own');
  assert.deepEqual(added[1].outline.chapters[4].cases.map((k: Json) => k.title), titles.slice(0, 5), 'the second new case was written from an outline that holds the first\'s title');
});

test('handoff log (p6-f05-07 round 1, Medium 3): a story page the free checks fail by render\'s place is its part written again, and the book saved', async () => {
  const book: Book = { kind: 'picture', lang: 'en', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  const w = await world(book, { fourSentences: { part: 0, page: 2 } });
  const crash = await w.handle();
  assert.equal(crash, undefined, `the queue's handler threw: ${crash instanceof Error ? crash.message : String(crash)}`);
  const writes = w.of('part').filter((c) => c.ref.kind === 'story-part' && c.ref.part === 0);
  assert.deepEqual(writes.map((c) => c.ref.pages), [5, 5], 'part 1 is written again with its 5 pages');
  assert.equal(w.of('free-checks').length, 2, 'the book is checked again after the part is written again');
  assert.equal((await versionsOf(w.bookId)).length, 1, 'the book is saved');
});

test('handoff log (p6-f05-01 round 1, Low 5): a failure names each part the writer is asked for, counting from 1, never a case as "the back cover"', () => {
  const named = [
    partName({ kind: 'chapter', chapter: 1 }),
    partName({ kind: 'case', chapter: 1, case: 2 }),
    partName({ kind: 'extras', chapter: 0 }),
    partName({ kind: 'howto-chapter', chapter: 3 }),
    partName({ kind: 'story-part', part: 0, pages: 4 }),
    partName({ kind: 'lets-talk-and-play' }),
    partName({ kind: 'back-cover' }),
  ];
  assert.deepEqual(named, ['chapter 2', 'case 3 of chapter 2', 'the extras of chapter 1', 'chapter 4', 'story part 1', "Let's talk and play", 'the back cover']);
});

// ---- The checks' rewrites (round 1, High 1 and 2; Medium 4): `createAttempt` with a `verify` the test answers ----------------------

const BLOCK = [{ kind: 'paragraph', text: 'A short text.' }];

/** An attempt of `book` on small fakes, checked by `verdicts` (called with the round; an answer past `most` calls throws). */
function checked(book: Book, verdicts: (round: number) => Json, most = 10) {
  const writes: Json[] = [];
  const pictures: Json[] = [];
  let renders = 0;
  let checks = 0;
  const writer = {
    outline: async () => outlineOf(book),
    async writePart(spec: Json, ref: Json) {
      writes.push(ref);
      const n = writes.filter((r) => JSON.stringify(r) === JSON.stringify(ref)).length;
      if (ref.kind === 'back-cover') return { part: { description: ['A back cover.'] }, words: 3 };
      if (book.kind === 'case' && ref.kind === 'case') {
        const title = spec.outline.chapters[ref.chapter].cases[ref.case]?.title ?? `New ${ref.chapter}.${ref.case}`;
        return { part: { title, parts: Array.from({ length: 7 }, () => BLOCK) }, words: 21, photoDescription: `Photo ${n}.` };
      }
      if (book.kind === 'case' && ref.kind === 'extras') return { part: {}, words: 0 };
      if (book.kind === 'picture' && ref.kind === 'story-part') {
        return { part: { title: spec.outline.parts[ref.part].title, pages: Array.from({ length: ref.pages }, (_, q) => ({ text: `Page ${q + 1}, write ${n}.` })) }, words: 4 * ref.pages, pictureDescriptions: Array.from({ length: ref.pages }, () => `Picture ${n}.`) };
      }
      if (book.kind === 'picture' && ref.kind === 'lets-talk-and-play') return { part: { tips: ['A tip.'] }, words: 2 };
      if (book.kind === 'how-to' && ref.kind === 'howto-chapter') {
        const steps = Array.from({ length: 3 }, (_, s) => ({ title: `Step ${s + 1}, write ${n}`, text: ['Do it.'], figure: null }));
        const part = { title: spec.outline.chapters[ref.chapter].title, achieve: ['A goal.'], needs: ['A tool.'], steps, mistakes: ['A slip.'], check: ['It works.'], extras: {} };
        return { part, words: 30, figureDescriptions: steps.map((st) => `A figure of ${st.title}.`) };
      }
      throw new WriterError('unsupported', `a ${book.kind} book has no part ${JSON.stringify(ref)}`);
    },
  };
  const images = {
    styleGuide: async (bookId: string) => ({ guideId: 'g', bookId, presetId: 'default', model: 'placeholder-1' }),
    async make(_guide: Json, request: Json) {
      pictures.push(request);
      return { ok: true, assetId: `asset-${pictures.length}`, bytes: new Uint8Array([1]), standIn: true };
    },
  };
  const render = async () => {
    renders++;
    return { bytes: new TextEncoder().encode('%PDF'), pages: book.pages + 1, overflows: [] };
  };
  const attempt = createAttempt({ now: () => NOW, writer, images, layout: { imagePlaces }, render } as unknown as GenerationDeps);
  const profile = profileFor(book);
  const tier = TIERS[book.tier];
  const spec = { owner: 'orders', ownerRef: 'o', userId: 'u', bookId: randomUUID(), profile, imageCount: tier.imageCount, chapterCap: tier.chapterCap, presetId: null, author: AUTHOR } as unknown as JobSpec;
  const run = () =>
    attempt({ jobId: randomUUID(), attempt: 1, spec }, async (made, round) => {
      checks++;
      if (checks > most) throw new Error(`the checks ran ${checks} times: the rewrites are not bounded`);
      return verdicts(round) as never;
    });
  return { run, writes, pictures, renders: () => renders, checks: () => checks };
}

const failing = (partRef: Json): Json => {
  const failure: AttemptFailure = { stage: 'checking', kind: 'check', check: 'overflow', partRef: partRef as never, reason: 'the overflow check failed' };
  return { failure, rewrite: [{ partRef, failure }] };
};

for (const [book, partRef] of [
  [CASE_BOOK, { kind: 'case', chapter: 1, case: 2 }],
  [{ kind: 'picture', lang: 'en', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] }, { kind: 'story-part', part: 2, pages: 5 }],
] as [Book, Json][]) {
  test(`round 1 High 1: a ${book.kind === 'case' ? 'case' : 'story part'} the checks fail every time is written again twice, then the attempt fails: bounded writes, checks and renders`, async () => {
    const h = checked(book, () => failing(partRef));
    const result = await h.run();
    assert.equal(result.ok, false, 'the attempt answered a book its checks failed');
    const failure = (result as { failure: AttemptFailure }).failure;
    assert.equal(failure.kind, 'check');
    assert.match(failure.reason, /no regeneration left/);
    const same = (r: Json) => r.kind === partRef.kind && r.chapter === partRef.chapter && r.case === partRef.case && r.part === partRef.part;
    assert.equal(h.writes.filter(same).length, 3, 'the part is written once, then again at each of its 2 regenerations');
    assert.equal(h.checks(), 3, 'the book is checked 3 times: as first made and after each rewrite');
    const fitRenders = 1;
    assert.equal(h.renders(), fitRenders + 3, 'one fit render, then one render a check');
  });
}

test('round 1 High 2: the free checks\' failures name the part written again: a story page or title in part 3 is part 3; Let\'s talk and play is that section', () => {
  const content = { body: { parts: [{ pages: [1, 2, 3, 4, 5] }, { pages: [1, 2, 3, 4, 5] }, { pages: [1, 2, 3, 4] }], letsTalkAndPlay: {} } } as never;
  const rewriteOf = (partRef: string, check: 'overflow' | 'counts' = 'overflow') => {
    const verdict = freeVerdict({ passed: false, failures: [{ partRef, check, detail: {} }] }, content) as { rewrite: { partRef: Json }[] };
    return verdict.rewrite.map((r) => r.partRef);
  };
  assert.deepEqual(rewriteOf('body.parts[2].pages[1]'), [{ kind: 'story-part', part: 2, pages: 4 }], 'a page of part 3');
  assert.deepEqual(rewriteOf('body.parts[2].title'), [{ kind: 'story-part', part: 2, pages: 4 }], "part 3's title on its tab or running head");
  assert.deepEqual(rewriteOf('lets-talk-and-play', 'counts'), [{ kind: 'lets-talk-and-play' }], "Let's talk and play");
  assert.deepEqual(rewriteOf('cover'), [], 'a part no writer call makes is final');
});

test('round 1 High 2: a story page of 4 sentences in part 3 has part 3 written again, not part 1, and the book saved', async () => {
  const book: Book = { kind: 'picture', lang: 'en', pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] };
  const w = await world(book, { fourSentences: { part: 2, page: 1 } });
  const crash = await w.handle();
  assert.equal(crash, undefined, `the queue's handler threw: ${crash instanceof Error ? crash.message : String(crash)}`);
  const again = w.of('part').filter((c) => c.ref.kind === 'story-part' && c.n > 1).map((c) => c.ref);
  assert.deepEqual(again, [{ kind: 'story-part', part: 2, pages: 5 }]);
  assert.equal((await versionsOf(w.bookId)).length, 1, 'the book is saved');
});

test('round 1 Medium 4 (M6): a how-to chapter the checks write again gets new step figures, drawn from its new steps', async () => {
  const book: Book = { kind: 'how-to', lang: 'en', pages: 24, tier: 'basic', extras: 'all', plan: [3, 3, 3] };
  const h = checked(book, (round) => (round === 0 ? failing({ kind: 'howto-chapter', chapter: 0 }) : { checkRecord: { passed: true } }));
  const result = await h.run();
  assert.ok(result.ok, JSON.stringify(result));
  const figure = h.pictures.filter((p) => p.placeRef === 'step-figure:1.1');
  assert.equal(figure.length, 2, 'step 1.1 is drawn again for the chapter written again');
  assert.match(figure[1].description, /write 2/, 'from the new step');
  const steps = (result.content.body as Json).chapters[0].steps;
  assert.equal(steps[0].figure.image.asset, `asset-${h.pictures.indexOf(figure[1]) + 1}`, 'the book shows the new figure');
});

test('round 1 Medium 4 (M8): a check naming a part the book does not have ends the attempt on that failure, writing nothing again', async () => {
  const h = checked(CASE_BOOK, () => failing({ kind: 'chapter', chapter: 0 }));
  const written = () => h.writes.length;
  const result = await h.run();
  assert.equal(result.ok, false);
  const failure = (result as { failure: AttemptFailure }).failure;
  assert.equal(failure.kind, 'check', `the check's failure, not ${failure.kind}: ${failure.reason}`);
  assert.equal(written(), 30 + 5 + 1, 'only the first writes: 30 cases, 5 extras, the back cover');
});
