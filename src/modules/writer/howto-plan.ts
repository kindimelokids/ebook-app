import type { Profile } from '../book-model/index.ts';
import { extrasOrdered } from './schemas.ts';

/**
 * How a how-to's outline plans its chapters and their words, from page-fit's how-to counts (`prototypes/page-fit/README.md` §AC1, the
 * 6×9 theme), in hundredths of a page so the sums are exact. Steps take 126 words a laid-out page; each chapter also takes 0.41 of a
 * page (its band, what you will achieve, what you need) and 0.40 (common mistakes, how to check it worked), and its extras' pages, which
 * flow after its last step. The answer key takes 0.46 a chapter and the contents 0.06 a line: a line a chapter and one for the key.
 */
const STEP_WORDS_PER_PAGE = 126;
const CHAPTER_HUNDREDTHS = 81;
const EXTRA_HUNDREDTHS: Record<string, number> = { tips: 83, worksheet: 80, mcqs: 95, qna: 60, checklist: 30 };
const KEY_HUNDREDTHS_PER_CHAPTER = 46;
const CONTENTS_HUNDREDTHS_PER_LINE = 6;
/** Front cover, title page, copyright page and back cover. */
const FIXED_PAGES = 4;

/**
 * The words the parts that are not steps hold, as the writer counts them (`countWords`), the mean of the schema sample's three how-to
 * chapters (`book-schema.json` examples[2], the theme's sample): what you will achieve, what you need, common mistakes and how to check
 * it worked together, and each extra. A chapter's target is its steps' words and these.
 */
const FIVE_PARTS_WORDS = 107;
const EXTRA_WORDS: Record<string, number> = { tips: 82, worksheet: 45, mcqs: 179, qna: 90, checklist: 43 };
/** The words of one step as the theme lays it out: a one-line title and 2 or 3 lines of text (style-spec §Fit rules for the generator). */
export const STEP_WORDS = 35;
/**
 * What is left of a chapter's last page, kept as room for its partly filled last page (page-fit's plan, `fit.py` `WordsBook.plan`: the
 * steps' words are the chapter's pages less its other parts and half a page). A chapter starts a page, so a chapter planned to fill its
 * last page to the end takes one page more for its first word over.
 */
const ROOM_HUNDREDTHS = 50;
/** Page-fit's chapters hold at least this many words of steps on average; a book with fewer has fewer chapters (`WordsBook.plan`). */
const FEWEST_STEP_WORDS = 250;
/** The least words one chapter's steps are planned at: two steps. */
const LEAST_STEP_WORDS = 2 * STEP_WORDS;

const pagesOf = (hundredths: number): number => Math.ceil(hundredths / 100);

/** The chapters page-fit laid out, max(3, round(N/8)); the cap K bounds them (f05 plan Risk 5). */
const chaptersFor = (pagesOrdered: number, cap: number): number => Math.min(cap, Math.max(3, Math.round(pagesOrdered / 8)));

/** `total` pages over `chapters`, as even as can be, the first chapters taking one more. */
const spread = (total: number, chapters: number): number[] =>
  Array.from({ length: chapters }, (_, i) => Math.floor(total / chapters) + (i < total % chapters ? 1 : 0));

/** The words a chapter of a book holds besides its steps: its four other parts and the extras ordered. */
const otherWords = (profile: Profile): number => FIVE_PARTS_WORDS + extrasOrdered(profile).reduce((sum, name) => sum + EXTRA_WORDS[name], 0);

/**
 * Each chapter's word target, so the book comes to N+1 pages: the pages left after the front matter (the disclaimer page when the order
 * was ticked), the contents and the answer key go to the chapters in whole pages, and each chapter fills its pages to half a page short
 * of its end (`ROOM_HUNDREDTHS`). K caps the chapters; page-fit's rule then takes chapters away while they would average fewer than 250
 * words of steps, down to one chapter of two steps or more. `null` when the pages cannot hold that.
 */
export function howToPlan(profile: Profile, cap: number): number[] | null {
  const extras = extrasOrdered(profile).reduce((sum, name) => sum + EXTRA_HUNDREDTHS[name], 0);
  const hasKey = profile.extrasOrdered.mcqs || profile.extrasOrdered.qna;
  const fixed = FIXED_PAGES + (profile.sensitiveTick ? 1 : 0);
  for (let chapters = chaptersFor(profile.pagesOrdered, cap); chapters >= 1; chapters--) {
    const key = hasKey ? pagesOf(KEY_HUNDREDTHS_PER_CHAPTER * chapters) : 0;
    const contents = Math.max(1, pagesOf(CONTENTS_HUNDREDTHS_PER_LINE * (chapters + (hasKey ? 1 : 0))));
    const body = profile.pagesOrdered + 1 - fixed - contents - key;
    if (body < chapters) continue;
    const steps = spread(body, chapters).map((pages) => Math.round(((pages * 100 - CHAPTER_HUNDREDTHS - extras - ROOM_HUNDREDTHS) * STEP_WORDS_PER_PAGE) / 100));
    const enough = chapters === 1 || steps.reduce((sum, words) => sum + words, 0) >= FEWEST_STEP_WORDS * chapters;
    if (enough && Math.min(...steps) >= LEAST_STEP_WORDS) return steps.map((words) => words + otherWords(profile));
  }
  return null;
}

/** The steps a chapter of `targetWords` is asked for: its words less its other parts', a step's words each; at least one. */
export const stepsFor = (profile: Profile, targetWords: number): number => Math.max(1, Math.round((targetWords - otherWords(profile)) / STEP_WORDS));
