/** At most this many renders fit a book to N to N+2 pages (page-fit prototype §AC2: the stop rule). */
export const MAX_RENDERS = 6;
/** Each part may be regenerated this many times within an attempt; a fit change is one of them (feature-04 AC18, AC19). */
export const REGENERATIONS = 2;
/** One change makes a chapter at most twice as long, or half as long. */
const MAX_GROWTH = 2;

/** A render of the book: the chapters' words in it and its pages. */
export type Measure = { words: number; pages: number };

/**
 * How many more words make one more page, learnt from the renders themselves, so no theme's figure is assumed. At the first render,
 * the book's words a page: a low guess, as the contents, openers and pictures take pages of their own. Then the words a page
 * between the last two renders, once the pages moved.
 */
export function wordsPerPage(guess: number | null, last: Measure | null, now: Measure): number {
  if (guess === null || last === null) return now.words / now.pages;
  const words = Math.abs(now.words - last.words);
  return now.pages !== last.pages && words > 0 ? words / Math.abs(now.pages - last.pages) : guess;
}

/**
 * The word targets of one fit change (page-fit prototype §AC2): it aims at N+1 pages. The words missing or extra go to the chapters
 * from the last, each with a regeneration left, each changed within half to twice its length; what one chapter cannot take carries
 * over to the one before it. Empty: no chapter can change.
 */
export function wordTargets(pages: number, [lowest]: readonly [number, number], perPage: number, words: readonly number[], left: readonly number[]): { chapter: number; targetWords: number }[] {
  let missing = Math.round((lowest + 1 - pages) * perPage);
  const targets: { chapter: number; targetWords: number }[] = [];
  for (let chapter = words.length - 1; chapter >= 0 && missing !== 0; chapter--) {
    if (left[chapter] <= 0) continue;
    const change = Math.max(Math.min(missing, words[chapter] * (MAX_GROWTH - 1)), -Math.floor(words[chapter] - words[chapter] / MAX_GROWTH));
    if (change === 0) continue;
    targets.push({ chapter, targetWords: words[chapter] + change });
    missing -= change;
  }
  return targets;
}

/** A word target the writer was given, and the words it wrote. */
export type Asked = { words: number; got: number };

/**
 * The target to give the writer for `words`: corrected by how far its answers in this attempt were from what it was asked, so a
 * writer that writes long or short every time is asked for less or more.
 */
export function askFor(words: number, asked: readonly Asked[]): number {
  const wanted = asked.reduce((n, a) => n + a.words, 0);
  const got = asked.reduce((n, a) => n + a.got, 0);
  return Math.max(1, Math.round(wanted > 0 && got > 0 ? (words * wanted) / got : words));
}
