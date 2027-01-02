// p6-f05-09 AC5, AC6 and its handoff log's story-place rewrite, on the f05 types suite's world (tests/f05-types/support.ts, read-only
// here): a crash during the whole-page fit resumes without running a finished step again; a Hindi book of each type completes with every
// AI call, picture and render against the attempt's costRef and none inside a db.tx; two cases added to one chapter are written each
// from an outline that holds the other's title; a story page the checks fail is its part written again, not a final failure.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { partName } from '../src/modules/generation/failed.ts';
import { resetAll, startAll, stopAll, unitsOf, versionsOf, world, type Book, type Json } from '../tests/f05-types/support.ts';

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
