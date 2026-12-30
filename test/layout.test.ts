import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import * as layout from '../src/modules/layout/index.ts';
import { imagePlaces, type Format, type RenderInput } from '../src/modules/layout/index.ts';
import type { BookContent } from '../src/modules/book-model/index.ts';
import { t } from '../src/modules/languages/index.ts';
import { sampleContent } from './helpers/course-book.ts';

type Json = Record<string, any>;

/** The tests change the sample content freely, as plain JSON. */
const compose = (content: Json, format: Format, pictures?: ReadonlyMap<string, Uint8Array>) => layout.compose(content as BookContent, format, pictures);

/** Every object in `node` (the node itself included) that has the property `key`. */
function every(node: unknown, key: string, found: Json[] = []): Json[] {
  if (Array.isArray(node)) node.forEach((item) => every(item, key, found));
  else if (node !== null && typeof node === 'object') {
    if (key in node) found.push(node as Json);
    for (const value of Object.values(node)) every(value, key, found);
  }
  return found;
}

/** The text runs of an input: every object with `text`, `style`, `lang` and `dir`. */
const runsOf = (node: unknown) => every(node, 'style').filter((r) => 'text' in r && 'lang' in r);
const imagesOf = (node: unknown) => every(node, 'placeRef');
const partsOf = (input: RenderInput, kind: string) => input.parts.filter((p) => p.kind === kind) as Json[];

test('AC1: compose gives every part of a Course book in feature-05 order, the chapters in theirs', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  const chapters = content.body.chapters.length;
  assert.deepEqual(
    input.parts.map((p) => p.kind),
    ['cover', 'title-page', 'copyright', 'contents', ...Array(chapters).fill('chapter'), 'answer-key', 'back-cover'],
  );
  for (const [i, chapter] of partsOf(input, 'chapter').entries()) {
    const source = content.body.chapters[i];
    assert.equal(chapter.number, i + 1);
    assert.equal(chapter.title.text, source.title);
    assert.equal(chapter.intro.text, source.intro);
    assert.equal(chapter.image.asset, source.openerImage.asset);
    assert.deepEqual(chapter.sections.map((s: Json) => s.number), source.sections.map((_: unknown, j: number) => `${i + 1}.${j + 1}`));
    assert.deepEqual(chapter.sections.map((s: Json) => s.heading.text), source.sections.map((s: Json) => s.heading));
    assert.deepEqual(chapter.summary.paragraphs.map((r: Json) => r.text), source.summary);
    assert.deepEqual(chapter.extras.map((e: Json) => e.kind), ['tips', 'worksheet', 'mcqs', 'qna', 'checklist']);
  }
});

test('AC1: the cover, title page, copyright page and back cover carry the book\'s own fields, and no page number', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  const [cover] = partsOf(input, 'cover');
  const [title] = partsOf(input, 'title-page');
  const [copyright] = partsOf(input, 'copyright');
  const [back] = partsOf(input, 'back-cover');
  for (const part of [cover, title]) {
    assert.equal(part.title.text, content.cover.title);
    assert.equal(part.subtitle.text, content.cover.subtitle);
    assert.equal(part.author.text, content.cover.author);
  }
  assert.equal(copyright.line.text, `© ${content.copyrightPage.year} ${content.cover.author}`);
  assert.equal(copyright.title.text, content.cover.title);
  assert.equal(back.title.text, content.cover.title);
  assert.deepEqual(back.description.map((r: Json) => r.text), content.backCover.description);
  assert.equal(back.author.text, content.cover.author);
  for (const kind of ['cover', 'title-page', 'copyright', 'contents', 'back-cover']) assert.equal(partsOf(input, kind)[0].folio, false, kind);
  for (const kind of ['chapter', 'answer-key']) for (const part of partsOf(input, kind)) assert.equal(part.folio, true, kind);
});

test('AC1: a book with no subtitle has none on its cover or title page', () => {
  const content = sampleContent('en');
  delete content.cover.subtitle;
  const input = compose(content, 'screen');
  assert.equal(partsOf(input, 'cover')[0].subtitle, null);
  assert.equal(partsOf(input, 'title-page')[0].subtitle, null);
});

test('AC1: the contents list every chapter, its sections and the answer key, each pointing at a part that is there', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  const [contents] = partsOf(input, 'contents');
  const ids = new Set(every(input.parts, 'id').map((p) => p.id));
  const expected: string[] = [];
  for (const chapter of content.body.chapters) {
    expected.push(chapter.title);
    for (const section of chapter.sections) expected.push(section.heading);
  }
  expected.push(t('book.answerKey', 'en'));
  assert.deepEqual(contents.entries.map((e: Json) => e.text.text), expected);
  for (const entry of contents.entries) assert.ok(ids.has(entry.target), `no part ${entry.target}`);
  assert.deepEqual(new Set(contents.entries.map((e: Json) => e.level)), new Set(['chapter', 'section', 'answer-key']));
});

test('AC1: no answer is printed with its question; every answer is in the answer key, under its chapter\'s title', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  const chapters = partsOf(input, 'chapter');
  for (const [i, chapter] of chapters.entries()) {
    const extras = content.body.chapters[i].extras;
    const shown = JSON.stringify(chapter);
    for (const q of extras.qna) assert.ok(!shown.includes(JSON.stringify(q.modelAnswer)), 'a model answer is printed in its chapter');
    for (const mcq of chapter.extras.find((e: Json) => e.kind === 'mcqs').questions) assert.ok(!('answer' in mcq));
  }
  const [key] = partsOf(input, 'answer-key');
  assert.equal(key.title.text, t('book.answerKey', 'en'));
  content.body.chapters.forEach((source: Json, i: number) => {
    const group = key.chapters[i];
    assert.equal(group.title.text, `Chapter ${i + 1}: ${source.title}`);
    assert.deepEqual(
      group.mcqs.map((m: Json) => m.answer?.text ?? null),
      source.extras.mcqs.map((m: Json) => (m.answer === null ? null : ['A', 'B', 'C', 'D'][m.answer])),
    );
    assert.deepEqual(group.mcqs.map((m: Json) => m.explanation?.text ?? null), source.extras.mcqs.map((m: Json) => m.explanation ?? null));
    assert.deepEqual(group.qna.map((q: Json) => q.modelAnswer.text), source.extras.qna.map((q: Json) => q.modelAnswer));
  });
});

test('AC1: extras come only as ordered, in AC18 order; with no MCQs and no QnA there is no answer key, and none in the contents', () => {
  const content = sampleContent('en');
  for (const chapter of content.body.chapters) {
    delete chapter.extras.mcqs;
    delete chapter.extras.qna;
    delete chapter.extras.tips;
  }
  const input = compose(content, 'screen');
  for (const chapter of partsOf(input, 'chapter')) assert.deepEqual(chapter.extras.map((e: Json) => e.kind), ['worksheet', 'checklist']);
  assert.equal(partsOf(input, 'answer-key').length, 0);
  assert.ok(partsOf(input, 'contents')[0].entries.every((e: Json) => e.level !== 'answer-key'));

  const qnaOnly = sampleContent('en');
  for (const chapter of qnaOnly.body.chapters) delete chapter.extras.mcqs;
  assert.equal(partsOf(compose(qnaOnly, 'screen'), 'answer-key').length, 1);
});

test('AC1: theme values are resolved, fonts are files by path, and no engine string, type or file name is in the input', () => {
  const input = compose(sampleContent('en'), 'screen');
  assert.deepEqual(input.page, {
    widthMm: 210, heightMm: 297, bleedMm: 0,
    margins: { topMm: 22, bottomMm: 24, innerMm: 20, outerMm: 15 },
    headFromEdgeMm: 13.5,
    columns: { mainMm: 118, sideMm: 50, gapMm: 7 },
  });
  for (const run of runsOf(input.parts)) assert.ok(run.style in input.styles, `style ${run.style} is not resolved`);
  for (const style of Object.values(input.styles)) {
    assert.equal(typeof style.sizePt, 'number');
    assert.ok(style.family.length > 0);
    for (const family of style.family) assert.ok(input.fonts.some((f) => f.family === family), `no font file for ${family}`);
  }
  for (const font of input.fonts) assert.ok(isAbsolute(font.path) && /\.(ttf|otf|ttc)$/.test(font.path), font.path);
  const text = JSON.stringify(input);
  assert.doesNotMatch(text, /typst|\.typ"|#set |#let /i);
});

test('AC2: an English and a Hindi book carry their language and direction at book level and on every run', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = compose(sampleContent(lang), 'screen');
    assert.deepEqual(input.language, { code: lang, dir: 'ltr' });
    const runs = runsOf(input.parts);
    assert.ok(runs.length > 50);
    for (const run of runs) assert.deepEqual([run.lang, run.dir], [lang, 'ltr'], JSON.stringify(run));
  }
});

test('AC2: the fixed words come from languages, in the book\'s language', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = sampleContent(lang);
    const input = compose(content, 'screen');
    const [contents] = partsOf(input, 'contents');
    const [chapter] = partsOf(input, 'chapter');
    const [key] = partsOf(input, 'answer-key');
    const [copyright] = partsOf(input, 'copyright');
    assert.equal(contents.title.text, t('book.contents', lang));
    assert.equal(chapter.kicker.text, t('book.chapter', lang, { n: 1 }));
    assert.equal(key.title.text, t('book.answerKey', lang));
    assert.equal(copyright.line.text, t('book.copyright', lang, { year: content.copyrightPage.year, author: content.cover.author }));
    assert.equal(chapter.summary.label.text, t('book.summary', lang));
    assert.equal(chapter.extras[0].heading.text, t('book.extras.tips', lang));
  }
  const hi = compose(sampleContent('hi'), 'screen');
  assert.equal(partsOf(hi, 'contents')[0].title.text, 'विषय-सूची');
  assert.equal(partsOf(hi, 'chapter')[0].kicker.text, 'अध्याय 1');
  assert.equal(partsOf(hi, 'answer-key')[0].title.text, 'उत्तर-कुंजी');
});

test('AC2: Hindi is set in the faces the Indian-language tokens name; English in the course theme\'s', () => {
  const en = compose(sampleContent('en'), 'screen');
  const hi = compose(sampleContent('hi'), 'screen');
  assert.equal(en.styles.body.family[0], 'Charter');
  assert.equal(en.styles.sectionHeading.family[0], 'Avenir Next');
  assert.deepEqual([...hi.styles.body.family], ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Charter']);
  assert.deepEqual([...hi.styles.sectionHeading.family], ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next']);
  assert.equal(en.styles.caption.italic, true);
  assert.equal(hi.styles.caption.italic, false, 'Devanagari has no italic');
  for (const family of ['Devanagari Sangam MN', 'Kohinoor Devanagari']) assert.ok(hi.fonts.some((f) => f.family === family));
  assert.ok(!en.fonts.some((f) => f.family === 'Kohinoor Devanagari'));
  assert.deepEqual(en.styles.body.sizePt, hi.styles.body.sizePt, 'the type scale is unchanged');
});

test('AC3: imagePlaces lists the Course template\'s places with their pixel size at 300 ppi', () => {
  assert.deepEqual(imagePlaces('course', 'screen'), [
    { placeRef: 'cover', widthPx: 1890, heightPx: 1417 },
    { placeRef: 'chapter-opener', widthPx: 2067, heightPx: 1240 },
    { placeRef: 'section-figure', widthPx: 1394, heightPx: 661 },
  ]);
});

test('AC3: every picture of the content is in a place the Course template gives it, at that place\'s size; an empty place closes up', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  const places = new Map(imagePlaces('course', 'screen').map((p) => [p.placeRef, p]));
  const images = imagesOf(input.parts);
  const assets: string[] = [content.cover.image.asset];
  for (const chapter of content.body.chapters) {
    assets.push(chapter.openerImage.asset);
    for (const section of chapter.sections) if (section.figure) assets.push(section.figure.image.asset);
  }
  assert.deepEqual(images.map((i) => i.asset), assets);
  for (const image of images) {
    const place = places.get(image.placeRef);
    assert.ok(place, `${image.placeRef} is not a Course place`);
    assert.deepEqual([image.widthPx, image.heightPx], [place.widthPx, place.heightPx]);
  }
  assert.equal(partsOf(input, 'cover')[0].image.placeRef, 'cover');
  const chapter = partsOf(input, 'chapter')[0];
  assert.equal(chapter.image.placeRef, 'chapter-opener');
  content.body.chapters[0].sections.forEach((section: Json, j: number) => {
    if (section.figure) {
      assert.equal(chapter.sections[j].figure.image.placeRef, 'section-figure');
      assert.equal(chapter.sections[j].figure.caption.text, section.figure.caption);
    } else assert.equal(chapter.sections[j].figure, null);
  });
});

test('AC3: a picture given as bytes is carried in its place; one not given yet is an empty frame of its size', () => {
  const content = sampleContent('en');
  const bytes = new Uint8Array([1, 2, 3]);
  const input = compose(content, 'screen', new Map([[content.cover.image.asset, bytes]]));
  assert.deepEqual(partsOf(input, 'cover')[0].image.bytes, bytes);
  const opener = partsOf(input, 'chapter')[0].image;
  assert.equal(opener.bytes, null);
  assert.deepEqual([opener.widthMm, opener.heightMm], [175, 105]);
});

test('AC4: every text style of 24 pt or below is 100% black ink, or white reversed out of a coloured ground', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = compose(sampleContent(lang), 'screen');
    for (const [name, style] of Object.entries(input.styles)) {
      if (style.sizePt > 24) continue;
      const ink = style.colour.rgb === '#000000' && style.colour.cmyk.join() === '0,0,0,100';
      const reversed = style.colour.rgb === '#FFFFFF' && style.reversedOn !== undefined && style.reversedOn.rgb !== '#FFFFFF';
      assert.ok(ink || reversed, `${lang} ${name} at ${style.sizePt} pt is ${style.colour.rgb}`);
    }
    assert.ok(Object.values(input.styles).some((s) => s.sizePt <= 24 && s.colour.rgb === '#000000'));
  }
});

test('AC4: each colour of the theme carries an RGB and a CMYK value', () => {
  const input = compose(sampleContent('en'), 'screen');
  const colours = [...Object.values(input.colours), ...Object.values(input.styles).flatMap((s) => [s.colour, s.reversedOn ?? s.colour])];
  assert.ok(Object.keys(input.colours).length >= 8);
  for (const colour of colours) {
    assert.match(colour.rgb, /^#[0-9A-F]{6}$/);
    assert.equal(colour.cmyk.length, 4);
    for (const v of colour.cmyk) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100, String(v));
  }
  assert.deepEqual([...input.colours.ink.cmyk], [0, 0, 0, 100]);
});

test('AC5: a fixed word with no wording in the book\'s language fails naming the key; it never falls back to English', () => {
  const content = sampleContent('hi');
  content.profile.language = { code: 'mr', script: 'Deva', direction: 'ltr' };
  assert.throws(() => compose(content, 'screen'), (e: Error) => /"book\.[\w.]+"/.test(e.message) && /"mr"/.test(e.message));
});

test('compose refuses what this template does not lay out yet, saying what', () => {
  const content = sampleContent('en');
  assert.throws(() => compose(content, 'print-interior' as never), /print-interior/);
  assert.throws(() => imagePlaces('course', 'print-interior' as never), /print-interior/);
  assert.throws(() => compose({ ...content, profile: { ...content.profile, type: 'picture-book' } }, 'screen'), /picture-book/);
});

// Round 1 (p6-f03-04 review, Highs 1-2, Mediums 3, 4, 7): what each part holds, and every style as theme.css sets it.

/** Every run in `node` replaced by its text, so a part compares with the content it was made from. */
function plain(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(plain);
  if (node !== null && typeof node === 'object') {
    const o = node as Json;
    if ('text' in o && 'style' in o && 'lang' in o && 'dir' in o) return o.text;
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, plain(v)]));
  }
  return node;
}

/** The English sample with each branch the schema allows in chapter 1: both callout kinds, a tip heading, a choose and a draw
 * item, a table with blank rows, an MCQ explanation, an answer left empty by a user's edit, and a two-option MCQ. */
function richContent(): Json {
  const content = sampleContent('en');
  const chapter = content.body.chapters[0];
  chapter.sections[0].callouts = [{ kind: 'tip', text: 'Set a timer.' }, { kind: 'key-point', text: 'Small beats big.' }];
  const extras = chapter.extras;
  extras.tips[0].heading = 'Start small';
  extras.worksheet.items.push(
    { kind: 'choose', label: 'Which zone first?', options: ['Desk', 'Shelf', 'Drawer'] },
    { kind: 'draw', label: 'Draw your zone' },
  );
  extras.worksheet.items.find((i: Json) => i.kind === 'table').blankRows = 2;
  extras.mcqs[0].explanation = 'Ten minutes is short enough to start today.';
  extras.mcqs[1].answer = null;
  extras.mcqs[2].options = extras.mcqs[2].options.slice(0, 2);
  extras.mcqs[2].answer = 1;
  return content;
}

test('AC1 (round 1 H2): every section keeps its paragraphs, its figure and its callouts, each callout labelled by its own kind', () => {
  const content = richContent();
  const input = compose(content, 'screen');
  partsOf(input, 'chapter').forEach((chapter, i) => {
    assert.deepEqual(plain(chapter.sections.map((s: Json) => ({ paragraphs: s.paragraphs, callouts: s.callouts, caption: s.figure?.caption ?? null }))),
      content.body.chapters[i].sections.map((s: Json) => ({
        paragraphs: s.paragraphs,
        callouts: s.callouts.map((c: Json) => ({ variant: c.kind, label: c.kind === 'tip' ? 'Tip' : 'Key point', text: c.text })),
        caption: s.figure?.caption ?? null,
      })));
  });
  assert.ok(partsOf(input, 'chapter').every((c) => c.sections.every((s: Json) => s.paragraphs.length > 0)));
});

test('AC1 (round 1 H2): every extra keeps all it holds: tips with their headings, worksheet items of each kind, MCQ options labelled A to D, QnA questions, checklist statements', () => {
  const content = richContent();
  const input = compose(content, 'screen');
  partsOf(input, 'chapter').forEach((chapter, i) => {
    const x = content.body.chapters[i].extras;
    assert.deepEqual(plain(chapter.extras), [
      { kind: 'tips', heading: 'Tips', tips: x.tips.map((tip: Json) => ({ heading: tip.heading ?? null, text: tip.text })) },
      {
        kind: 'worksheet', heading: 'Worksheet', title: x.worksheet.title ?? null, instructions: x.worksheet.instructions ?? null,
        items: x.worksheet.items.map((item: Json) => (item.kind === 'table' ? { blankRows: 0, ...item } : item)),
      },
      {
        kind: 'mcqs', heading: 'Quiz: choose one answer',
        questions: x.mcqs.map((m: Json, q: number) => ({ number: q + 1, question: m.question, options: m.options.map((o: string, k: number) => ({ label: 'ABCD'[k], text: o })) })),
      },
      { kind: 'qna', heading: 'Questions and answers', questions: x.qna.map((q: Json, k: number) => ({ number: k + 1, question: q.question })) },
      { kind: 'checklist', heading: 'How much did you learn?', columns: ['I can ...', 'Yes', 'Partly', 'Not yet'], statements: x.checklist },
    ]);
  });
  const first = (partsOf(input, 'chapter')[0].extras as Json[]);
  assert.deepEqual(first[2].questions[2].options.map((o: Json) => o.label.text), ['A', 'B'], 'a two-option MCQ has two labels');
  assert.equal(first[0].tips[0].heading.text, 'Start small');
});

test('AC1 (round 1 H2): the answer key keeps an explanation, leaves an emptied answer empty, and letters a two-option MCQ', () => {
  const content = richContent();
  const [key] = partsOf(compose(content, 'screen'), 'answer-key');
  const [first] = key.chapters;
  assert.deepEqual(plain(first.mcqs.slice(0, 3)), [
    { number: 1, answer: 'ABCD'[content.body.chapters[0].extras.mcqs[0].answer], explanation: 'Ten minutes is short enough to start today.' },
    { number: 2, answer: null, explanation: null },
    { number: 3, answer: 'B', explanation: null },
  ]);
});

test('AC1 (round 1 H1): a chapter opener has its numeral alone and its kicker, each in its own style', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = compose(sampleContent(lang), 'screen');
    partsOf(input, 'chapter').forEach((chapter, i) => {
      assert.deepEqual([chapter.numeral.text, chapter.numeral.style], [String(i + 1), 'chapterNumeral']);
      assert.deepEqual([chapter.kicker.text, chapter.kicker.style], [t('book.chapter', lang, { n: i + 1 }), 'chapterKicker']);
    });
  }
});

test('AC1 (round 1 M7): odd pages head with the chapter, even pages with the book title; the answer key\'s with its title', () => {
  const content = sampleContent('en');
  const input = compose(content, 'screen');
  partsOf(input, 'chapter').forEach((chapter, i) => {
    assert.deepEqual(plain(chapter.runningHead), { odd: `Chapter ${i + 1}: ${content.body.chapters[i].title}`, even: content.cover.title });
  });
  assert.deepEqual(plain(partsOf(input, 'answer-key')[0].runningHead), { odd: 'Answer key', even: 'Answer key' });
});

test('AC1 (round 1 M7): the copyright year is the content\'s, not the clock\'s', () => {
  const content = sampleContent('en');
  content.copyrightPage.year = 2031;
  assert.equal(partsOf(compose(content, 'screen'), 'copyright')[0].line.text, `© 2031 ${content.cover.author}`);
});

/** Each style as course-workbook/theme.css sets it: face, size (pt), line height, weight (Heavy as Avenir Next's 900, ADR 0003 D3), italic, colour, ground. */
const THEME_CSS: Record<string, [face: 'body' | 'head', size: number, lineHeight: number, weight: number, italic: boolean, colour: string, ground: string | null]> = {
  coverTitle: ['head', 44, 1.2, 900, false, '#FFFFFF', '#0B5C63'],
  coverSubtitle: ['head', 17, 1.2, 400, false, '#FFFFFF', '#0B5C63'],
  coverAuthor: ['head', 17, 1.4, 700, false, '#FFFFFF', '#0B5C63'],
  titlePageTitle: ['head', 30, 1.2, 900, false, '#0B5C63', null],
  titlePageSubtitle: ['head', 17, 1.4, 400, false, '#000000', null],
  titlePageAuthor: ['head', 12.5, 1.4, 700, false, '#000000', null],
  copyright: ['head', 10, 1.4, 400, false, '#000000', null],
  contentsTitle: ['head', 17, 1.2, 900, false, '#000000', null],
  contentsChapter: ['head', 14, 1.4, 900, false, '#000000', null],
  contentsSection: ['head', 11, 1.4, 400, false, '#000000', null],
  chapterNumeral: ['head', 96, 1, 900, false, '#0B5C63', null],
  chapterKicker: ['head', 14, 1.4, 900, false, '#000000', null],
  chapterTitle: ['head', 30, 1.2, 900, false, '#0B5C63', null],
  lead: ['body', 12.5, 1.4, 400, false, '#000000', null],
  sectionHeading: ['head', 14, 1.2, 900, false, '#000000', null],
  body: ['body', 11, 1.4, 400, false, '#000000', null],
  caption: ['head', 9, 1.2, 400, true, '#000000', null],
  calloutLabel: ['head', 10, 1.4, 900, false, '#000000', null],
  calloutText: ['head', 10, 1.4, 400, false, '#000000', null],
  summaryLabel: ['head', 14, 1.4, 900, false, '#000000', null],
  extrasHeading: ['head', 17, 1.2, 900, false, '#000000', null],
  question: ['body', 11, 1.4, 700, false, '#000000', null],
  option: ['head', 10, 1.2, 400, false, '#000000', null],
  optionLetter: ['head', 10, 1.2, 700, false, '#000000', null],
  tableText: ['head', 10, 1.4, 400, false, '#000000', null],
  tableHeader: ['head', 10, 1.4, 900, false, '#000000', null],
  fieldLabel: ['head', 10, 1.4, 700, false, '#000000', null],
  checkStatement: ['head', 10, 1.4, 400, false, '#000000', null],
  answerKeyTitle: ['head', 17, 1.2, 900, false, '#000000', null],
  answerKeyHeading: ['head', 11, 1.2, 900, false, '#000000', null],
  answerKey: ['head', 10, 1.4, 400, false, '#000000', null],
  runningHead: ['head', 9, 1, 400, false, '#000000', null],
  folio: ['head', 9, 1, 700, false, '#000000', null],
  backCoverTitle: ['head', 30, 1.2, 900, false, '#FFFFFF', '#0B5C63'],
  backCoverText: ['head', 12.5, 1.4, 400, false, '#FFFFFF', '#0B5C63'],
  backCoverAuthor: ['head', 17, 1.4, 700, false, '#FFFFFF', '#0B5C63'],
};

test('AC1 (round 1 M3, M7): every style is theme.css\'s: face, size, line height, weight, italic, colour and ground', () => {
  const input = compose(sampleContent('en'), 'screen');
  assert.deepEqual(Object.keys(input.styles).sort(), Object.keys(THEME_CSS).sort());
  const faces = { body: 'Charter', head: 'Avenir Next' };
  for (const [name, [face, size, lineHeight, weight, italic, colour, ground]] of Object.entries(THEME_CSS)) {
    const s = input.styles[name as keyof typeof input.styles];
    assert.deepEqual(
      [s.family[0], s.sizePt, s.lineHeight, s.weight, s.italic, s.colour.rgb, s.reversedOn?.rgb ?? null],
      [faces[face], size, lineHeight, weight, italic, colour, ground],
      name,
    );
  }
});

test('AC1 (m2 AC1): each worksheet label, checklist statement, option letter and table header has the style theme.css gives it', () => {
  const input = compose(richContent(), 'screen');
  const styles = (runs: Json[]) => [...new Set(runs.map((r) => r.style))];
  const kinds = new Set<string>();
  let cells = 0;
  for (const chapter of partsOf(input, 'chapter')) {
    const [, worksheet, mcqs, , checklist] = chapter.extras as Json[];
    for (const item of worksheet.items) kinds.add(item.kind);
    // `.field label` (:150): head face, bold. Worksheet fields are write, draw and choose.
    assert.deepEqual(styles(worksheet.items.filter((i: Json) => i.kind !== 'table').map((i: Json) => i.label)), ['fieldLabel']);
    // `th` (:155): Heavy. Both the worksheet's table columns and the checklist's.
    const tables = worksheet.items.filter((i: Json) => i.kind === 'table');
    assert.deepEqual(styles(tables.flatMap((tb: Json) => tb.columns)), ['tableHeader']);
    assert.deepEqual(styles(checklist.columns), ['tableHeader']);
    // The cells of a table stay `tableText` (`td`).
    assert.deepEqual(styles(tables.flatMap((tb: Json) => tb.rows.flat())).filter((x) => x !== 'tableText'), []);
    cells += tables.flatMap((tb: Json) => tb.rows.flat()).length;
    // `.check td.st` (:165): head face, regular.
    assert.deepEqual(styles(checklist.statements), ['checkStatement']);
    // `.opts b` (:158): bold letters; the option text stays regular.
    assert.deepEqual(styles(mcqs.questions.flatMap((q: Json) => q.options.map((o: Json) => o.label))), ['optionLetter']);
    assert.deepEqual(styles(mcqs.questions.flatMap((q: Json) => q.options.map((o: Json) => o.text))), ['option']);
    assert.deepEqual(styles(worksheet.items.filter((i: Json) => i.kind === 'choose').flatMap((i: Json) => i.options)).filter((x) => x !== 'option'), []);
  }
  for (const kind of ['write', 'draw', 'choose', 'table']) assert.ok(kinds.has(kind), `the content has a ${kind} item`);
  assert.ok(cells > 0, 'the content has a table cell');
});

test('AC2 (m2 AC2): each answer-key chapter heading reads "Chapter N: title", in the book\'s language, N the chapter\'s own number', () => {
  for (const [lang, word] of [['en', 'Chapter'], ['hi', 'अध्याय']] as const) {
    const content = sampleContent(lang);
    const [key] = partsOf(compose(content, 'screen'), 'answer-key');
    content.body.chapters.forEach((source: Json, i: number) => {
      assert.equal(key.chapters[i].title.text, `${word} ${i + 1}: ${source.title}`);
      assert.equal(key.chapters[i].title.text, t('book.chapter.runningHead', lang, { n: i + 1, title: source.title }));
      assert.equal(key.chapters[i].title.style, 'answerKeyHeading');
    });
  }
  const content = sampleContent('en');
  delete content.body.chapters[0].extras.mcqs;
  delete content.body.chapters[0].extras.qna;
  const [key] = partsOf(compose(content, 'screen'), 'answer-key');
  assert.deepEqual(key.chapters.map((c: Json) => c.title.text), content.body.chapters.slice(1).map((c: Json, i: number) => `Chapter ${i + 2}: ${c.title}`));
});

test('round 1 M4: a change to one RenderInput reaches no later one', () => {
  const first = compose(sampleContent('en'), 'screen');
  const before = compose(sampleContent('en'), 'screen');
  first.page.margins.topMm = 99;
  first.colours.ink.rgb = '#123456';
  (first.colours.accent.cmyk as unknown as number[])[0] = 1;
  (first.styles.body.family as string[]).push('Nowhere');
  (first.styles.body.colour.cmyk as unknown as number[])[3] = 1;
  (first.spacingMm.steps as number[]).length = 0;
  const after = compose(sampleContent('en'), 'screen');
  for (const key of ['page', 'colours', 'styles', 'fonts', 'spacingMm'] as const) assert.deepEqual(after[key], before[key], key);
});

// p6-f04-02: the disclaimer page (feature-05 AC8; feature-04 AC26), its own page after the copyright page.

/** A wording as the content holds it (book-schema `DisclaimerPage`): a copy of content-policy's text in the book language. */
const WORDINGS: Record<'en' | 'hi', Record<'medical' | 'legal' | 'financial', { heading: string; paragraphs: string[] }>> = {
  en: {
    medical: { heading: 'Medical disclaimer', paragraphs: ['This book is general information. It is not medical advice.', 'If you think you have a medical emergency, call your local emergency number.'] },
    legal: { heading: 'Legal disclaimer', paragraphs: ['This book is general information. It is not legal advice.'] },
    financial: { heading: 'Financial disclaimer', paragraphs: ['This book is general information. It is not financial advice.', 'Prices and rules change; check them before you act.'] },
  },
  hi: {
    medical: { heading: 'चिकित्सा अस्वीकरण', paragraphs: ['यह पुस्तक सामान्य जानकारी है। यह चिकित्सा सलाह नहीं है।', 'आपात स्थिति में तुरंत अपने स्थानीय आपातकालीन नंबर पर फ़ोन करें।'] },
    legal: { heading: 'कानूनी अस्वीकरण', paragraphs: ['यह पुस्तक सामान्य जानकारी है। यह कानूनी सलाह नहीं है।'] },
    financial: { heading: 'वित्तीय अस्वीकरण', paragraphs: ['यह पुस्तक सामान्य जानकारी है। यह वित्तीय सलाह नहीं है।'] },
  },
};
const wording = (lang: 'en' | 'hi', kind: 'medical' | 'legal' | 'financial') => ({ kind, wordingRef: `wording-${kind}-${lang}-1`, ...structuredClone(WORDINGS[lang][kind]) });
/** The sample with a disclaimer page holding the given kinds' wordings, in the order given. */
function withPage(lang: 'en' | 'hi', kinds: ('medical' | 'legal' | 'financial')[]): Json {
  const content = sampleContent(lang);
  content.disclaimerPage = { addedBecause: 'tick', wordings: kinds.map((kind) => wording(lang, kind)) };
  return content;
}

test('p6-f04-02 AC1: a page with one wording is its own part, after the copyright page and before the contents, with its heading and paragraphs', () => {
  const content = withPage('en', ['medical']);
  const input = compose(content, 'screen');
  const chapters = content.body.chapters.length;
  assert.deepEqual(
    input.parts.map((p) => p.kind),
    ['cover', 'title-page', 'copyright', 'disclaimer', 'contents', ...Array(chapters).fill('chapter'), 'answer-key', 'back-cover'],
  );
  const [page] = partsOf(input, 'disclaimer');
  assert.equal(page.folio, false, 'front matter: no page number or running head, as the copyright and contents pages');
  assert.deepEqual(plain(page.wordings), [{ kind: 'medical', heading: WORDINGS.en.medical.heading, paragraphs: WORDINGS.en.medical.paragraphs }]);
  for (const run of runsOf(page)) assert.ok(run.style in input.styles, `style ${run.style} is not resolved`);
  assert.doesNotMatch(JSON.stringify(page), /typst|\.typ"|#set |#let /i);
  assert.ok(!partsOf(input, 'contents')[0].entries.some((e: Json) => /disclaimer/i.test(e.text.text)), 'the contents list chapters and the answer key only (feature-05 AC7)');
});

test('p6-f04-02 AC2: three wordings are drawn medical, legal, financial, whatever order the content holds them in', () => {
  const input = compose(withPage('en', ['financial', 'medical', 'legal']), 'screen');
  const [page] = partsOf(input, 'disclaimer');
  assert.deepEqual(plain(page.wordings), (['medical', 'legal', 'financial'] as const).map((kind) => ({ kind, heading: WORDINGS.en[kind].heading, paragraphs: WORDINGS.en[kind].paragraphs })));
});

test('p6-f04-02 AC3: English and Hindi pages are set in the course theme\'s heading and body styles for the script, in ink, in the book\'s language', () => {
  const faces = { en: { head: 'Avenir Next', body: 'Charter' }, hi: { head: 'Kohinoor Devanagari', body: 'Devanagari Sangam MN' } };
  for (const lang of ['en', 'hi'] as const) {
    const input = compose(withPage(lang, ['medical', 'legal', 'financial']), 'screen');
    const [page] = partsOf(input, 'disclaimer');
    const headings = page.wordings.map((w: Json) => w.heading);
    const paragraphs = page.wordings.flatMap((w: Json) => w.paragraphs);
    assert.deepEqual(headings.map((r: Json) => r.text), (['medical', 'legal', 'financial'] as const).map((k) => WORDINGS[lang][k].heading));
    for (const run of headings) assert.equal(input.styles[run.style as keyof RenderInput['styles']].family[0], faces[lang].head, `${lang} heading face`);
    for (const run of paragraphs) assert.equal(run.style, 'body', `${lang} paragraphs are body text`);
    assert.equal(input.styles.body.family[0], faces[lang].body);
    for (const run of [...headings, ...paragraphs]) {
      assert.deepEqual([run.lang, run.dir], [lang, 'ltr']);
      const style = input.styles[run.style as keyof RenderInput['styles']];
      assert.ok(style.sizePt <= 24, `${run.style} is ${style.sizePt} pt`);
      assert.equal(style.colour.rgb, '#000000', `${lang} ${run.style} is ink`);
      assert.deepEqual([...style.colour.cmyk], [0, 0, 0, 100], `${lang} ${run.style} is 100% black`);
      assert.equal(style.reversedOn, undefined);
    }
  }
});

test('p6-f04-02 AC4: with no disclaimer page there is no disclaimer part, and every other part is what it is with one', () => {
  for (const lang of ['en', 'hi'] as const) {
    const without = compose(sampleContent(lang), 'screen');
    assert.ok(!without.parts.some((p) => p.kind === 'disclaimer'));
    const withIt = compose(withPage(lang, ['medical', 'legal']), 'screen');
    assert.deepEqual({ ...withIt, parts: withIt.parts.filter((p) => p.kind !== 'disclaimer') }, without, `${lang}: the page adds one part and changes nothing else`);
  }
});
