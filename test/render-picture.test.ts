// p6-f05-07-lay-out-picture-book, written first. `render` draws a children's picture book's screen PDF in the picture-book theme on
// 8.5 x 8.5 in, in the arrangement of the approved sample (design/book-themes/picture-book/sample-screen.pdf and its STYLE.md): the
// shared front pages, each part from a new page with its title on a tab over its first picture, a page a picture and its sentences in a
// fixed text box, "Let's talk and play" once after the last part, the answer key, the back cover.
// The first tests run a stand-in engine, so they run everywhere. The real-engine tests need Typst 0.15.1 and the picture theme's font files (Arial Rounded Bold, Chalkboard SE, Avenir Next; Kohinoor Devanagari
// and Devanagari Sangam MN for Hindi) in RENDER_FONT_DIR, and say why they skip.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose } from '../src/modules/layout/index.ts';
import { makePdf } from '../src/modules/render/adapters/typst/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t } from '../src/modules/languages/index.ts';
import type { CostRef } from '../src/modules/metering/index.ts';
import { PICTURE_CREATED_AT, pictureAssets, pictureGenerated, pictureSample, withDisclaimer, withExtras, withPageText } from './helpers/picture-book.ts';
import { find, latin1, objectText, pageCount, pageObjects, PT, textRuns, type TextRun } from './helpers/pdf-runs.ts';

type Json = Record<string, any>;

const costRef: CostRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };
const book = (content: Json) => content as BookContent;
const inch = (n: number) => n * 25.4;
const pt = (n: number) => n / PT;
const PAGE = inch(8.5);

// ---- A stand-in engine: it writes a plain PDF and prints the overflow marks it is given (no wall time, no Typst) ----

const made: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const plainPdf = (pages: number) => {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = [`<</Type/Catalog/Pages 2 0 R>>`, `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`];
  for (let i = 0; i < pages; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 612]>>');
  return `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<</Root 1 0 R>>\n%%EOF\n`;
};

async function standInRender(marks: unknown[]) {
  const dir = tempDir('render-picture-standin-');
  const path = join(dir, 'engine');
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('fs'), p = require('path');
const args = process.argv.slice(2);
if (args[0] === 'compile') fs.writeFileSync(p.resolve(args[args.length - 1]), ${JSON.stringify(plainPdf(25))});
else process.stdout.write(${JSON.stringify(JSON.stringify(marks))});
`,
  );
  chmodSync(path, 0o755);
  const fontDir = tempDir('render-picture-fonts-');
  // The picture theme's files and the course theme's, empty: the stand-in reads none, `render` only checks that they are there.
  const names = [...compose(book(pictureSample('en')), 'screen').fonts, ...compose(book(pictureSample('hi')), 'screen').fonts].map((f) => basename(f.path));
  for (const name of new Set([...names, 'Charter.ttc', 'Avenir Next.ttc'])) writeFileSync(join(fontDir, name), '');
  const engine = await checkEngine({ binaryPath: path, fontDir }, createHash('sha256').update(readFileSync(path)).digest('hex'));
  return createRender({ engine, inTx: () => false, record: async () => {} });
}

test('AC2: a story page\'s and a part title\'s overflow marks come back as {partRef, neededPt, boxPt}, each place as the content names it', async () => {
  const marks = [
    { partRef: 'body.parts[1].pages[2]', neededPt: 140.5, boxPt: 136.8 },
    { partRef: 'body.parts[0].title', neededPt: 60.48, boxPt: 40.32 },
    { partRef: 'body.parts[12].pages[0]', neededPt: 150, boxPt: 136.8 },
    { partRef: { kind: 'back-cover' }, neededPt: 500, boxPt: 400 },
  ];
  const result = await (await standInRender(marks))(book(pictureSample('en')), 'screen', { costRef });
  assert.deepEqual(result.overflows, marks);
  assert.equal(result.pages, 25);
});

test('AC2: a malformed story place fails the render, saying so', async () => {
  for (const partRef of ['body.parts[1].pages[2] ', 'content.body.parts[0].title', 'body.parts[-1].pages[0]', 'body.parts[01].title', 'body.parts[0].pages[1.5]', 'body.parts[0]', 'body.parts[0].caption', 'parts[0].title', '']) {
    const render = await standInRender([{ partRef, neededPt: 10, boxPt: 5 }]);
    await assert.rejects(render(book(pictureSample('en')), 'screen', { costRef }), /malformed overflow mark/, JSON.stringify(partRef));
  }
});

// ---- The real engine ----

const settings = settingsFromEnv(process.env);
const absent = settings.binaryPath && settings.fontDir && existsSync(settings.binaryPath) ? false : 'needs the real Typst 0.15.1 and the theme fonts: set RENDER_TYPST_PATH and RENDER_FONT_DIR';
const lacking = (lang: 'en' | 'hi') => (absent ? [] : compose(book(pictureSample(lang)), 'screen').fonts.filter((f) => !existsSync(join(settings.fontDir!, basename(f.path)))).map((f) => basename(f.path)));
const skipFor = (lang: 'en' | 'hi') => absent || (lacking(lang).length > 0 && `needs the picture theme's ${lang} font files in RENDER_FONT_DIR: ${lacking(lang).join(', ')}`);
const BOUND = 180_000;
const onEnglish = { skip: skipFor('en'), timeout: BOUND };
const onHindi = { skip: skipFor('en') || skipFor('hi'), timeout: BOUND };

let engine: Promise<Engine> | null = null;
const realRender = async () => createRender({ engine: await (engine ??= checkEngine(settings)), inTx: () => false, record: async () => {} });

/** A run's place in reading order: its page, then from the top down. */
const order = (r: TextRun) => r.page * 1000 - r.y;
/** A run's distance from the top of its page, in millimetres. */
const fromTop = (r: TextRun) => PAGE - r.y;

/** The page number a contents row shows for an entry: the number at the right of the row whose text is `text`. */
function contentsPage(runs: TextRun[], page: number, text: string): number {
  const row = runs.find((r) => r.page === page && r.text === text);
  assert.ok(row, `the contents list "${text}"`);
  const number = runs.filter((r) => r.page === page && Math.abs(r.y - row.y) < 1 && /^\d+$/.test(r.text)).sort((a, b) => b.x - a.x)[0];
  assert.ok(number, `"${text}" has a page number`);
  return Number(number.text);
}

const pictures = async (content: Json) => {
  const jpeg = new Uint8Array(await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 120, b: 160 } } }).jpeg().toBuffer());
  return new Map(pictureAssets(content).map((a) => [a, jpeg]));
};

/**
 * The box each picture is drawn in on page `n` (from 1), in mm from the page's lower left: the image's unit square through the
 * transforms in force at its `Do` (PDF 1.7 §8.3.4, §8.8). Text objects are set aside first: no `q`, `Q` or `cm` is inside one.
 */
function imageBoxes(bytes: Uint8Array, n: number): { left: number; bottom: number; right: number; top: number }[] {
  const pdf = latin1(bytes);
  const page = objectText(pdf, pageObjects(pdf)[n - 1]);
  const stream = /\/Contents\s+(\d+)\s+0\s+R/.exec(page)![1];
  const start = pdf.indexOf('stream', pdf.indexOf(`\n${stream} 0 obj`)) + 'stream\n'.length;
  const raw = Buffer.from(bytes).subarray(start, pdf.indexOf('endstream', start));
  const content = inflateSync(raw).toString('latin1').replace(/\bBT\b[\s\S]*?\bET\b/g, ' ');
  type M = number[];
  const times = (m: M, k: M): M => [m[0] * k[0] + m[1] * k[2], m[0] * k[1] + m[1] * k[3], m[2] * k[0] + m[3] * k[2], m[2] * k[1] + m[3] * k[3], m[4] * k[0] + m[5] * k[2] + k[4], m[4] * k[1] + m[5] * k[3] + k[5]];
  let ctm: M = [1, 0, 0, 1, 0, 0];
  const saved: M[] = [];
  const boxes: { left: number; bottom: number; right: number; top: number }[] = [];
  for (const m of content.matchAll(/((?:[-+]?[\d.]+\s+){6})cm|(?<![\w/])q(?!\w)|(?<![\w/])Q(?!\w)|\/[\w.]+\s+Do/g)) {
    if (m[1]) ctm = times(m[1].trim().split(/\s+/).map(Number), ctm);
    else if (m[0] === 'q') saved.push(ctm);
    else if (m[0] === 'Q') ctm = saved.pop()!;
    else {
      const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]].map((v) => v / PT);
      const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]].map((v) => v / PT);
      boxes.push({ left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) });
    }
  }
  return boxes;
}

/**
 * The painted shapes on page `n` (from 1): each path's box in mm from the page's lower left, whether it is filled, stroked or both, and
 * its fill colour as `r g b` (0-1) when it is filled (PDF 1.7 §8.5). Clipping paths (`W n`) are not painted and are left out.
 */
type Shape = { left: number; bottom: number; right: number; top: number; filled: boolean; stroked: boolean; fill: string | null };
function shapes(bytes: Uint8Array, n: number): Shape[] {
  const pdf = latin1(bytes);
  const page = objectText(pdf, pageObjects(pdf)[n - 1]);
  const stream = /\/Contents\s+(\d+)\s+0\s+R/.exec(page)![1];
  const start = pdf.indexOf('stream', pdf.indexOf(`\n${stream} 0 obj`)) + 'stream\n'.length;
  const raw = Buffer.from(bytes).subarray(start, pdf.indexOf('endstream', start));
  const content = inflateSync(raw).toString('latin1').replace(/\bBT\b[\s\S]*?\bET\b/g, ' ').replace(/<<[^>]*>>/g, ' ');
  type M = number[];
  const times = (m: M, k: M): M => [m[0] * k[0] + m[1] * k[2], m[0] * k[1] + m[1] * k[3], m[2] * k[0] + m[3] * k[2], m[2] * k[1] + m[3] * k[3], m[4] * k[0] + m[5] * k[2] + k[4], m[4] * k[1] + m[5] * k[3] + k[5]];
  const at = (m: M, x: number, y: number) => [(m[0] * x + m[2] * y + m[4]) / PT, (m[1] * x + m[3] * y + m[5]) / PT];
  let state = { ctm: [1, 0, 0, 1, 0, 0] as M, fill: '0 0 0' };
  const saved: (typeof state)[] = [];
  let points: number[][] = [];
  let args: number[] = [];
  const out: Shape[] = [];
  const paint = (filled: boolean, stroked: boolean) => {
    if (points.length) {
      const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
      out.push({ left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys), filled, stroked, fill: filled ? state.fill : null });
    }
    points = [];
  };
  for (const [t] of content.matchAll(/\/[^\s/<>[\]()]+|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z*']+/g)) {
    if (/^[-+.\d]/.test(t)) { args.push(Number(t)); continue; }
    if (t.startsWith('/')) continue;
    if (t === 'q') saved.push({ ...state });
    else if (t === 'Q') state = saved.pop()!;
    else if (t === 'cm') state.ctm = times(args.slice(-6), state.ctm);
    else if (t === 'sc' || t === 'scn' || t === 'rg') state.fill = args.slice(-3).map((v) => +v.toFixed(3)).join(' ');
    else if (t === 'm' || t === 'l') points.push(at(state.ctm, args[args.length - 2], args[args.length - 1]));
    else if (t === 'c') for (const i of [6, 4, 2]) points.push(at(state.ctm, args[args.length - i], args[args.length - i + 1]));
    else if (t === 're') { const [x, y, w, h] = args.slice(-4); points.push(at(state.ctm, x, y), at(state.ctm, x + w, y + h)); }
    else if (t === 'f' || t === 'F' || t === 'f*') paint(true, false);
    else if (t === 'S' || t === 's') paint(false, true);
    else if (t === 'B' || t === 'B*' || t === 'b' || t === 'b*') paint(true, true);
    else if (t === 'n') points = [];
    args = [];
  }
  return out;
}

/** A ring (`ring` in `book.typ`): a stroked circle `--sp-4` (0.4 in) round. */
const rings = (all: Shape[]) => all.filter((r) => r.stroked && Math.abs(r.right - r.left - inch(0.4)) < 1.5 && Math.abs(r.top - r.bottom - inch(0.4)) < 1.5);

/** A worksheet table's row rules: stroked lines across the table (wider than 3 in), no height. */
const rowRules = (all: Shape[]) => all.filter((r) => r.stroked && r.top - r.bottom < 0.3 && r.right - r.left > inch(3));

/** Each blank row's height in mm, top to bottom: the gap between one row rule and the next, under the prefilled row's closing rule. */
function blankHeights(closing: Shape[]): number[] {
  const tops = closing.map((r) => r.top).sort((a, b) => b - a);
  return tops.slice(1).map((top, k) => tops[k] - top);
}

/**
 * The first run on `page` (at `size` when given) where `text` starts, after checking the whole text is drawn from it in reading order,
 * over as many lines as it wraps to: each next run carries the text's next words.
 */
function whole(runs: TextRun[], text: string, page: number, size?: number): TextRun {
  const list = runs.filter((r) => r.page === page && r.text !== '' && (size === undefined || r.size === size));
  for (let i = 0; i < list.length; i++) {
    if (!text.startsWith(list[i].text)) continue;
    let [drawn, j] = [list[i].text, i];
    while (drawn.length < text.length && j + 1 < list.length && text.startsWith(`${drawn} ${list[j + 1].text}`)) drawn = `${drawn} ${list[++j].text}`;
    if (drawn === text) return list[i];
  }
  assert.fail(`"${text}" is drawn whole on page ${page}${size === undefined ? '' : ` at ${size} pt`}`);
}

/** Each page is 8.5 x 8.5 in (feature-05 AC24), and draws text: no page is blank (AC2). */
function square(bytes: Uint8Array, runs: TextRun[]) {
  const pdf = latin1(bytes);
  pageObjects(pdf).forEach((kid, k) => {
    const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(objectText(pdf, kid))!.slice(1).map(Number);
    assert.ok(Math.abs(box[2] / PT - PAGE) < 0.1 && Math.abs(box[3] / PT - PAGE) < 0.1, `page ${k + 1} is 8.5 x 8.5 in: ${box}`);
    assert.ok(runs.some((r) => r.page === k + 1 && r.text !== ''), `page ${k + 1} draws something`);
  });
}

/** Whether the PDF has a bookmark titled `title`: a plain string when it is ASCII, else UTF-16 with its byte order mark. */
function bookmarked(bytes: Uint8Array, title: string): boolean {
  const pdf = latin1(bytes);
  if (/^[\x20-\x7e]*$/.test(title)) return pdf.includes(`/Title(${title})`);
  const hex = Buffer.from(title, 'utf16le').swap16().toString('hex');
  return new RegExp(`/Title\\s*<FEFF${hex}>`, 'i').test(pdf);
}

/**
 * The story face: Chalkboard SE. Typst 0.15.1 reads its Light and Regular faces both as weight 400 and takes Light, the collection's
 * first; the sample's Chrome took Regular (a deviation recorded on the card).
 */
const CHALKBOARD = /^ChalkboardSE-(Regular|Light)$/;

/** The story's text runs: 24 pt, the story size. */
const storyRuns = (runs: TextRun[]) => runs.filter((r) => r.size === 24 && r.text !== '');

test('real engine, AC1, AC2: the English picture book is the approved sample\'s 25 pages: front pages, four parts of four pages from 5, 9, 13, 17, Let\'s talk and play, the key, the back cover', onEnglish, async () => {
  const content = pictureSample('en');
  assert.deepEqual(validate(content, PICTURE_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef, pictures: await pictures(content) });
  const { runs, images } = textRuns(result.bytes);
  assert.equal(result.pages, pageCount(result.bytes));
  assert.deepEqual(result.overflows, []);
  assert.equal(result.pages, 25, 'the approved sample\'s 25 pages (STYLE.md §Page order of the sample)');
  square(result.bytes, runs);

  // The front pages: cover 1 (title 54 pt), title page 2 (42 pt), copyright 3, contents 4.
  const coverTitle = find(runs, content.cover.title);
  assert.deepEqual([coverTitle.page, coverTitle.size], [1, 54]);
  assert.ok(runs.some((r) => r.page === 2 && r.size === 42 && content.cover.title.startsWith(r.text)), 'the title page');
  assert.equal(find(runs, t('book.copyright', 'en', { year: 2026, author: content.cover.author })).page, 3);
  assert.equal(find(runs, t('book.contents', 'en')).page, 4);

  // Each part from the page the sample starts it on, its title on the tab of its first page; each of its pages one picture and its
  // sentences under it, in the story face at 24 pt; the contents give each part its page.
  const starts = [5, 9, 13, 17];
  content.body.parts.forEach((part: Json, p: number) => {
    const tab = t('picture.part', 'en', { n: p + 1, title: part.title });
    const tabRun = runs.find((r) => r.size === 18 && r.text === tab)!;
    assert.ok(tabRun, `the tab "${tab}"`);
    assert.equal(tabRun.page, starts[p], `part ${p + 1} starts on page ${starts[p]}`);
    // A right-hand page: the tab at the frame's top outer corner, so its words start in the page's right half.
    assert.ok(tabRun.x > PAGE / 2, `the tab on page ${starts[p]} at the outer (right) corner: ${(tabRun.x / 25.4).toFixed(2)} in`);
    assert.equal(runs.filter((r) => r.size === 18 && r.text === tab).length, 1, 'the tab only on the part\'s first page');
    assert.equal(contentsPage(runs, 4, part.title), starts[p], 'the contents give the part its page');
    part.pages.forEach((page: Json, q: number) => {
      const n = starts[p] + q;
      const first = find(runs, page.text);
      assert.deepEqual([first.page, first.size, CHALKBOARD.test(first.face)], [n, 24, true], `page ${n}'s sentences, in ${first.face}`);
      // Under the picture: the frame, 0.96 in to 5.56 in from the top, then `--sp-3`; the text's first line starts 5.8 in down, its
      // baseline 0.34 in lower (Chalkboard SE at 24 pt on a 1.42 line), so at 6.14 in: without the `--sp-3` it would be at 5.9 in.
      assert.ok(Math.abs(fromTop(first) - inch(6.137)) < inch(0.05), `page ${n}: the text under the picture, ${(fromTop(first) / 25.4).toFixed(3)} in down`);
      // The text starts at the page's inner margin: 0.8 in on a right-hand (odd) page, 0.6 in on a left-hand one.
      assert.ok(Math.abs(first.x - inch(n % 2 === 1 ? 0.8 : 0.6)) < 0.3, `page ${n}: the text at the inner margin, ${(first.x / 25.4).toFixed(3)} in`);
    });
  });
  // One picture on the cover and one on each content page, 5 to 20, and none elsewhere.
  assert.deepEqual(images, [1, ...Array.from({ length: 16 }, (_, k) => 5 + k)]);

  // The running heads (12 pt) on the outer side: a right-hand page names its part, a left-hand page the book; the page number (14 pt)
  // in the outer corner of the foot band.
  const head = (page: number) => runs.find((r) => r.page === page && r.size === 12 && fromTop(r) < inch(0.75))!;
  assert.deepEqual([head(5).text, head(6).text, head(9).text], ['Part 1: A Windy Morning', content.cover.title, 'Part 2: Where Did It Go?']);
  assert.ok(head(5).x > PAGE / 2 && head(6).x < PAGE / 2, 'the head on the outer side');
  assert.ok(fromTop(head(5)) > inch(0.5) && fromTop(head(5)) < inch(0.7), 'in the top band, 0.5 to 0.7 in from the top');
  for (const page of [5, 6, 20, 24]) {
    const folio = runs.find((r) => r.page === page && r.size === 14 && r.text === String(page))!;
    assert.ok(folio, `page ${page} shows its number`);
    assert.ok(fromTop(folio) > PAGE - inch(0.7) && fromTop(folio) < PAGE - inch(0.5), `page ${page}'s number in the foot band`);
    assert.ok(page % 2 === 1 ? folio.x > PAGE / 2 : folio.x < PAGE / 2, `page ${page}'s number on the outer side`);
  }
  for (const page of [1, 2, 3, 4, 25]) assert.ok(!runs.some((r) => r.page === page && r.size === 14 && /^\d+$/.test(r.text)), `page ${page} shows no number`);

  // Let's talk and play opens on 21: its heading, its line, the tips and the worksheet; the quiz on 22; the questions on 23.
  const ltp = t('picture.letsTalkAndPlay', 'en');
  const heading = runs.find((r) => r.size === 30 && r.text === ltp)!;
  assert.equal(heading.page, 21);
  assert.equal(contentsPage(runs, 4, ltp), 21);
  const sequence = [
    heading, find(runs, t('picture.lead', 'en')), find(runs, t('picture.extras.tips', 'en')), find(runs, content.body.letsTalkAndPlay.tips[0].text),
    find(runs, t('picture.extras.worksheet.titled', 'en', { title: 'Make a kite' })), find(runs, t('picture.extras.mcqs', 'en')), find(runs, content.body.letsTalkAndPlay.mcqs[4].question),
    find(runs, t('picture.extras.qna', 'en')), find(runs, content.body.letsTalkAndPlay.qna[2].question),
  ];
  sequence.forEach((r, k) => k > 0 && assert.ok(order(r) > order(sequence[k - 1]), `"${r.text}" after "${sequence[k - 1].text}"`));
  assert.deepEqual(sequence.map((r) => r.page), [21, 21, 21, 21, 21, 22, 22, 23, 23]);
  assert.deepEqual([head(21).text, head(22).text, head(23).text], [ltp, content.cover.title, ltp]);
  // No answer with its question: the right letters and model answers only on the key's page.
  for (const q of content.body.letsTalkAndPlay.qna) assert.deepEqual(runs.filter((r) => r.text.length > 20 && q.modelAnswer.startsWith(r.text)).map((r) => r.page), [24], q.question);
  for (const m of content.body.letsTalkAndPlay.mcqs) assert.ok(!runs.some((r) => r.page < 24 && r.text.startsWith(`${m.answer + 1}. `)), 'no answer letter before the key');

  // The answer key on 24: its heading, then "Let's talk and play" over the quiz letters and each question with its model answer.
  const key = runs.find((r) => r.size === 30 && r.text === t('book.answerKey', 'en'))!;
  assert.equal(key.page, 24);
  assert.equal(contentsPage(runs, 4, t('book.answerKey', 'en')), 24);
  const keyRuns = [key, runs.find((r) => r.page === 24 && r.size === 20 && r.text === ltp)!, find(runs, t('picture.extras.mcqs', 'en'), runs.indexOf(key)), find(runs, '1. A', runs.indexOf(key)),
    find(runs, `1. ${content.body.letsTalkAndPlay.qna[0].question}`, runs.indexOf(key)), find(runs, content.body.letsTalkAndPlay.qna[0].modelAnswer, runs.indexOf(key))];
  keyRuns.forEach((r, k) => k > 0 && assert.ok(r && r.page === 24 && order(r) > order(keyRuns[k - 1]), `"${r?.text}" after "${keyRuns[k - 1].text}" on the key's page`));
  // With no reasons given, the quiz's letters share one line, in order (`.key dl`: "1. A  2. B  3. C  4. A  5. B").
  const letters = content.body.letsTalkAndPlay.mcqs.map((m: Json, k: number) => find(runs, `${k + 1}. ${'ABC'[m.answer]}`, runs.indexOf(key)));
  assert.equal(new Set(letters.map((r: TextRun) => r.y.toFixed(2))).size, 1, 'the letters on one line');
  letters.forEach((r: TextRun, k: number) => k > 0 && assert.ok(r.x > letters[k - 1].x, `letter ${k + 1} after letter ${k}`));
  // The back cover last, its paragraphs in the story face, the author at its foot.
  const description = find(runs, content.backCover.description[0], runs.indexOf(key));
  assert.deepEqual([description.page, CHALKBOARD.test(description.face)], [25, true], `the back cover's words, in ${description.face}`);
  const author = runs.filter((r) => r.page === 25 && r.text === content.cover.author)[0];
  assert.ok(author && fromTop(author) > PAGE - inch(1.2), 'the author at the back cover\'s foot');
  // No checklist anywhere.
  assert.ok(!runs.some((r) => r.text === t('book.extras.checklist', 'en')));
  // Each part, Let's talk and play and the key are bookmarks carrying their words (ADR 0003 Decision 4).
  for (const title of [...content.body.parts.map((p: Json, i: number) => t('picture.part', 'en', { n: i + 1, title: p.title })), ltp, t('book.answerKey', 'en')]) assert.ok(bookmarked(result.bytes, title), `a bookmark for "${title}"`);
});

test('real engine, AC1, AC17 (round 1 High): the book in the writer\'s shape: subtitles, tip headings, the worksheet\'s instructions and every item, the quiz letters in their rings, the key\'s reasons; its pages as they fall', onEnglish, async () => {
  const content = pictureGenerated('en');
  assert.deepEqual(validate(book(content), PICTURE_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef, pictures: await pictures(content) });
  const { runs } = textRuns(result.bytes);
  assert.deepEqual(result.overflows, []);
  square(result.bytes, runs);
  const extras = content.body.letsTalkAndPlay;

  // The cover (feature-05 AC4): the title, the subtitle under it in its 20 pt style, then "by" and the author in the pill (the sample's
  // "by Mira Anand"); the picture across the page's foot, edge to edge, 5.35 in high.
  const subtitle = find(runs, content.cover.subtitle);
  const titleFoot = runs.filter((r) => r.page === 1 && r.size === 54).reduce((a, r) => Math.min(a, r.y), Infinity);
  const pill = find(runs, t('picture.byline', 'en', { author: content.cover.author }));
  assert.deepEqual([subtitle.page, subtitle.size, pill.page], [1, 20, 1]);
  assert.ok(subtitle.y < titleFoot && pill.y < subtitle.y, 'title, subtitle, author, from the top down');
  // The picture fills its place ("fit: cover"), so its box may overrun the place, clipped: its centre is the place's, 2.675 in up.
  const [art] = imageBoxes(result.bytes, 1);
  assert.ok(art && Math.abs((art.bottom + art.top) / 2 - inch(5.35 / 2)) < 0.5 && art.left <= 0.5 && art.right >= PAGE - 0.5, `the cover picture at the foot: ${JSON.stringify(art)}`);
  // The title page: the title, the subtitle, the author, from the top down.
  const pageTwo = runs.filter((r) => r.page === 2);
  const [tTitle, tSub, tAuthor] = [content.cover.title, content.cover.subtitle, content.cover.author].map((text) => pageTwo.find((r) => r.text === text));
  assert.ok(tTitle && tSub && tAuthor && tTitle.y > tSub.y && tSub.y > tAuthor.y, 'the title page holds the subtitle between the title and the author');

  // The pages as they fall (round 1, Medium 6): tip headings make the tips taller than the sample's, so the worksheet, kept whole on its
  // card, starts page 22; the quiz and the questions each open their page after it; the key is on 25 and the back cover on 26.
  const ltpPage = runs.find((r) => r.size === 30 && r.text === t('picture.letsTalkAndPlay', 'en'))!.page;
  const heads = [ltpPage, ...(['picture.extras.tips', 'picture.extras.mcqs', 'picture.extras.qna'] as const).map((k) => find(runs, t(k, 'en')).page)];
  const worksheetHead = find(runs, t('picture.extras.worksheet.titled', 'en', { title: extras.worksheet.title }));
  assert.deepEqual([...heads, worksheetHead.page, runs.find((r) => r.size === 30 && r.text === t('book.answerKey', 'en'))!.page, result.pages], [21, 21, 23, 24, 22, 25, 26]);

  // Each tip's heading, then its text under it, on page 21.
  extras.tips.forEach((tip: Json) => {
    const [heading, text] = [find(runs, tip.heading), find(runs, tip.text)];
    assert.deepEqual([heading.page, text.page], [21, 21], tip.heading);
    assert.ok(heading.y > text.y && heading.y - text.y < inch(0.4), `"${tip.heading}" right above its text`);
  });
  // The worksheet's instructions under its heading, above its first item; a table's blank rows below its prefilled ones, each a row
  // high, before the next item. (Every item's printed text: the f1 walk below.)
  const instructions = find(runs, extras.worksheet.instructions);
  const firstItem = find(runs, extras.worksheet.items[0].label);
  assert.ok(instructions.page === 22 && instructions.y < worksheetHead.y && instructions.y > firstItem.y, 'the instructions between the heading and the first item');
  const lastRow = find(runs, 'Saw the kite');
  const after = find(runs, extras.worksheet.items[3].label);
  assert.ok(lastRow.y - after.y > 2 * inch(0.4), `two blank rows of 0.4 in between the table's last row and the next item: ${((lastRow.y - after.y) / 25.4).toFixed(2)} in`);
  // The quiz on 23: each option after its letter, in its ring on the option's line (the ring sits lowered, centred on the line, so the
  // letter's baseline is some 3 mm under the option's).
  extras.mcqs.forEach((m: Json, k: number) => {
    const question = find(runs, m.question);
    const from = runs.indexOf(question);
    m.options.forEach((option: string, o: number) => {
      const text = find(runs, option, from);
      const letter = runs.slice(from).find((r) => r.page === text.page && r.text === 'ABC'[o] && Math.abs(r.y - text.y) < 4 && r.x < text.x && text.x - r.x < inch(0.5));
      assert.ok(letter, `question ${k + 1}: "${option}" after its letter ${'ABC'[o]}`);
    });
  });
  // The key on 25: each quiz answer with its reason, one to a line.
  const keyAt = runs.findIndex((r) => r.size === 30 && r.text === t('book.answerKey', 'en'));
  extras.mcqs.forEach((m: Json, k: number) => {
    const line = find(runs, `${k + 1}. ${'ABC'[m.answer]}. ${m.explanation}`, keyAt);
    assert.deepEqual([line.page, line.text], [25, `${k + 1}. ${'ABC'[m.answer]}. ${m.explanation}`], 'the letter and its reason, whole, on one line');
  });
  // The back cover: the author's pill at the foot's left, `--m-cover` from both edges (feature-05 D1 keeps the right for the barcode).
  const author = runs.filter((r) => r.page === 26 && r.text === content.cover.author)[0];
  assert.ok(author && author.x < inch(0.7 + 0.24 + 0.1) && author.x > inch(0.7) && fromTop(author) > PAGE - inch(1.2), `the back cover's author at the foot's left: ${(author?.x / 25.4).toFixed(2)} in`);
});

test('real engine, f1 AC1, AC2, AC3: every printed text of Let\'s talk and play and the answer key, each worksheet item kind included, in the writer\'s shape (English)', onEnglish, async () => {
  const content = pictureGenerated('en');
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  const ex = content.body.letsTalkAndPlay;
  const ws = ex.worksheet;
  const at = (page: number, text: string) => runs.filter((r) => r.page === page && r.text === text);
  const near = (a: TextRun, b: TextRun, mm = inch(0.15)) => Math.abs(a.y - b.y) < mm;

  // Page 21: the section's heading and line; the tips' heading; each tip's number in its badge beside its heading, the heading, its text.
  whole(runs, t('picture.letsTalkAndPlay', 'en'), 21, 30);
  whole(runs, t('picture.lead', 'en'), 21, 16);
  whole(runs, t('picture.extras.tips', 'en'), 21, 20);
  let above = Infinity;
  ex.tips.forEach((tip: Json, k: number) => {
    const heading = whole(runs, tip.heading, 21);
    const text = whole(runs, tip.text, 21);
    const [badge] = at(21, String(k + 1)).filter((r) => near(r, heading) && r.x < heading.x);
    assert.ok(badge, `tip ${k + 1}'s number in its badge, beside its heading`);
    assert.ok(heading.y < above && text.y < heading.y, `tip ${k + 1}: its heading, then its text, after tip ${k}`);
    above = text.y;
  });

  // Page 22, the worksheet: its heading, its instructions, then each item numbered from 1 in the numbers' column, on the item's line.
  const wsHead = whole(runs, t('picture.extras.worksheet.titled', 'en', { title: ws.title }), 22, 20);
  const instructions = whole(runs, ws.instructions, 22, 16);
  assert.ok(instructions.y < wsHead.y);
  const numbers = ws.items.map((_: Json, k: number) => at(22, `${k + 1}.`)[0]);
  assert.ok(numbers.every(Boolean), `the items numbered ${numbers.map((r: TextRun) => r?.text)}`);
  assert.ok(at(22, '0.').length === 0 && at(22, `${ws.items.length + 1}.`).length === 0, 'numbered from 1 to the last item, no other number');
  numbers.forEach((r: TextRun, k: number) => k > 0 && assert.ok(r.y < numbers[k - 1].y && Math.abs(r.x - numbers[0].x) < 0.5, `item ${k + 1} below item ${k}, in the numbers' column`));
  const page22 = shapes(result.bytes, 22);
  const ringsOn22 = rings(page22);
  const ringBefore = (text: TextRun) => ringsOn22.find((g) => g.right <= text.x + 0.2 && text.x - g.right < inch(0.2) && g.bottom < text.y && text.y < g.top);
  // 1, draw: its label, beside the sketch box (0.9 x 1.8 in, white, left of the numbers: AC3).
  const draw = whole(runs, ws.items[0].label, 22);
  assert.ok(near(draw, numbers[0]) && draw.x > numbers[0].x, 'the draw item on line 1');
  const sketch = page22.filter((g) => g.filled && g.fill === '1 1 1' && Math.abs(g.right - g.left - inch(0.9)) < 0.5 && Math.abs(g.top - g.bottom - inch(1.8)) < 0.5);
  assert.equal(sketch.length, 1, 'one sketch box, 0.9 x 1.8 in, white');
  assert.ok(sketch[0].right < numbers[0].x && sketch[0].top > numbers[0].y, 'the sketch box left of the items, beside the first');
  // 2, choose: its question, then each option after its own ring, in order.
  const question = whole(runs, ws.items[1].label, 22);
  assert.ok(near(question, numbers[1]), 'the choose item on line 2');
  let last = question;
  for (const option of ws.items[1].options as string[]) {
    const [word] = at(22, option);
    assert.ok(word && (word.y < last.y - 0.5 || (near(word, last, 0.5) && word.x > last.x)), `"${option}" after "${last.text}"`);
    assert.ok(word.y > numbers[2].y, `"${option}" before item 3`);
    assert.ok(ringBefore(word), `"${option}" after its ring`);
    last = word;
  }
  // 3, table: its header row, each column's name in order, then its prefilled row, then exactly its blank rows before item 4.
  const table = ws.items[2];
  const header = table.columns.map((c: string) => at(22, c)[0]);
  assert.ok(header.every(Boolean), `the table's header: ${table.columns.join(', ')}`);
  assert.ok(near(header[0], numbers[2]) && header.every((r: TextRun) => near(r, header[0], 0.5)) && header[1].x > header[0].x, 'the header row on line 3, its columns left to right');
  const cells = table.rows[0].map((c: string) => at(22, c)[0]);
  assert.ok(cells.every((r: TextRun, k: number) => r && near(r, cells[0], 0.5) && r.y < header[0].y && Math.abs(r.x - header[k].x) < 0.5), 'the prefilled row under the header, each cell under its column');
  // Its blank rows, counted: under the prefilled row's text and above item 4, one rule closes the prefilled row and one each blank row.
  const closing = rowRules(page22).filter((g) => g.top < cells[0].y && g.top > numbers[3].y);
  assert.equal(closing.length, 1 + table.blankRows, `the prefilled row's closing rule and exactly ${table.blankRows} blank rows, before item 4`);
  // Each one high enough for a child to write in: its cell is `--sp-4` (0.4 in, 10.2 mm) high, so a row is at least 10 mm.
  blankHeights(closing).forEach((mm, k) => assert.ok(mm >= 10, `blank row ${k + 1} is ${mm.toFixed(1)} mm high, at least 10 mm`));
  // 4, write: its label, then a ring after its last words.
  const write = whole(runs, ws.items[3].label, 22);
  assert.ok(near(write, numbers[3]), 'the write item on line 4');
  const lastLine = runs.filter((r) => r.page === 22 && r.text !== '' && r.y <= write.y && ws.items[3].label.endsWith(r.text)).at(-1)!;
  assert.ok(ringsOn22.some((g) => g.left > lastLine.x && g.bottom < lastLine.y && lastLine.y < g.top), 'a ring after the write item\'s words');
  assert.equal(ringsOn22.length, ws.items[1].options.length + 1, 'a ring for each option and one for the write item, no other');

  // Page 23, the quiz: its heading and line; each question's number in its badge, the question, each option after its letter in a ring.
  whole(runs, t('picture.extras.mcqs', 'en'), 23, 20);
  whole(runs, t('picture.note.mcqs', 'en'), 23, 16);
  const ringsOn23 = rings(shapes(result.bytes, 23));
  let previous: TextRun | undefined;
  ex.mcqs.forEach((m: Json, k: number) => {
    const q = whole(runs, m.question, 23);
    assert.ok(at(23, String(k + 1)).some((r) => near(r, q) && r.x < q.x), `question ${k + 1}'s number in its badge`);
    assert.ok(!previous || q.y < previous.y, `question ${k + 1} below question ${k}'s options`);
    const from = runs.indexOf(q);
    let last = q;
    m.options.forEach((option: string, o: number) => {
      const word = find(runs, option, from);
      assert.ok(word.page === 23 && word.y < q.y && (o === 0 || word.y < last.y - 0.5 || (near(word, last, 0.5) && word.x > last.x)), `question ${k + 1}: "${option}" under the question, after "${last.text}"`);
      last = word;
      previous = word;
      const letter = runs.slice(from).find((r) => r.page === 23 && r.text === 'ABC'[o] && Math.abs(r.y - word.y) < 4 && r.x < word.x && word.x - r.x < inch(0.5));
      assert.ok(letter && ringsOn23.some((g) => g.left < letter.x && letter.x < g.right && g.bottom < letter.y && letter.y < g.top), `question ${k + 1}: "${option}" after its letter ${'ABC'[o]}, in its ring`);
    });
  });

  // Page 24, the questions: heading and line; each question's number, the question, then its two writing lines above the next question.
  whole(runs, t('picture.extras.qna', 'en'), 24, 20);
  whole(runs, t('picture.note.qna', 'en'), 24, 16);
  // A writing line is a rule under an empty row: Typst fills it as a bar one rule (0.5 mm) high, the width of the answer's column.
  const writing = shapes(result.bytes, 24).filter((g) => g.filled && g.fill === '0 0 0' && g.right - g.left > inch(3) && g.top - g.bottom < 1);
  const qs = ex.qna.map((q: Json) => whole(runs, q.question, 24));
  qs.forEach((q: TextRun, k: number) => {
    assert.ok(at(24, String(k + 1)).some((r) => near(r, q) && r.x < q.x), `question ${k + 1}'s number in its badge`);
    const lines = writing.filter((g) => g.top < q.y && (k + 1 === qs.length || g.bottom > qs[k + 1].y));
    assert.equal(lines.length, 2, `question ${k + 1}: two writing lines under it`);
  });

  // Page 25, the key: its heading, the group's title, the quiz's heading, each letter with its reason; each question, numbered, and its model answer.
  whole(runs, t('book.answerKey', 'en'), 25, 30);
  whole(runs, t('picture.letsTalkAndPlay', 'en'), 25, 20);
  whole(runs, t('picture.extras.mcqs', 'en'), 25);
  ex.mcqs.forEach((m: Json, k: number) => whole(runs, `${k + 1}. ${'ABC'[m.answer]}. ${m.explanation}`, 25));
  ex.qna.forEach((q: Json, k: number) => {
    const dt = whole(runs, `${k + 1}. ${q.question}`, 25);
    assert.ok(whole(runs, q.modelAnswer, 25).y < dt.y, `answer ${k + 1} under its question`);
  });

  // The running heads and page numbers of pages 21 to 25: the section's or the key's words on right-hand pages, the book's on left-hand ones.
  const heads: [number, string][] = [[21, t('picture.letsTalkAndPlay', 'en')], [22, content.cover.title], [23, t('picture.letsTalkAndPlay', 'en')], [24, content.cover.title], [25, t('book.answerKey', 'en')]];
  for (const [n, words] of heads) {
    assert.ok(runs.some((r) => r.page === n && r.size === 12 && r.text === words && fromTop(r) < inch(0.75)), `page ${n}'s head: ${words}`);
    assert.ok(runs.some((r) => r.page === n && r.size === 14 && r.text === String(n) && fromTop(r) > PAGE - inch(0.75)), `page ${n}'s number`);
  }
});

/** Text without its spaces (a Devanagari line comes a cluster to a run, the spaces between words not always drawn). */
const squash = (text: string) => text.replace(/\s/g, '');

/**
 * Whether run `i` is the PDF reader's repeat of a cluster: the reader gives some Devanagari clusters twice (`छु` in `कछुआ`, `दू` in
 * `दूसरे`), the copy a run of no width drawn where the next run begins, its text the end of the run before it. A letter the text
 * itself repeats (`मदद`, `पापा`) is a run of its own width, and is kept.
 */
function repeated(runs: TextRun[], i: number): boolean {
  const [before, run, next] = [runs[i - 1], runs[i], runs[i + 1]];
  return !!before && !!next && next.page === run.page && Math.abs(next.x - run.x) < 0.2 && Math.abs(next.y - run.y) < 0.5 && before.text.endsWith(run.text);
}

/**
 * Where `text` is drawn on `page`, a Devanagari cluster to a run: the page is read line by line, top to bottom (runs within a line in
 * the order drawn, the reader's repeats left out), and the text, without spaces, must lie within it whole, at or after offset `from`. Returns its offset in the page's text
 * and the line it begins on.
 */
function drawnAt(runs: TextRun[], page: number, text: string, from = 0): { at: number; y: number } {
  const lines: { y: number; text: string }[] = [];
  const drawn = runs.filter((r) => r.page === page && r.text !== '');
  for (const r of drawn.filter((_, i) => !repeated(drawn, i))) {
    const line = lines.find((l) => Math.abs(l.y - r.y) < 0.5);
    if (line) line.text += r.text;
    else lines.push({ y: r.y, text: r.text });
  }
  const ordered = lines.sort((a, b) => b.y - a.y).map((l) => ({ y: l.y, text: squash(l.text) }));
  const all = ordered.map((l) => l.text).join('');
  const at = all.indexOf(squash(text), from);
  assert.ok(at >= 0, `"${text}" is drawn whole on page ${page}${from ? ', after the text before it' : ''}`);
  let end = 0;
  return { at, y: ordered.find((l) => (end += l.text.length) > at)!.y };
}

test('real engine, f1 AC1, AC2, AC3: every printed text of Let\'s talk and play and the answer key, each worksheet item kind included, in the writer\'s shape (Hindi)', onHindi, async () => {
  const content = pictureGenerated('hi');
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  const ex = content.body.letsTalkAndPlay;
  const ws = ex.worksheet;
  const letters = 'कखग';
  const at = (page: number, text: string) => runs.filter((r) => r.page === page && r.text === text);
  // Each text drawn whole after the one before it on its page, in reading order; where each begins.
  const inOrder = (page: number, texts: string[]) => {
    let from = 0;
    return texts.map((text) => { const d = drawnAt(runs, page, text, from); from = d.at + squash(text).length; return d; });
  };
  // A number (a badge's, a worksheet item's) beside the line its text begins on.
  const numbered = (page: number, number: string, line: { y: number }) =>
    assert.ok(at(page, number).some((r) => Math.abs(r.y - line.y) < inch(0.15)), `"${number}" beside its line on page ${page}`);

  // Page 14: the section's heading and line, the tips' heading, each tip's number, its heading, then its text.
  const tips = inOrder(14, [t('picture.letsTalkAndPlay', 'hi'), t('picture.lead', 'hi'), t('picture.extras.tips', 'hi'), ...ex.tips.flatMap((tip: Json) => [tip.heading, tip.text])]);
  ex.tips.forEach((_: Json, k: number) => numbered(14, String(k + 1), tips[3 + 2 * k]));

  // Page 15, the worksheet: heading, instructions; each item numbered from 1; the draw item's label; the choose item's question, each
  // option; the table's header, each column, its prefilled row; the write item's label; a ring per option and for the write item; the sketch box.
  const items = [ws.items[0].label, ws.items[1].label, ...ws.items[1].options, ...ws.items[2].columns, ...ws.items[2].rows[0], ws.items[3].label];
  const sheet = inOrder(15, [t('picture.extras.worksheet.titled', 'hi', { title: ws.title }), ws.instructions, ...items]);
  // Item k's number beside its first text: the draw label, the question, the first column's name, the write label.
  [2, 3, 3 + ws.items[1].options.length + 1, sheet.length - 1].forEach((i, k) => numbered(15, `${k + 1}.`, sheet[i]));
  assert.ok(at(15, '0.').length === 0 && at(15, '5.').length === 0, 'numbered from 1 to 4');
  const page15 = shapes(result.bytes, 15);
  assert.equal(rings(page15).length, ws.items[1].options.length + 1, 'a ring for each option and one for the write item');
  // The table's blank rows, counted: under the prefilled row and above the write item, one rule closes that row and one each blank row.
  const [prefilled, write] = [sheet[4 + ws.items[1].options.length + ws.items[2].columns.length], sheet[sheet.length - 1]];
  const closing = rowRules(page15).filter((g) => g.top < prefilled.y && g.top > write.y);
  assert.equal(closing.length, 1 + ws.items[2].blankRows, `the prefilled row's closing rule and exactly ${ws.items[2].blankRows} blank rows, before item 4`);
  blankHeights(closing).forEach((mm, k) => assert.ok(mm >= 10, `blank row ${k + 1} is ${mm.toFixed(1)} mm high, at least 10 mm`));
  assert.equal(page15.filter((g) => g.filled && g.fill === '1 1 1' && Math.abs(g.right - g.left - inch(0.9)) < 0.5 && Math.abs(g.top - g.bottom - inch(1.8)) < 0.5).length, 1, 'the sketch box');

  // Page 16, the quiz: heading, line; each question's number, the question, each option; each option's letter, in its ring.
  inOrder(16, [t('picture.extras.mcqs', 'hi'), t('picture.note.mcqs', 'hi'), ...ex.mcqs.flatMap((m: Json) => [m.question, ...m.options])]);
  ex.mcqs.forEach((m: Json, k: number) => numbered(16, String(k + 1), drawnAt(runs, 16, m.question)));
  const ringsOn16 = rings(shapes(result.bytes, 16));
  for (const letter of letters) {
    const drawn = at(16, letter).filter((r) => r.size === 12 && fromTop(r) > inch(0.75));
    assert.equal(drawn.length, ex.mcqs.length, `the letter ${letter} (12 pt, the ring's, below the head) once for each question`);
    assert.ok(drawn.every((r) => ringsOn16.some((g) => g.left < r.x && r.x < g.right && g.bottom < r.y && r.y < g.top)), `each ${letter} in its ring`);
  }

  // Page 17, the questions: heading, line; each question's number, the question, then two writing lines before the next.
  inOrder(17, [t('picture.extras.qna', 'hi'), t('picture.note.qna', 'hi'), ...ex.qna.map((q: Json) => q.question)]);
  ex.qna.forEach((q: Json, k: number) => numbered(17, String(k + 1), drawnAt(runs, 17, q.question)));
  const writing = shapes(result.bytes, 17).filter((g) => g.filled && g.fill === '0 0 0' && g.right - g.left > inch(3) && g.top - g.bottom < 1);
  assert.equal(writing.length, 2 * ex.qna.length, 'two writing lines under each question');

  // Page 18, the key: heading, the group's title, the quiz's heading, each letter with its reason, each question numbered over its model answer.
  inOrder(18, [t('book.answerKey', 'hi'), t('picture.letsTalkAndPlay', 'hi'), t('picture.extras.mcqs', 'hi'),
    ...ex.mcqs.map((m: Json, k: number) => `${k + 1}. ${letters[m.answer]}. ${m.explanation}`),
    ...ex.qna.flatMap((q: Json, k: number) => [`${k + 1}. ${q.question}`, q.modelAnswer])]);

  // Each page's running head and number: the book's title on left-hand pages, the section's words on right-hand ones.
  for (const n of [14, 15, 16, 17, 18]) {
    const head = runs.filter((r) => r.page === n && r.size === 12 && fromTop(r) < inch(0.75)).map((r) => r.text).join('');
    assert.equal(squash(head), squash(n % 2 === 0 ? content.cover.title : t('picture.letsTalkAndPlay', 'hi')), `page ${n}'s head`);
    assert.ok(runs.some((r) => r.page === n && r.size === 14 && r.text === String(n) && fromTop(r) > PAGE - inch(0.75)), `page ${n}'s number`);
  }
});

test('real engine, f1 AC3: a worksheet with no item to draw has no sketch box, its items where the box would be', onEnglish, async () => {
  const content = pictureGenerated('en');
  content.body.letsTalkAndPlay.worksheet.items = content.body.letsTalkAndPlay.worksheet.items.filter((item: Json) => item.kind !== 'draw');
  assert.deepEqual(validate(book(content), PICTURE_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  const page = find(runs, content.body.letsTalkAndPlay.worksheet.instructions).page;
  assert.equal(shapes(result.bytes, page).filter((g) => g.filled && g.fill === '1 1 1' && Math.abs(g.top - g.bottom - inch(1.8)) < 0.5).length, 0, 'no sketch box');
  // The numbers start `--sp-3` inside the card, which starts `--sp-4` inside the text block (0.6 in from a left-hand page's edge).
  const one = runs.find((r) => r.page === page && r.text === '1.')!;
  assert.ok(Math.abs(one.x - inch(0.6 + 0.4 + 0.24)) < 0.5 || Math.abs(one.x - inch(0.8 + 0.4 + 0.24)) < 0.5, `item 1's number at ${(one.x / 25.4).toFixed(2)} in`);
});

test('real engine, AC1, AC5 (round 1 High): the Hindi book in the writer\'s shape fits, with its tip headings and instructions drawn', onHindi, async () => {
  const content = pictureGenerated('hi');
  assert.deepEqual(validate(book(content), PICTURE_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef });
  assert.deepEqual(result.overflows, []);
  const { runs } = textRuns(result.bytes);
  // A Devanagari cluster comes as its own run, and the reader may give a cluster's letters twice: so a line is read as the set of its
  // letters, and each heading and the instructions must be a line of their own, after the last part, with exactly their letters.
  const letters = (text: string) => [...new Set(text.replace(/[\s।:?,]/g, ''))].sort().join('');
  const lines = new Map<string, string>();
  for (const r of runs.filter((r) => r.page > 13 && r.text !== '')) {
    const key = `${r.page}:${r.y.toFixed(1)}`;
    lines.set(key, (lines.get(key) ?? '') + r.text);
  }
  const drawn = new Set([...lines.values()].map(letters));
  for (const words of [...content.body.letsTalkAndPlay.tips.map((tip: Json) => tip.heading), content.body.letsTalkAndPlay.worksheet.instructions]) {
    assert.ok(drawn.has(letters(words)), `"${words}" is drawn, a line of its own`);
  }
});

test('real engine, AC1, AC17: without extras neither Let\'s talk and play nor the answer key; the contents list the parts alone', onEnglish, async () => {
  const content = withExtras(pictureSample('en'), []);
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  assert.deepEqual(result.overflows, []);
  assert.equal(result.pages, 21, 'four front pages, sixteen content pages, the back cover');
  square(result.bytes, runs);
  for (const words of [t('picture.letsTalkAndPlay', 'en'), t('book.answerKey', 'en')]) assert.ok(!runs.some((r) => r.text === words), `no "${words}"`);
  assert.equal(find(runs, content.backCover.description[0]).page, 21);
});

test('real engine, AC2: a page whose text is taller than its box is listed in overflows, clipped to the box; the page count is unchanged', onEnglish, async () => {
  const render = await realRender();
  const content = pictureSample('en');
  const fits = await render(book(content), 'screen', { costRef });
  // Four lines of 24 pt fit the box (STYLE.md §Story page: a fourth line still lies inside the text block); this page needs more.
  const long = withPageText(content, 1, 2, 'At the pond, Turtle looked up at the sky. "Not here, Pip. Try the old oak by the hill, where the tall grass grows and the wind is always kind." Pip ran on and on and on, past the flowers, past the stones, past the sleepy frogs in the reeds.');
  assert.deepEqual(validate(long, PICTURE_CREATED_AT), { valid: true });
  const over = await render(book(long), 'screen', { costRef });
  assert.equal(over.pages, fits.pages, 'the page count is unchanged');
  assert.equal(over.overflows.length, 1, JSON.stringify(over.overflows));
  const box = compose(book(long), 'screen').page.picture!.storyBoxMm * PT;
  assert.equal(over.overflows[0].partRef, 'body.parts[1].pages[2]', 'the page, by its place in the content (part and page counted from 0)');
  assert.ok(Math.abs(over.overflows[0].boxPt - box) < 0.01 && over.overflows[0].neededPt > box, JSON.stringify(over.overflows[0]));
  // Clipped: every line of the page's text is drawn inside a clip no taller than the box, and nothing of it reaches the foot band.
  const lines = storyRuns(textRuns(over.bytes).runs).filter((r) => r.page === 11);
  assert.ok(lines.length >= 4, `${lines.length} lines drawn`);
  for (const r of lines) assert.ok(r.clip && r.clip.top - r.clip.bottom <= pt(box) + 0.1 && r.clip.bottom >= inch(0.8) - 0.1, `"${r.text}" is clipped to the box`);
  // A page of four lines is within it.
  const four = withPageText(content, 1, 2, 'Pip ran to the pond. Turtle was there, by the reeds. "Not here, Pip," said Turtle. "Try the old oak tree."');
  const ok = await render(book(four), 'screen', { costRef });
  assert.deepEqual(ok.overflows, [], 'four lines fit');
  assert.ok(storyRuns(textRuns(ok.bytes).runs).filter((r) => r.page === 11).length >= 3);
});

test('real engine, AC2: a picture not made yet is its frame, drawn empty at its size: the same pages, the text in the same place', onEnglish, async () => {
  const render = await realRender();
  const content = pictureSample('en');
  const empty = await render(book(content), 'screen', { costRef });
  const given = await render(book(content), 'screen', { costRef, pictures: await pictures(content) });
  assert.equal(empty.pages, given.pages);
  assert.deepEqual(textRuns(empty.bytes).images, [], 'no picture until one is given');
  const [a, b] = [storyRuns(textRuns(empty.bytes).runs), storyRuns(textRuns(given.bytes).runs)];
  assert.deepEqual(a.map((r) => [r.page, r.text, r.x.toFixed(2), r.y.toFixed(2)]), b.map((r) => [r.page, r.text, r.x.toFixed(2), r.y.toFixed(2)]), 'every line where it is with the picture');
});

test('real engine, AC2: a part title too long for two lines of its tab is clipped to them and reported against the part\'s title', onEnglish, async () => {
  const render = await realRender();
  const content = pictureSample('en');
  const long = structuredClone(content);
  long.body.parts[0].title = 'A very windy morning when Pip the little fox woke up early, ran outside into the bright sunshine and found the biggest red kite he had ever seen';
  const over = await render(book(long), 'screen', { costRef });
  assert.equal(over.pages, (await render(book(content), 'screen', { costRef })).pages);
  assert.equal(over.overflows.length, 1, JSON.stringify(over.overflows));
  assert.equal(over.overflows[0].partRef, 'body.parts[0].title');
  const style = compose(book(long), 'screen').styles.partTab;
  assert.ok(Math.abs(over.overflows[0].boxPt - 2 * style.sizePt * style.lineHeight) < 0.01, JSON.stringify(over.overflows[0]));
  // Clipped: the tab's lines are drawn inside a clip two of its lines high, and the third is below that clip's foot.
  const tab = textRuns(over.bytes).runs.filter((r) => r.page === 5 && r.size === 18);
  assert.ok(tab.length >= 3, tab.map((r) => r.text).join(' | '));
  const box = pt(2 * style.sizePt * style.lineHeight);
  assert.ok(tab.every((r) => r.clip && r.clip.top - r.clip.bottom <= box + 0.1), 'each line inside a clip no taller than two lines');
  assert.ok(tab[0].y > tab[0].clip!.bottom && tab[1].y > tab[1].clip!.bottom && tab[2].y < tab[2].clip!.bottom, 'two lines shown, the third clipped');
});

test('real engine, AC2: a part title that fits its tab but not its running head\'s one line is reported once, against the part\'s title, and its head is clipped to the band', onEnglish, async () => {
  const render = await realRender();
  const content = pictureSample('en');
  const long = structuredClone(content);
  long.body.parts[0].title = 'A windy morning when Pip the little fox woke up early and ran out into the sunshine';
  const over = await render(book(long), 'screen', { costRef });
  assert.equal(over.pages, 25);
  assert.equal(over.overflows.length, 1, JSON.stringify(over.overflows));
  const head = compose(book(long), 'screen').styles.runningHead;
  assert.equal(over.overflows[0].partRef, 'body.parts[0].title');
  assert.ok(Math.abs(over.overflows[0].boxPt - head.sizePt * head.lineHeight) < 0.01, JSON.stringify(over.overflows[0]));
  // The tab holds the whole title in two lines; the head is clipped to the top band, which shows its first line and no other.
  const { runs } = textRuns(over.bytes);
  const tab = runs.filter((r) => r.page === 5 && r.size === 18);
  assert.equal(tab.length, 2, tab.map((r) => r.text).join(' | '));
  const heads = runs.filter((r) => r.page === 7 && r.size === 12 && fromTop(r) < inch(1));
  assert.equal(heads.length, 2, heads.map((r) => r.text).join(' | '));
  const band = (r: TextRun) => r.clip !== null && PAGE - r.clip.top >= inch(0.5) - 0.1 && PAGE - r.clip.bottom <= inch(0.7) + 0.1;
  assert.ok(heads.every(band), 'each line of the head is drawn inside a clip no larger than the band');
  const [first, second] = heads;
  assert.ok(first.y > first.clip!.bottom && second.y < second.clip!.bottom, `the first line in the band, the second below it: ${fromTop(first) / 25.4}, ${fromTop(second) / 25.4}`);
});

test('real engine, AC17: the questions open a page of their own after the tips, as the sample sets them, also when they are too many for one page', onEnglish, async () => {
  // Three short tips, then six questions, more than a page holds with their writing lines: they start on a new page and run on.
  const content = withExtras(pictureSample('en'), ['tips', 'qna']);
  for (const tip of content.body.letsTalkAndPlay.tips) tip.text = 'Read it slowly.';
  const [q] = content.body.letsTalkAndPlay.qna;
  content.body.letsTalkAndPlay.qna = Array.from({ length: 6 }, (_, k) => ({ ...q, question: `Who helped Pip, ${k + 1}?` }));
  assert.deepEqual(validate(book(content), PICTURE_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  assert.deepEqual([find(runs, t('picture.extras.tips', 'en')).page, find(runs, t('picture.extras.qna', 'en')).page], [21, 22]);
  assert.deepEqual([find(runs, 'Who helped Pip, 1?').page, find(runs, 'Who helped Pip, 6?').page], [22, 23], 'they run on to the next page');
});

test('real engine, AC1: with the disclaimer page it is its own page after the copyright page, in the theme\'s styles; the rest moves a page on', onEnglish, async () => {
  const content = withDisclaimer(pictureSample('en'));
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  assert.deepEqual(result.overflows, []);
  assert.equal(result.pages, 26);
  square(result.bytes, runs);
  const [wording] = content.disclaimerPage.wordings;
  const heading = find(runs, wording.heading);
  assert.deepEqual([heading.page, heading.size, heading.face], [4, 30, 'ArialRoundedMTBold']);
  assert.deepEqual([find(runs, wording.paragraphs[0]).page, find(runs, wording.paragraphs[0]).size], [4, 16]);
  assert.equal(find(runs, t('book.contents', 'en')).page, 5);
  assert.equal(runs.find((r) => r.size === 18 && r.text.startsWith('Part 1:'))!.page, 6);
});

test('real engine, AC1, AC5: the Hindi picture book: Hindi faces, /Lang hi, each part from a new page, no overflow; English embeds its three faces; twice, the same pages', onHindi, async () => {
  const render = await realRender();
  const en = await render(book(pictureSample('en')), 'screen', { costRef });
  for (const face of ['ArialRoundedMTBold', 'ChalkboardSE-(Regular|Light)', 'AvenirNext-Regular']) assert.match(latin1(en.bytes), new RegExp(`/BaseFont\\s*/[A-Z]{6}\\+${face}`), face);
  assert.match(latin1(en.bytes), /\/Lang\s*\(en\)/);
  assert.equal((await render(book(pictureSample('en')), 'screen', { costRef })).pages, en.pages, 'the same content twice, the same page count');

  const content = pictureSample('hi');
  const hi = await render(book(content), 'screen', { costRef });
  const runs = textRuns(hi.bytes).runs;
  assert.match(latin1(hi.bytes), /\/Lang\s*\(hi\)/);
  assert.deepEqual(hi.overflows, [], 'the Hindi fixture fits');
  square(hi.bytes, runs);
  assert.equal((await render(book(content), 'screen', { costRef })).pages, hi.pages, 'the same content twice, the same page count');
  // 4 front pages, 9 content pages, Let's talk and play, the key, the back cover; each part's tab on a page of its own.
  const tabs = runs.filter((r) => r.size === 18 && r.text !== '');
  const tabPages = [...new Set(tabs.map((r) => r.page))];
  assert.deepEqual(tabPages, [5, 8, 11], 'each part starts on a new page');
  // The tab at the frame's top outer corner: on page 8, a left-hand page, its words start at the outer margin (0.6 in), the frame's
  // border (0.07 in), `--sp-3` and the tab's own `--sp-3`; on the right-hand pages 5 and 11, in the page's right half.
  const left = (n: number) => Math.min(...tabs.filter((r) => r.page === n).map((r) => r.x));
  assert.ok(Math.abs(left(8) - inch(0.6 + 0.07 + 0.24 + 0.24)) < 0.5, `page 8's tab starts ${(left(8) / 25.4).toFixed(2)} in from the left`);
  for (const n of [5, 11]) assert.ok(left(n) > PAGE / 2, `page ${n}'s tab at the right: ${(left(n) / 25.4).toFixed(2)} in`);
  for (const r of tabs) assert.match(r.face, /^KohinoorDevanagari-Bold/, `the tab "${r.text}" in the Hindi display face, bold`);
  // Each content page: its sentences in the story's Hindi face, on its own page.
  // A Devanagari cluster is its own run, so a page's sentences are its 24 pt runs joined, spaces aside.
  const bare = (text: string) => text.replace(/\s+/g, '');
  content.body.parts.flatMap((p: Json) => p.pages).forEach((page: Json, k: number) => {
    const story = runs.filter((r) => r.page === 5 + k && r.size === 24);
    // The PDF reader may give part of a cluster twice (its marked text and its glyphs), so the page is checked by its letters: each of
    // the page's letters is drawn on it in the story size, and nothing else is.
    const letters = (text: string) => new Set([...bare(text)].filter((c) => !/[।!?“”",.]/.test(c)));
    assert.deepEqual([...letters(story.map((r) => r.text).join(''))].sort(), [...letters(page.text)].sort(), `page ${k + 5}: its sentences, alone`);
    for (const r of story.filter((r) => r.text !== '')) assert.match(r.face, /^DevanagariSangamMN/, `the story in the Hindi reading face: ${r.face}`);
  });
  const devanagari = runs.filter((r) => /\p{Script=Devanagari}/u.test(r.text));
  assert.ok(devanagari.length > 60);
  for (const run of devanagari) assert.match(run.face, /^(KohinoorDevanagari|DevanagariSangamMN)/, `"${run.text.slice(0, 20)}" is in a Hindi face: ${run.face}`);
  // Let's talk and play after the last part, the key after it, the back cover last.
  // A Devanagari heading comes as a run a cluster: the page whose 30 pt runs, joined, are its words.
  const headingPage = (words: string) => [...new Set(runs.map((r) => r.page))].filter((n) => bare(runs.filter((r) => r.page === n && r.size === 30).map((r) => r.text).join('')) === bare(words));
  const [ltp] = headingPage(t('picture.letsTalkAndPlay', 'hi'));
  const [key] = headingPage(t('book.answerKey', 'hi'));
  assert.ok(ltp > 13 && key > ltp && key < hi.pages, `${ltp}, ${key}, ${hi.pages}`);
});

test('real engine, AC5: no Devanagari is letter-spaced: the Hindi running head is narrower than the same head spaced as English\'s is', onHindi, async () => {
  const content = pictureSample('hi');
  const engineReady = await (engine ??= checkEngine(settings));
  const input = compose(book(content), 'screen');
  const spaced = structuredClone(input);
  spaced.styles.runningHead.trackingEm = 0.04;
  const limit = { signal: AbortSignal.timeout(BOUND), ms: BOUND };
  const head = async (i: typeof input) => textRuns((await makePdf(engineReady, i, limit)).bytes).runs.filter((r) => r.page === 6 && r.size === 12 && fromTop(r) < inch(0.75));
  const [plain, wide] = [await head(input), await head(spaced)];
  assert.equal(plain.map((r) => r.text).join('').replace(/\s+/g, ''), content.cover.title.replace(/\s+/g, ''), 'a left-hand page\'s head names the book');
  const extent = (runs: TextRun[]) => Math.max(...runs.map((r) => r.x)) - Math.min(...runs.map((r) => r.x));
  assert.ok(extent(plain) < extent(wide) - 0.5, `unspaced ${extent(plain).toFixed(2)} mm, spaced ${extent(wide).toFixed(2)} mm`);
});

test('real engine, AC2: a back cover description too long for its card is clipped and reported against the back cover', onEnglish, async () => {
  const content = pictureSample('en');
  const long = structuredClone(content);
  long.backCover.description = Array(4).fill('Pip the little fox found a big red kite, and the wind took it far away over the hills, the pond and the old oak tree where Owl lives with all her friends.');
  long.backCover.description[3] += ' ' + long.backCover.description[3] + ' ' + long.backCover.description[3];
  const over = await (await realRender())(book(long), 'screen', { costRef });
  assert.equal(over.pages, 25);
  assert.deepEqual(over.overflows.map((o) => o.partRef), [{ kind: 'back-cover' }], JSON.stringify(over.overflows));
  // The card ends at the higher of the barcode area's top (feature-05 D1) and `--sp-3` above the author's pill: here the barcode's, 8.5 in
  // less its 0.25 in inset and 1.2 in height; the text box is that less the card's `--m-cover` top and its `--sp-4` padding above and below.
  const frame = compose(book(long), 'screen').page.picture!;
  const box = PAGE - frame.barcodeInsetMm - frame.barcodeHeightMm - frame.coverInsetMm - 2 * inch(0.4);
  assert.ok(Math.abs(over.overflows[0].boxPt - box * PT) < 0.5, `the card stops at the barcode area: ${over.overflows[0].boxPt} pt, ${(box * PT).toFixed(2)} pt`);
});
