// Word budget and page-fit arithmetic. The constants describe this demo's own layout (no images);
// `npm run calibrate` measures them again.
export const SIZES = [24, 60, 120];
export const WORDS_PER_PAGE = 400;
const FRONT_AND_BACK = 4; // cover, title, copyright, back cover
const OPENER = 1;
const EXTRAS = 2.5; // summary, tips, worksheet, quiz, questions, self check
const KEY_CHAPTERS_PER_PAGE = 5;
const TOC_ROWS_PER_PAGE = 30;
const MIN_CHAPTER_WORDS = 150;
const LANDING = 0.55; // aim the end of a changed chapter near the middle of its last page

export function planBook(pages) {
  if (!SIZES.includes(pages)) throw new Error('Choose 24, 60 or 120 pages.');
  const chapters = Math.max(3, Math.round(pages / 7.5));
  let wordsPerChapter = 600;
  let sectionsPerChapter = 3;
  for (let i = 0; i < 3; i++) {
    const toc = Math.ceil((chapters * (sectionsPerChapter + 2.5)) / TOC_ROWS_PER_PAGE);
    const key = Math.ceil(chapters / KEY_CHAPTERS_PER_PAGE);
    const perChapter = (pages + 1 - FRONT_AND_BACK - toc - key) / chapters;
    // Half a page is lost, on average, where a chapter ends.
    wordsPerChapter = Math.max(300, Math.round((perChapter - OPENER - EXTRAS - 0.5) * WORDS_PER_PAGE));
    sectionsPerChapter = Math.max(2, Math.round(wordsPerChapter / 200));
  }
  return { chapters, sectionsPerChapter, wordsPerChapter };
}

export function checkPages(ordered, pages) {
  const ok = pages >= ordered && pages <= ordered + 2;
  return { ok, message: `${pages} pages; ordered ${ordered}, so ${ordered} to ${ordered + 2} is ${ok ? 'met' : 'missed'}.` };
}

// chapters: [{ fill: share of the chapter's last page in use, words }].
// Returns the chapters to change, cheapest first: { chapter, pages: +n or -n, words: +n or -n }.
export function planAdjustments(ordered, pages, chapters) {
  if (checkPages(ordered, pages).ok) return [];
  const gap = ordered + 1 - pages;
  const sign = Math.sign(gap);
  const order = chapters.map((c, i) => i).sort((a, b) => sign * (chapters[b].fill - chapters[a].fill) || a - b);
  const share = new Map();
  for (let k = 0; k < Math.abs(gap); k++) {
    const i = order[k % order.length];
    share.set(i, (share.get(i) ?? 0) + sign);
  }
  return [...share].map(([chapter, n]) => {
    const { fill, words } = chapters[chapter];
    const change = Math.round((n + LANDING - fill) * WORDS_PER_PAGE);
    const least = sign > 0 ? Math.max(60, change) : Math.min(-60, change);
    return { chapter, pages: n, words: Math.max(least, MIN_CHAPTER_WORDS - words) };
  });
}
