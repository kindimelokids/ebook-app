// p6-f05-08 AC1: m = max(T, R) pictures for every type, R its required places (plan `feature-05-book-types.md` §Type interface), the
// required places first, then the optional ones in book order, each at its place's size from `layout.imagePlaces(type, 'screen')`.
// Each test is named after the `p6-f05-09` criterion it checks. A Course book, which `p6-f03-10` already makes, is one row of the
// test with the other types (known-issues-f05 §p5-04 round 1, finding 5): the test fails while any type's row fails.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { validate } from '../../src/modules/book-model/index.ts';
import { imagePlaces } from '../../src/modules/layout/index.ts';
import { LAYOUT_TYPE, madeOf, placesIn, requiredOf, resetAll, startAll, stopAll, world, type Book, type Lang } from './support.ts';

before(startAll);
after(stopAll);
beforeEach(resetAll);

/** The optional places (course sections, how-to steps); every other place is required (feature-05 AC21, A5). */
const OPTIONAL = new Set(['section-figure', 'step-figure']);

/** One row: the book, the m the plan's rule gives it, and why. */
type Row = { book: Book; m: number; why: string };

const rows = (lang: Lang): Row[] => [
  // A how-to's only required place is its cover: m = T, the cover and then the first 4 step figures in book order, over two chapters
  { book: { kind: 'how-to', lang, pages: 24, tier: 'basic', extras: 'all', plan: [3, 3, 3] }, m: 5, why: 'Basic how-to: max(T 5, R 1), the cover and the first 4 step figures' },
  { book: { kind: 'case', lang, pages: 44, tier: 'basic', extras: 'all', plan: [6, 6, 6, 6, 6] }, m: 31, why: 'a 30-case Basic case book: max(T 5, R 1 + 30)' },
  { book: { kind: 'picture', lang, pages: 30, tier: 'premium', extras: 'all', plan: [5, 5, 5, 4] }, m: 20, why: 'a Premium picture book of 19 story pages: max(T 10, R 1 + 19)' },
  { book: { kind: 'course', lang, pages: 50, tier: 'basic', extras: 'all', plan: [7] }, m: 8, why: 'a 7-chapter Basic Course: max(T 5, R 1 + 7), as f03-10 makes it (unchanged)' },
];

/** What is wrong with the pictures of one row's book, or nothing. */
async function problemsOf({ book, m, why }: Row): Promise<string[]> {
  const w = await world(book, { concurrency: 1 });
  const made = madeOf(await w.attempt(), book);
  const content = made.content as Record<string, any>;
  const problems: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) problems.push(what);
  };

  check(w.layoutCalls.some(([type, format]) => type === LAYOUT_TYPE[book.kind] && format === 'screen'), `the frames were not asked of layout.imagePlaces('${LAYOUT_TYPE[book.kind]}', 'screen'): ${JSON.stringify(w.layoutCalls)}`);
  const pictures = w.of('image');
  check(pictures.length === m, `${pictures.length} pictures made, not m = ${m}`);

  // Each place in the book: the required ones all filled; the optional ones filled in book order up to m, and no more
  const places = placesIn(book.kind, content);
  const required = places.filter((p) => !OPTIONAL.has(p.kind));
  const optional = places.filter((p) => OPTIONAL.has(p.kind));
  check(required.length === requiredOf(book.kind, content), `${required.length} required places in the book, not R = ${requiredOf(book.kind, content)}`);
  const unfilled = required.filter((p) => !p.asset).map((p) => p.where);
  check(unfilled.length === 0, `required places left empty: ${unfilled.join(', ')}`);
  const filledOptional = optional.map((p) => p.asset !== null);
  const expected = optional.map((_, i) => i < m - required.length);
  check(JSON.stringify(filledOptional) === JSON.stringify(expected), `optional places filled ${optional.filter((p) => p.asset).map((p) => p.where).join(', ') || 'none'}; the first ${m - required.length} in book order were wanted`);

  // Made in that order: the required places first, then the optional ones, each in book order
  const inOrder = [...required, ...optional].filter((p) => p.asset).map((p) => p.asset);
  const makeOrder = pictures.map((c) => c.assetId);
  check(JSON.stringify(makeOrder) === JSON.stringify(inOrder), `pictures made in the order ${JSON.stringify(makeOrder)}, not the required places first, then the optional ones, in book order: ${JSON.stringify(inOrder)}`);

  // Each at its place's size, from the real layout's frames for the type
  const frames = new Map(imagePlaces(LAYOUT_TYPE[book.kind] as never, 'screen').map((f) => [f.placeRef as string, f]));
  for (const c of pictures) {
    const place = places.find((p) => p.asset === c.assetId);
    if (!place) {
      problems.push(`the picture ${c.assetId} (${c.request.placeRef}) is in no place of the book`);
      continue;
    }
    const frame = frames.get(place.kind)!;
    check(c.request.widthPx === frame.widthPx && c.request.heightPx === frame.heightPx, `${place.where} was asked at ${c.request.widthPx}×${c.request.heightPx} px, not its ${place.kind} frame's ${frame.widthPx}×${frame.heightPx}`);
  }

  const valid = validate(content, made.createdAt);
  check(valid.valid, `the book made is not valid against book-model: ${JSON.stringify(valid)}`);
  const status = await w.gen.status(w.jobId);
  check(status?.images.total === m, `status().images.total is ${status?.images.total}, not m = ${m}`);
  return problems.map((p) => `${why}: ${p}`);
}

for (const lang of ['en', 'hi'] as const) {
  test(`09 AC2: m = max(T, R) pictures, the required places first, then the optional ones in book order, each at its layout.imagePlaces size (${lang === 'en' ? 'English' : 'Hindi'}: how-to 5, 30-case book 31, 19-page picture book 20, 7-chapter Course 8)`, async () => {
    const problems: string[] = [];
    for (const row of rows(lang)) {
      try {
        problems.push(...(await problemsOf(row)));
      } catch (e) {
        problems.push(`${row.why}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    assert.deepEqual(problems, [], `m = max(T, R) per type (09 AC2):\n${problems.join('\n')}`);
  });
}
