import type { Profile } from '../book-model/index.ts';
import { extrasOrdered } from './schemas.ts';

/**
 * How many cases a case book's outline plans, chapter by chapter, from page-fit's counts (`prototypes/page-fit/README.md` §AC1, §AC3),
 * in hundredths of a page so the sums are exact. A case fills one page. A chapter's extras follow its last, full, case page, so they
 * start a new page and take whole pages: all five 1.49, so 2. The contents take 0.15 a chapter of 4 cases, its line and its 4 cases'
 * lines, so 0.03 a line.
 */
const EXTRA_HUNDREDTHS: Record<string, number> = { tips: 17, worksheet: 46, mcqs: 47, qna: 25, checklist: 14 };
/**
 * The answer key a chapter, by the extras it answers, as the app prints it (each MCQ's letter and its explanation, each QnA's model
 * answer): page-fit `ac1_key_by_kind.csv`, the smallest hundredth at or above the key measured at 6, 25 and 38 chapters. MCQs only 0.20,
 * QnA only 0.13, both 0.27 (page-fit's first 0.14 for both was the design sample's key, which prints no explanation).
 */
const keyHundredthsPerChapter = (mcqs: boolean, qna: boolean): number => (mcqs && qna ? 27 : mcqs ? 20 : qna ? 13 : 0);
const CONTENTS_HUNDREDTHS_PER_LINE = 3;
/** Front cover, title page, copyright page and back cover. */
const FIXED_PAGES = 4;

const pagesOf = (hundredths: number): number => Math.ceil(hundredths / 100);

/** The chapters page-fit laid out, max(3, round(N/8)); the cap K bounds them (f05 plan Risk 5). */
const chaptersFor = (pagesOrdered: number, cap: number): number => Math.min(cap, Math.max(3, Math.round(pagesOrdered / 8)));

/** `total` cases over `chapters`, as even as can be, the first chapters taking one more. */
const spread = (total: number, chapters: number): number[] =>
  Array.from({ length: chapters }, (_, i) => Math.floor(total / chapters) + (i < total % chapters ? 1 : 0));

/**
 * Each chapter's case count, so the book comes to N+1 pages: one case to every page left after the front matter (the disclaimer page
 * when the order was ticked; one the AI judge adds later takes the book to N+2, still within N to N+2), the contents, each chapter's
 * extras and the answer key. K caps the chapters, never the cases. Where the contents would need one more page for the last case, the
 * book is planned a page short, at N, rather than over. `null` when the pages cannot hold a case in each chapter.
 */
export function casePlan(profile: Profile, cap: number): number[] | null {
  const ordered = extrasOrdered(profile);
  const extrasPages = pagesOf(ordered.reduce((sum, name) => sum + EXTRA_HUNDREDTHS[name], 0));
  const { mcqs, qna } = profile.extrasOrdered;
  const hasKey = mcqs || qna;
  const fixed = FIXED_PAGES + (profile.sensitiveTick ? 1 : 0);
  for (let chapters = chaptersFor(profile.pagesOrdered, cap); chapters >= 1; chapters--) {
    const key = pagesOf(keyHundredthsPerChapter(mcqs, qna) * chapters);
    const left = profile.pagesOrdered + 1 - fixed - chapters * extrasPages - key;
    for (let contents = 1; left - contents >= chapters; contents++) {
      const cases = left - contents;
      const lines = chapters + cases + (hasKey ? 1 : 0);
      if (pagesOf(CONTENTS_HUNDREDTHS_PER_LINE * lines) <= contents) return spread(cases, chapters);
    }
  }
  return null;
}
