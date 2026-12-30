// One book: outline, chapters, at most two fit renders, then one render that prints the contents page numbers.
import { readFile } from 'node:fs/promises';
import { checkPages, planAdjustments, planBook } from './budget.js';
import { bookHtml } from './html.js';
import { htmlToPdf, measure, readPdf } from './pdf.js';
import { bodyWords } from './writer.js';

const FIT_RENDERS = 2;
const AT_ONCE = 4;

export const chromeRender = (pdfPath) => async (html, { probes, chapters }) => {
  await htmlToPdf(html, pdfPath);
  const read = readPdf(await readFile(pdfPath));
  return probes ? measure(read, chapters) : { pages: read.pages };
};

// Runs f over the items, AT_ONCE at a time. When one call fails no further call starts, but the calls in flight are
// waited for, so each of them has billed its tokens before the failure is reported.
async function inParallel(items, f) {
  const results = [];
  let next = 0;
  let failure = null;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
    while (next < items.length && !failure) {
      const i = next++;
      try {
        results[i] = await f(items[i], i);
      } catch (error) {
        failure ??= { error };
      }
    }
  }));
  if (failure) throw failure.error;
  return results;
}

export async function makeBook({ topic, pages, writer, render, progress = () => {} }) {
  const plan = planBook(pages);
  progress('Planning the book', 0.03);
  const outline = await writer.outline(topic, plan);
  let done = 0;
  progress(`Writing ${plan.chapters} chapters`, 0.08);
  const chapters = await inParallel(outline.chapters, async (_, i) => {
    const c = await writer.chapter(outline, i, plan.wordsPerChapter);
    progress(`Writing chapters: ${++done} of ${plan.chapters} done`, 0.08 + (0.7 * done) / plan.chapters);
    return c;
  });

  // How far this writer misses its target, from the first draft: ask for less, or more, by as much.
  const written = chapters.reduce((s, c) => s + bodyWords(c), 0) / (plan.chapters * plan.wordsPerChapter);
  const ask = (words) => Math.round(words / Math.min(1.5, Math.max(0.6, written)));

  let layout;
  let fitRenders = 0;
  const counts = [];
  let rewrites = 0;
  for (;;) {
    progress('Laying out the pages', fitRenders ? 0.93 : 0.8);
    layout = await render(bookHtml(outline, chapters, { probes: true }), { probes: true, chapters: chapters.length });
    fitRenders++;
    counts.push(layout.pages);
    const changes = planAdjustments(pages, layout.pages, layout.chapters.map((c, i) => ({ ...c, words: bodyWords(chapters[i]) })));
    if (!changes.length || fitRenders === FIT_RENDERS) break;
    progress(`${layout.pages} pages so far: adjusting ${changes.length} chapters to reach ${pages}`, 0.84);
    rewrites = changes.length;
    await inParallel(changes, async ({ chapter: i, words }) => {
      chapters[i] = words > 0
        ? await writer.grow(outline, i, chapters[i], ask(words))
        : await writer.shorten(outline, i, chapters[i], ask(bodyWords(chapters[i]) + words));
    });
  }
  progress('Printing the contents page numbers', 0.97);
  const final = await render(bookHtml(outline, chapters, { pageOf: layout.pageOf }), { probes: false, chapters: chapters.length });
  if (final.pages !== layout.pages) throw new Error(`The page count moved from ${layout.pages} to ${final.pages} in the last render, so the contents page would be wrong.`);
  return {
    title: outline.title, pages: final.pages, check: checkPages(pages, final.pages), fitRenders, counts, rewrites,
    chapters: chapters.length, words: chapters.reduce((s, c) => s + bodyWords(c), 0), layout: layout.chapters,
  };
}
