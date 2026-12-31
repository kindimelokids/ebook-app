// p6-f05-06-lay-out-how-to-book, written first. `render` draws a how-to / guide's screen PDF in the how-to theme on 6 x 9 in, in the
// arrangement of the approved sample (design/book-themes/how-to-guide/sample-screen.pdf and its style-spec.md): the shared front pages,
// each chapter from a new page under its band with its five parts and numbered steps, a step's picture and caption only when it has
// one, its extras, the answer key, the back cover.
// The tests need Typst 0.15.1 and the how-to theme's font files (Avenir Next, Charter; Kohinoor Devanagari and Devanagari Sangam MN
// for Hindi) in RENDER_FONT_DIR, and say why they skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import sharp from 'sharp';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose } from '../src/modules/layout/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import type { CostRef } from '../src/modules/metering/index.ts';
import { HOWTO_CREATED_AT, howToSample, withDisclaimer, withoutFigure, withoutFigures } from './helpers/how-to-book.ts';
import { find, latin1, objectText, pageCount, pageObjects, PT, textRuns, type TextRun } from './helpers/pdf-runs.ts';

type Json = Record<string, any>;

const costRef: CostRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };
const book = (content: Json) => content as BookContent;
const inch = (n: number) => n * 25.4;
const pt = (n: number) => n / PT;

const settings = settingsFromEnv(process.env);
const absent = settings.binaryPath && settings.fontDir && existsSync(settings.binaryPath) ? false : 'needs the real Typst 0.15.1 and the theme fonts: set RENDER_TYPST_PATH and RENDER_FONT_DIR';
const lacking = (lang: 'en' | 'hi') => (absent ? [] : compose(book(howToSample(lang)), 'screen').fonts.filter((f) => !existsSync(join(settings.fontDir!, basename(f.path)))).map((f) => basename(f.path)));
const skipFor = (lang: 'en' | 'hi') => absent || (lacking(lang).length > 0 && `needs the how-to theme's ${lang} font files in RENDER_FONT_DIR: ${lacking(lang).join(', ')}`);
const BOUND = 180_000;
const onEnglish = { skip: skipFor('en'), timeout: BOUND };
const onHindi = { skip: skipFor('en') || skipFor('hi'), timeout: BOUND };

let engine: Promise<Engine> | null = null;
const realRender = async () => createRender({ engine: await (engine ??= checkEngine(settings)), inTx: () => false, record: async () => {} });

/** A run's place in reading order: its page, then from the top down. */
const order = (r: TextRun) => r.page * 1000 - r.y;
const upper = (text: string, lang: string) => text.toLocaleUpperCase(lang);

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
  const assets = [content.cover.image.asset, ...content.body.chapters.flatMap((c: Json) => c.steps.filter((s: Json) => s.figure).map((s: Json) => s.figure.image.asset))];
  return new Map(assets.map((a: string) => [a, jpeg]));
};

/** Each page is 6 x 9 in (feature-05 AC24), and draws text: no page is blank (AC2). */
function sixByNine(bytes: Uint8Array, runs: TextRun[]) {
  const pdf = latin1(bytes);
  pageObjects(pdf).forEach((kid, k) => {
    const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(objectText(pdf, kid))!.slice(1).map(Number);
    assert.ok(Math.abs(box[2] / PT - inch(6)) < 0.1 && Math.abs(box[3] / PT - inch(9)) < 0.1, `page ${k + 1} is 6 x 9 in: ${box}`);
    assert.ok(runs.some((r) => r.page === k + 1 && r.text !== ''), `page ${k + 1} draws something`);
  });
}

test('real engine, AC1, AC2: the English how-to is the approved sample\'s 25 pages, each chapter from a new page, its parts and extras in order, the key, the back cover', onEnglish, async () => {
  const content = howToSample('en');
  assert.deepEqual(validate(content, HOWTO_CREATED_AT), { valid: true });
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  assert.equal(result.pages, pageCount(result.bytes));
  assert.deepEqual(result.overflows, []);
  assert.equal(result.pages, 25, 'the approved sample\'s 25 pages (style-spec §Page order of the sample)');
  sixByNine(result.bytes, runs);

  // The front pages: cover 1, title page 2, copyright 3, contents 4 (no disclaimer: the sample's topic needs none).
  assert.equal(runs.find((r) => r.text === content.cover.title && r.size === 40)!.page, 1);
  assert.equal(runs.filter((r) => r.text === content.cover.title && r.size === 40)[1].page, 2, 'the title page');
  assert.equal(find(runs, t('book.copyright', 'en', { year: 2026, author: content.cover.author })).page, 3);
  assert.equal(find(runs, t('book.contents', 'en')).page, 4);

  // Each chapter starts on the page the sample starts it on, under its band: its numeral (44 pt) and title (26 pt).
  const starts = [5, 11, 17];
  content.body.chapters.forEach((chapter: Json, i: number) => {
    const title = runs.find((r) => r.text !== '' && r.size === 26 && chapter.title.startsWith(r.text))!;
    assert.equal(title.page, starts[i], `chapter ${i + 1} starts on page ${starts[i]}`);
    assert.ok(runs.some((r) => r.page === starts[i] && r.size === 44 && r.text === String(i + 1)), `chapter ${i + 1}'s numeral`);
    assert.equal(contentsPage(runs, 4, chapter.title), starts[i], 'the contents give the chapter its page');
    // The five parts, each under its heading in capitals, in AC14's order: achieve and need side by side, then the steps, the
    // mistakes and the check; the steps' titles in order between them; then the extras' headings in AC18's order.
    const from = runs.indexOf(title);
    const [achieve, needs, steps, mistakes, check] = (['achieve', 'needs', 'steps', 'mistakes', 'check'] as const).map((k) => find(runs, upper(t(`howto.part.${k}` as Key, 'en'), 'en'), from));
    // Side by side: the achieve heading a box's padding lower than the need heading, in the left column.
    assert.ok(achieve.page === starts[i] && needs.page === starts[i] && Math.abs(achieve.y - needs.y) < pt(12) && achieve.x < needs.x, 'achieve beside need, on the chapter\'s first page');
    const stepTitles = chapter.steps.map((s: Json) => find(runs, s.title, from));
    const inOrder = [needs, steps, ...stepTitles, mistakes, check, ...['tips', 'worksheet'].map((k) => find(runs, t(`book.extras.${k}` as Key, 'en'), from)), find(runs, t('howto.extras.mcqs', 'en'), from), find(runs, t('book.extras.qna', 'en'), from), find(runs, upper(t('book.extras.checklist', 'en'), 'en'), from)];
    inOrder.forEach((r, k) => k > 0 && assert.ok(order(r) > order(inOrder[k - 1]), `"${r.text}" after "${inOrder[k - 1].text}"`));
    // The running heads: an odd page names the chapter, an even page the book, in capitals.
    assert.ok(runs.some((r) => r.page === starts[i] && r.text === upper(chapter.title, 'en') && r.size === 8.5), `page ${starts[i]}'s head names the chapter`);
    assert.ok(runs.some((r) => r.page === starts[i] + 1 && r.text === upper(content.cover.title, 'en') && r.size === 8.5), `page ${starts[i] + 1}'s head names the book`);
  });
  // The answer key on 23, each chapter's answers under its title, then the back cover.
  const key = runs.find((r) => r.text === t('book.answerKey', 'en') && r.size === 26)!;
  assert.equal(key.page, 23);
  assert.equal(contentsPage(runs, 4, t('book.answerKey', 'en')), 23);
  const groups = content.body.chapters.map((c: Json, i: number) => find(runs, t('book.chapter.runningHead', 'en', { n: i + 1, title: c.title }), runs.indexOf(key)));
  groups.forEach((g: TextRun, k: number) => k > 0 && assert.ok(order(g) > order(groups[k - 1])));
  assert.equal(runs.filter((r) => r.text === upper(t('howto.answerKey.mcqs', 'en'), 'en')).length, 3, 'a quiz answers heading a chapter');
  assert.ok(runs.some((r) => r.text === `B. ${content.body.chapters[0].extras.mcqs[0].explanation}`), 'the letter, then the reason');
  assert.ok(runs.some((r) => r.page === 25 && r.text.startsWith(content.backCover.description[0].split(' ').slice(0, 3).join(' '))), 'the back cover is last');
  // Each chapter and the key are bookmarks carrying their words (ADR 0003 Decision 4): a balanced title keeps its text in its heading.
  for (const title of [...content.body.chapters.map((c: Json) => c.title), t('book.answerKey', 'en')]) assert.ok(latin1(result.bytes).includes(`/Title(${title})`), `a bookmark for "${title}"`);
  // The back cover in the how-to's arrangement (`.back`), not the other types': its text inside the 0.5 in cover safe margin, the
  // author right after the description, high on the page, not at its foot (round 1, Low 5).
  const back = runs.filter((r) => r.page === 25 && r.text !== '');
  assert.ok(Math.abs(Math.min(...back.map((r) => r.x)) - inch(0.5)) < 0.5, `the back cover's text starts 0.5 in from the edge: ${Math.min(...back.map((r) => r.x))} mm`);
  const author = back.reduce((low, r) => (r.y < low.y ? r : low));
  assert.equal(author.text, upper(content.cover.author, 'en'), 'the author is the last line');
  assert.ok(author.y > inch(9) / 2, `the author follows the description, in the page's upper half: ${author.y} mm from the foot`);
});

test('real engine, round 1 Medium 3: a chapter title holds two lines of the band; one too long for two is clipped to them and reported; the page count is unchanged', onEnglish, async () => {
  const render = await realRender();
  const content = howToSample('en');
  const fits = await render(book(content), 'screen', { costRef });
  const long = structuredClone(content);
  long.body.chapters[0].title = 'Take the wheel off the frame, the chain and the brakes without bending anything';
  assert.deepEqual(validate(long, HOWTO_CREATED_AT), { valid: true });
  const over = await render(book(long), 'screen', { costRef });
  assert.equal(over.pages, fits.pages, 'the page count is unchanged');
  assert.equal(over.overflows.length, 1, JSON.stringify(over.overflows));
  assert.deepEqual(over.overflows[0].partRef, { kind: 'howto-chapter', chapter: 0 }, 'the chapter whose band it is, counted from 0');
  const style = compose(book(long), 'screen').styles.chapterTitle;
  const twoLines = 2 * style.sizePt * style.lineHeight;
  assert.ok(Math.abs(over.overflows[0].boxPt - twoLines) < 0.01 && over.overflows[0].neededPt > twoLines, JSON.stringify(over.overflows[0]));
  // Clipped: the title's words are drawn inside a clip no taller than its two lines.
  const words = textRuns(over.bytes).runs.filter((r) => r.size === 26 && r.text !== '' && long.body.chapters[0].title.includes(r.text));
  assert.ok(words.length > 0);
  for (const r of words) assert.ok(r.clip && r.clip.top - r.clip.bottom <= pt(twoLines) + 0.1, `"${r.text}" is clipped to two lines`);
});

test('real engine, AC1: with the disclaimer page it is its own page after the copyright page, in the theme\'s styles; the rest moves a page on', onEnglish, async () => {
  const content = withDisclaimer(howToSample('en'));
  const result = await (await realRender())(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  assert.deepEqual(result.overflows, []);
  assert.equal(result.pages, 26);
  sixByNine(result.bytes, runs);
  const [wording] = content.disclaimerPage.wordings;
  const heading = find(runs, wording.heading);
  assert.deepEqual([heading.page, heading.size, heading.face], [4, 26, 'AvenirNext-Heavy']);
  assert.deepEqual([find(runs, wording.paragraphs[0]).page, find(runs, wording.paragraphs[0]).face], [4, 'Charter-Roman']);
  assert.equal(find(runs, t('book.contents', 'en')).page, 5);
  assert.equal(runs.find((r) => r.size === 26 && r.text !== '' && content.body.chapters[0].title.startsWith(r.text))!.page, 6);
});

test('real engine, AC3: a step with no picture leaves no gap: the next step moves up by the frame, and nothing after it moves down', onEnglish, async () => {
  const content = howToSample('en');
  const render = await realRender();
  const full = await render(book(content), 'screen', { costRef });
  const gap = await render(book(withoutFigure(content, 0, 0)), 'screen', { costRef });
  const [a, b] = [textRuns(full.bytes).runs, textRuns(gap.bytes).runs];
  assert.deepEqual(gap.overflows, []);
  // The picture of step 1 and its caption are gone; step 2 moves up by the frame's height and the space above it (`--sp-3`).
  const caption = content.body.chapters[0].steps[0].figure.caption;
  const drawn = (runs: TextRun[], text: string) => runs.some((r) => r.text !== '' && (r.text === text || text.startsWith(r.text + ' ')));
  assert.ok(drawn(a, caption) && !drawn(b, caption));
  const step2 = content.body.chapters[0].steps[1].title;
  const [before, after] = [find(a, step2), find(b, step2)];
  assert.equal(after.page, before.page);
  assert.ok(Math.abs(after.y - before.y - (inch(1.125) + pt(6))) < 0.3, `step 2 moved up ${(after.y - before.y).toFixed(2)} mm`);
  // On that page and every page after it, every step, part and extra is where it was or earlier: the text closes up (AC22).
  const marks = content.body.chapters.flatMap((c: Json) => [...c.steps.map((s: Json) => s.title), upper(t('howto.part.mistakes', 'en'), 'en'), upper(t('howto.part.check', 'en'), 'en')]);
  for (const text of marks) assert.ok(order(find(b, text)) <= order(find(a, text)) + 0.01, `"${text}" is not moved down`);
  assert.ok(order(find(b, content.body.chapters[0].steps[2].title)) < order(find(a, content.body.chapters[0].steps[2].title)), 'step 3 moves up too');

  // No step with a picture: no frame and no caption anywhere, every page still drawn, no more pages than with them.
  const none = await render(book(withoutFigures(content)), 'screen', { costRef });
  const c = textRuns(none.bytes).runs;
  assert.ok(none.pages <= full.pages, `${none.pages} pages`);
  sixByNine(none.bytes, c);
  assert.ok(!c.some((r) => r.size === 8.5 && /Italic/.test(r.face)), 'no caption is drawn');
});

test('real engine, AC3, AC23: a filled step picture is drawn in its frame with its caption beside it in the book\'s language; given or not, the same pages', onHindi, async () => {
  const render = await realRender();
  for (const lang of ['en', 'hi'] as const) {
    const content = howToSample(lang);
    const without = await render(book(content), 'screen', { costRef });
    const given = await render(book(content), 'screen', { costRef, pictures: await pictures(content) });
    assert.equal(given.pages, without.pages, `${lang}: a picture fills its frame; the pages do not change`);
    assert.deepEqual(textRuns(without.bytes).images, [], `${lang}: no picture until one is given`);
    const figures = content.body.chapters.flatMap((ch: Json) => ch.steps.filter((s: Json) => s.figure));
    assert.equal(textRuns(given.bytes).images.length, 1 + figures.length, `${lang}: the cover and one picture a filled step`);
    const { runs } = textRuns(given.bytes);
    if (lang === 'en') {
      for (const step of figures) {
        const caption = find(runs, step.figure.caption);
        const title = find(runs, step.title);
        assert.equal(caption.page, title.page, 'the caption is on its step\'s page');
        assert.ok(caption.y < title.y, 'under the step\'s title');
        assert.deepEqual([caption.face, caption.size], ['Charter-Italic', 8.5]);
        // Beside the frame: the frame is `--frame-step-w` wide, after the badge's column and its gap.
        const left = Math.min(...runs.filter((r) => r.page === caption.page && r.size === 10.5).map((r) => r.x));
        assert.ok(caption.x > left + inch(1.5), `"${caption.text}" is to the right of its frame`);
      }
    } else {
      // A Devanagari caption is upright, in a Hindi face (indian-languages tokens §Hindi, `.cap`).
      const small = runs.filter((r) => r.size === 8.5 && /\p{Script=Devanagari}/u.test(r.text));
      assert.ok(small.length > 10);
      for (const r of small) assert.match(r.face, /^(KohinoorDevanagari|DevanagariSangamMN)(?!.*Italic)/, `"${r.text.slice(0, 12)}" in ${r.face}`);
    }
  }
});

test('real engine, AC1, AC5: the Hindi how-to: Hindi faces, /Lang hi, each chapter from a new page, no overflow; English embeds Avenir Next Heavy; twice, the same pages', onHindi, async () => {
  const render = await realRender();
  const en = await render(book(howToSample('en')), 'screen', { costRef });
  const enRuns = textRuns(en.bytes).runs;
  const chapterTitle = howToSample('en').body.chapters[0].title;
  assert.equal(enRuns.find((r) => r.size === 26 && chapterTitle.startsWith(r.text) && r.text !== '')!.face, 'AvenirNext-Heavy', 'the chapter title at the theme\'s heavy weight');
  assert.equal(find(enRuns, upper(t('howto.part.steps', 'en'), 'en')).face, 'AvenirNext-Heavy', 'a part heading too');
  assert.equal(find(enRuns, howToSample('en').body.chapters[0].steps[0].text[0]).face, 'Charter-Roman');
  assert.match(latin1(en.bytes), /\/BaseFont\s*\/[A-Z]{6}\+AvenirNext-Heavy/);
  assert.match(latin1(en.bytes), /\/Lang\s*\(en\)/);
  assert.equal((await render(book(howToSample('en')), 'screen', { costRef })).pages, en.pages, 'the same content twice, the same page count');

  const content = howToSample('hi');
  const hi = await render(book(content), 'screen', { costRef });
  const runs = textRuns(hi.bytes).runs;
  assert.match(latin1(hi.bytes), /\/Lang\s*\(hi\)/);
  assert.deepEqual(hi.overflows, [], 'the Hindi fixture fits');
  sixByNine(hi.bytes, runs);
  assert.equal((await render(book(content), 'screen', { costRef })).pages, hi.pages, 'the same content twice, the same page count');
  // Each chapter's band (its 44 pt numeral) is on a page of its own, after the contents, and the 26 pt title beside it is Hindi.
  const numerals = runs.filter((r) => r.size === 44);
  assert.deepEqual(numerals.map((r) => r.text), content.body.chapters.map((_: Json, i: number) => String(i + 1)));
  assert.equal(new Set(numerals.map((r) => r.page)).size, numerals.length);
  for (const n of numerals) {
    const title = runs.filter((r) => r.page === n.page && r.size === 26 && r.text !== '');
    assert.ok(title.length > 0 && title.every((r) => /^KohinoorDevanagari-/.test(r.face)), `page ${n.page}: the title in the Hindi heading face`);
  }
  const devanagari = runs.filter((r) => /\p{Script=Devanagari}/u.test(r.text));
  assert.ok(devanagari.length > 100);
  for (const run of devanagari) assert.match(run.face, /^(KohinoorDevanagari|DevanagariSangamMN)/, `"${run.text.slice(0, 20)}" is in a Hindi face: ${run.face}`);
  // The answer key comes after the last chapter, before the back cover.
  const key = runs.filter((r) => r.size === 26 && r.page < hi.pages && /\p{Script=Devanagari}/u.test(r.text)).at(-1)!;
  assert.ok(key.page > numerals.at(-1)!.page && key.page < hi.pages);
});
