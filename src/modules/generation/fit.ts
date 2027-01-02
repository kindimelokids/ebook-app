/** At most this many renders fit a book to N to N+2 pages (page-fit prototype §AC2: the stop rule). */
export const MAX_RENDERS = 6;
/** Each part may be regenerated this many times within an attempt; a fit change is one of them (feature-04 AC18, AC19). */
export const REGENERATIONS = 2;
/**
 * The least words a chapter is asked for, counted as the writer counts them (`countWords`: its intro, sections, summary and extras): a
 * chapter of one short section. The schema's sample chapter has 568 words, of which 296 are its extras and about 45 its intro and summary;
 * with one section of 150 words, 490.
 */
export const LEAST_CHAPTER_WORDS = 490;
/**
 * How far a chapter's words may be from its target and still count as the target met: the writer's tolerance, `LENGTH_TOLERANCE` in
 * `writer/checks.ts` (0.2), which `writer` does not export, so this copy is recorded in the module map's row `generation`: change both.
 */
const TOLERANCE = 0.2;
/**
 * Where the fit's words a page start, before the book's own renders say more: the approved course theme (p6-f03-05b), measured on its
 * renders on 2026-12-30. A chapter's words a page, in the writer's count; they weigh as one render among the book's own.
 */
const START = { wordsPerPage: 580 };
/** The start's words a page count as a render that moved the book this many pages. */
const START_WEIGHT_PAGES = 1;
/** A fit change moves one chapter by at most this many pages, unless the pages missing need more of every chapter. */
const MOST_PAGES = 3;

/**
 * The course theme's front and back matter in a book of `chapters` chapters that take `chapterPages` pages in all: the cover, title,
 * copyright and contents pages and the answer key, which grow with the chapters and their sections, and the page the pictures past one a
 * chapter add to a book of few chapters. 4.6 pages and a page more for every 23 of 3 a chapter and 1 a chapter page, 7 at the least:
 * measured on its renders (m8.m1, 2027-01-01) in books of 1 to 45 chapters of 4 to 6 pages and 1 to 13 of 7 to 10, all of the same
 * length, it is within a page of each, as often over as under (the pages a chapter adds grow with its length: 45 chapters of 4 pages
 * have 18, of 6 pages 23).
 */
export const fixedPages = (chapters: number, chapterPages: number): number => Math.max(7, Math.ceil(4.6 + (3 * chapters + chapterPages) / 23));

/**
 * The words the course theme sets on a chapter of 5 to 10 pages, the middle of each page count's words: for 5 and 6 pages, `CHAPTER`'s
 * (640 to 1,150 words, 1,150 to 1,520); for 7 to 10, measured on the theme's renders in books of 4, 6, 7 and 13 chapters all of the
 * same length (m8.m1, 2027-01-01): 7 pages from 1,700 to 2,150 words, 8 from 2,200 to 2,650, 9 from 2,700 to 3,150 and 10 from 3,200
 * to 3,750. m2's 7 pages at 1,600 and 8 from 1,700 were a page over: its one long chapter among short ones was credited with the page
 * its headings added to the contents.
 */
const MIDDLE_WORDS = [895, 1335, 1925, 2425, 2925, 3475];
/** Past 10 pages, a page more for each of these words, as from 7 to 10 (11 pages from 3,800, m8.m1). */
const LONG_WORDS_PER_PAGE = 500;

/**
 * The words that set a chapter on `pages` pages of the course theme: for 4 pages the least words, so a writer 30% over stays on 4
 * (637 of 640); for more, the middle of the words the theme sets on that many pages.
 */
const wordsOn = (pages: number): number =>
  pages <= 4 ? LEAST_CHAPTER_WORDS
    : pages <= 4 + MIDDLE_WORDS.length ? MIDDLE_WORDS[pages - 5]
    : MIDDLE_WORDS[MIDDLE_WORDS.length - 1] + (pages - 4 - MIDDLE_WORDS.length) * LONG_WORDS_PER_PAGE;

/**
 * Each chapter's words at its first write, so the first render lands at N+1 pages: the most chapter pages that N+1 holds with the front
 * and back matter they make (N where one page more would make that matter a page longer) go to the chapters as whole pages of the
 * course theme, as evenly as they divide, the pages over to the last chapters. A book its chapters cannot hold at 4 pages each asks
 * every chapter for the least words.
 */
export function firstPlan(pagesOrdered: number, chapters: number): number[] {
  let body = pagesOrdered + 1 - fixedPages(chapters, 0);
  while (body + fixedPages(chapters, body) > pagesOrdered + 1) body--;
  const each = Math.floor(body / chapters);
  const over = body - each * chapters;
  return Array.from({ length: chapters }, (_, chapter) => wordsOn(each + (chapter >= chapters - over ? 1 : 0)));
}

/** A render of the book: the chapters' words in it, and its pages. */
export type Measure = { words: number; pages: number };

/** One render moves the words a page at most this many times up or down. */
const MOST_CHANGE = 3;

/**
 * A chapter's words a page, from the book's renders: the page changes against the word changes between one render and the next, by least
 * squares, with the start figure as one more change of `START_WEIGHT_PAGES` pages. Each chapter starts a page, so a change of few words
 * can move a page or none; the changes together, not the last one alone, say how many words make a page. One render that moved no page,
 * or moved the wrong way, moves the figure at most `MOST_CHANGE` times.
 */
export function wordsPerPage(renders: readonly Measure[], from: number = START.wordsPerPage): number {
  const start = START_WEIGHT_PAGES * from;
  let words2 = start * start;
  let wordsPages = start * START_WEIGHT_PAGES;
  let perPage = from;
  for (let i = 1; i < renders.length; i++) {
    const words = renders[i].words - renders[i - 1].words;
    words2 += words * words;
    wordsPages += words * (renders[i].pages - renders[i - 1].pages);
    if (wordsPages > 0) perPage = Math.min(Math.max(words2 / wordsPages, perPage / MOST_CHANGE), perPage * MOST_CHANGE);
  }
  return perPage;
}

/**
 * A chapter's pages as a cut sees them on the approved course theme: 4 up to `fourPages` words, 5 up to `fivePages`, then a page more for
 * every `wordsPerPage`. The theme's renders since p6-f03-05b.m1, measured on 2026-12-31 (m2) in a book of 490-word chapters and one
 * long one, whose contents page moved with the long chapter's sections and was counted as its page: 4 up to 640 words, 5 from 650 to
 * 1,150, 6 to 1,550, 7 at 1,600, 8 from 1,700 to 2,100, 9 to 2,600 and 10 to 3,100. In books of chapters all of the same length each
 * is a page fewer from 1,600 words (m8.m1: 7 from 1,700, `MIDDLE_WORDS`). A cut is of one chapter in a mixed book, so its contents page
 * may move too: of 24 chapters of 900 to 3,200 words, each cut to half its words, m2's figures count the pages 21 lose and one fewer for
 * 3 (m2 AC1). The book's words a page, from its renders, count instead when they are fewer: the start's 580 counted a long chapter's
 * cut short (m1 round 1, finding 1), and a book that shows fewer words a page loses more pages a cut.
 */
const CHAPTER = { fourPages: 640, fivePages: 1150, wordsPerPage: 370 };
/** A chapter of this many words or fewer is cut for pages only when the longer chapters cannot lose them (m1 AC6, m2 AC1). */
const SHORT_CHAPTER_WORDS = 800;

/** The pages a chapter of `words` takes beyond its first four, at `perPage` words a page past its fifth. */
const pagesOver = (words: number, perPage: number): number =>
  words <= CHAPTER.fourPages ? 0 : 1 + Math.max(0, Math.ceil((words - CHAPTER.fivePages) / perPage));

/**
 * The pages a chapter of `words` can lose in one change, at the fewer of `bookPerPage` and the theme's words a page: down to the least
 * words, and never below half of it, and only the pages that cut moves. A chapter of `CHAPTER.fourPages` words or fewer is 4 pages
 * whatever its words, so its cut loses none.
 */
export function canLose(words: number, bookPerPage: number = CHAPTER.wordsPerPage): number {
  const perPage = Math.min(bookPerPage, CHAPTER.wordsPerPage);
  return pagesOver(words, perPage) - pagesOver(Math.max(LEAST_CHAPTER_WORDS, words / 2), perPage);
}

/**
 * What a fit by words knows of a theme: where its words a page start, the least words a chapter is asked for, the pages a chapter of
 * `words` can lose in one change at `perPage` words a page, and the words at or under which a chapter is cut only when the longer ones
 * cannot lose the pages. The course theme's is `COURSE_FIT`; a how-to's is `howToFit`'s.
 */
export type FitTheme = { startWordsPerPage: number; leastWords: number; canLose: (words: number, perPage: number) => number; shortWords: number };

export const COURSE_FIT: FitTheme = { startWordsPerPage: START.wordsPerPage, leastWords: LEAST_CHAPTER_WORDS, canLose, shortWords: SHORT_CHAPTER_WORDS };

/**
 * The how-to theme's words a page of steps, page-fit's how-to count (`prototypes/page-fit/README.md` §AC1, the 6×9 theme; the writer's
 * `howToPlan` plans by the same figure): a fit change moves only a chapter's steps, so a page more or less is this many words of them.
 */
const HOWTO_STEP_WORDS_PER_PAGE = 126;
/** The words of one how-to step as the theme lays it out (the writer's `STEP_WORDS`): a chapter is asked for one step at the least. */
const HOWTO_STEP_WORDS = 35;

/**
 * A how-to's fit theme, from its chapters as written: `otherWords` is the most words any chapter holds besides its steps (its four other
 * parts and its extras, which a change of words does not move), so the least a chapter is asked for is those and one step. A chapter
 * loses a page for each `perPage` words cut, down to the least words and never below half of its own.
 */
export function howToFit(otherWords: number): FitTheme {
  const leastWords = otherWords + HOWTO_STEP_WORDS;
  const lose = (words: number, perPage: number): number => Math.max(0, Math.floor((words - Math.max(leastWords, words / 2)) / perPage));
  return { startWordsPerPage: HOWTO_STEP_WORDS_PER_PAGE, leastWords, canLose: lose, shortWords: leastWords };
}

/**
 * The word targets of one fit change, aimed at N+1 pages. Each chapter starts a page, so a chapter moved by whole pages of words moves
 * by those pages, wherever its last page ends. The pages missing or extra go to as few chapters as can take them, at most `MOST_PAGES`
 * each: the chapters with the most regenerations left first, then the shortest (or, to lose pages, the longest), then the last. To lose
 * pages, the chapters over `SHORT_CHAPTER_WORDS` come before all the others. A writer that writes long or short is then known from few
 * chapters, before most of their regenerations are spent. Empty: no chapter can change.
 */
export function wordTargets(
  pages: number,
  [lowest]: readonly [number, number],
  perPage: number,
  words: readonly number[],
  left: readonly number[],
  theme: FitTheme = COURSE_FIT,
): { chapter: number; targetWords: number }[] {
  const missing = lowest + 1 - pages;
  const grow = missing > 0;
  const most = (chapter: number) => (grow ? Infinity : theme.canLose(words[chapter], perPage));
  const short = (chapter: number) => (!grow && words[chapter] <= theme.shortWords ? 1 : 0);
  const order = words
    .map((_, chapter) => chapter)
    .filter((chapter) => left[chapter] > 0 && most(chapter) > 0)
    .sort((a, b) => short(a) - short(b) || left[b] - left[a] || (grow ? words[a] - words[b] : words[b] - words[a]) || b - a);
  const cap = Math.max(MOST_PAGES, Math.ceil(Math.abs(missing) / Math.max(1, order.length)));
  const room = (chapter: number) => Math.min(cap, most(chapter));
  const chosen: number[] = [];
  for (let taken = 0, i = 0; i < order.length && taken < Math.abs(missing); i++) {
    chosen.push(order[i]);
    taken += room(order[i]);
  }
  // The pages are spread over the chosen chapters one at a time, as evenly as each one's room allows
  const moved = chosen.map(() => 0);
  for (let toGo = Math.abs(missing), any = true; toGo > 0 && any; ) {
    any = false;
    chosen.forEach((chapter, i) => {
      if (toGo > 0 && moved[i] < room(chapter)) {
        moved[i]++;
        toGo--;
        any = true;
      }
    });
  }
  return chosen.map((chapter, i) => {
    const target = words[chapter] + Math.sign(missing) * moved[i] * perPage;
    return { chapter, targetWords: Math.round(Math.max(theme.leastWords, words[chapter] / 2, target)) };
  });
}

/**
 * Whether a chapter is as short as the fit can make it: it was last asked for the least words, and wrote about them or was asked for them
 * again already.
 */
export const shortest = (target: number, words: number, rewritten: boolean, least: number = LEAST_CHAPTER_WORDS): boolean =>
  target <= least && (rewritten || words <= least * (1 + TOLERANCE));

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
