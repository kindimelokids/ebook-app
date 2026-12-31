// p6-f05-07-lay-out-picture-book, written first. `render` draws a children's picture book's screen PDF in the picture-book theme on
// 8.5 x 8.5 in, in the arrangement of the approved sample (design/book-themes/picture-book/sample-screen.pdf and its STYLE.md): the
// shared front pages, each part from a new page with its title on a tab over its first picture, a page a picture and its sentences in a
// fixed text box, "Let's talk and play" once after the last part, the answer key, the back cover.
// The tests need Typst 0.15.1 and the picture theme's font files (Arial Rounded Bold, Chalkboard SE, Avenir Next; Kohinoor Devanagari
// and Devanagari Sangam MN for Hindi) in RENDER_FONT_DIR, and say why they skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose } from '../src/modules/layout/index.ts';
import { makePdf } from '../src/modules/render/adapters/typst/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t } from '../src/modules/languages/index.ts';
import type { CostRef } from '../src/modules/metering/index.ts';
import { PICTURE_CREATED_AT, pictureAssets, pictureSample, withDisclaimer, withExtras, withPageText } from './helpers/picture-book.ts';
import { find, latin1, objectText, pageCount, pageObjects, PT, textRuns, type TextRun } from './helpers/pdf-runs.ts';

type Json = Record<string, any>;

const costRef: CostRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };
const book = (content: Json) => content as BookContent;
const inch = (n: number) => n * 25.4;
const pt = (n: number) => n / PT;
const PAGE = inch(8.5);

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
    assert.equal(runs.filter((r) => r.size === 18 && r.text === tab).length, 1, 'the tab only on the part\'s first page');
    assert.equal(contentsPage(runs, 4, part.title), starts[p], 'the contents give the part its page');
    part.pages.forEach((page: Json, q: number) => {
      const n = starts[p] + q;
      const first = find(runs, page.text);
      assert.deepEqual([first.page, first.size, CHALKBOARD.test(first.face)], [n, 24, true], `page ${n}'s sentences, in ${first.face}`);
      // Under the picture: the frame, 0.96 in to 5.56 in from the top, then `--sp-3`; the text's first line starts 5.8 in down.
      assert.ok(fromTop(first) > inch(5.8) && fromTop(first) < inch(5.8) + pt(24 * 1.42), `page ${n}: the text under the picture, ${(fromTop(first) / 25.4).toFixed(2)} in down`);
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
});
