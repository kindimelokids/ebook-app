import type { Profile } from '../book-model/index.ts';
import { extrasOrdered } from './schemas.ts';

/**
 * How a picture book's outline plans its story, from page-fit's picture-book counts (`prototypes/page-fit/README.md` §AC1, the English
 * 8.5×8.5 in theme; `ac1_extras.csv`), in hundredths of a page so the sums are exact. A story page is a fixed box: one picture and 1 to
 * 3 sentences, whatever its words. "Let's talk and play" opens with its heading (0.10) and its extras flow after it, once for the book:
 * tips 0.38, worksheet 0.41, MCQs 0.94, QnA 0.76, so all four take 2.59, 3 whole pages. The answer key takes 0.41, a whole page. The
 * contents took 1.27 pages for 8 parts and its two extras lines, 0.13 a line. Hindi has no measured picture page; it is planned as English.
 */
const EXTRA_HUNDREDTHS: Record<string, number> = { tips: 38, worksheet: 41, mcqs: 94, qna: 76 };
const OPENER_HUNDREDTHS = 10;
const KEY_HUNDREDTHS = 41;
const CONTENTS_HUNDREDTHS_PER_LINE = 13;
/** Front cover, title page, copyright page and back cover. */
const FIXED_PAGES = 4;
/** Page-fit's parts: round(story pages / 4), as the theme's sample tells its story in parts of four pages. */
const PAGES_PER_PART = 4;

const pagesOf = (hundredths: number): number => Math.ceil(hundredths / 100);

/** `total` pages over `parts`, as even as can be, the first parts taking one more. */
const spread = (total: number, parts: number): number[] =>
  Array.from({ length: parts }, (_, i) => Math.floor(total / parts) + (i < total % parts ? 1 : 0));

/**
 * Each part's page count, so the book comes to N+1 pages: one story page to every page left after the front matter (the disclaimer page
 * when the order was ticked), the contents, "Let's talk and play" and the answer key, in parts of about 4 pages. The chapter cap K does
 * not apply to parts (f05 plan Risk 5): N bounds them. `null` when the pages cannot hold a story page.
 */
export function picturePlan(profile: Profile): number[] | null {
  const ordered = extrasOrdered(profile);
  const extrasPages = ordered.length > 0 ? pagesOf(OPENER_HUNDREDTHS + ordered.reduce((sum, name) => sum + EXTRA_HUNDREDTHS[name], 0)) : 0;
  const hasKey = profile.extrasOrdered.mcqs || profile.extrasOrdered.qna;
  const key = hasKey ? pagesOf(KEY_HUNDREDTHS) : 0;
  const left = profile.pagesOrdered + 1 - FIXED_PAGES - (profile.sensitiveTick ? 1 : 0) - extrasPages - key;
  for (let contents = 1; left - contents >= 1; contents++) {
    const story = left - contents;
    const parts = Math.max(1, Math.round(story / PAGES_PER_PART));
    const lines = parts + (ordered.length > 0 ? 1 : 0) + (hasKey ? 1 : 0);
    if (pagesOf(CONTENTS_HUNDREDTHS_PER_LINE * lines) <= contents) return spread(story, parts);
  }
  return null;
}
