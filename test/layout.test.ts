import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import * as layout from '../src/modules/layout/index.ts';
import { imagePlaces, type Colour, type Format, type ImageElement, type Part, type RenderInput, type Run, type StyleName, type TextStyle } from '../src/modules/layout/index.ts';
import type { BookContent } from '../src/modules/book-model/index.ts';
import { t } from '../src/modules/languages/index.ts';
import { composeBook, FRONT_STYLES, type Kit, type KitOf, type Theme } from '../src/modules/layout/front-matter.ts';
import { course } from '../src/modules/layout/themes/course.ts';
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
    // Each extra's side note (p6-f03-05b.m1 AC1): the worksheet's instructions open its note.
    const note = (kind: string, before?: string) => {
      const fixed = t(`book.note.${kind}` as Parameters<typeof t>[0], 'en');
      return {
        variant: kind === 'checklist' ? 'key-point' : 'tip',
        label: t(kind === 'worksheet' ? 'book.extras.worksheet' : (`book.note.${kind}.label` as Parameters<typeof t>[0]), 'en'),
        text: before === undefined ? fixed : `${before} ${fixed}`,
      };
    };
    assert.deepEqual(plain(chapter.extras), [
      { id: `chapter-${i + 1}-extras-tips`, note: note('tips'), kind: 'tips', heading: 'Tips', tips: x.tips.map((tip: Json) => ({ heading: tip.heading ?? null, text: tip.text })) },
      {
        id: `chapter-${i + 1}-extras-worksheet`, note: note('worksheet', x.worksheet.instructions), kind: 'worksheet', heading: 'Worksheet', title: x.worksheet.title ?? null,
        items: x.worksheet.items.map((item: Json) => (item.kind === 'table' ? { blankRows: 0, ...item } : item)),
      },
      {
        id: `chapter-${i + 1}-extras-mcqs`, note: note('mcqs'), kind: 'mcqs', heading: 'Quiz: choose one answer',
        questions: x.mcqs.map((m: Json, q: number) => ({ number: q + 1, question: m.question, options: m.options.map((o: string, k: number) => ({ label: 'ABCD'[k], text: o })) })),
      },
      { id: `chapter-${i + 1}-extras-qna`, note: note('qna'), kind: 'qna', heading: 'Questions and answers', questions: x.qna.map((q: Json, k: number) => ({ number: k + 1, question: q.question })) },
      { id: `chapter-${i + 1}-extras-checklist`, note: note('checklist'), kind: 'checklist', heading: 'How much did you learn?', columns: ['I can ...', 'Yes', 'Partly', 'Not yet'], statements: x.checklist },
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
  // p6-f03-05b.m1 AC4: `.inthis b`, `.tips li::before` (Heavy; its s5 line height only centres it in its disc), `.mcq .q span.n`, `.key2 p b`.
  openerNumber: ['head', 11, 1.4, 700, false, '#000000', null],
  tipNumber: ['head', 11, 1.4, 900, false, '#000000', null],
  quizNumber: ['head', 11, 1.4, 700, false, '#000000', null],
  answerKeyNumber: ['head', 10, 1.4, 700, false, '#000000', null],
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

test('round 1 M4 (m1 AC4): a change to one RenderInput reaches no later one, whatever object it changed', () => {
  // A value taken before any change: a deep copy of one composed input, not a second composed input that could share an object with the first.
  const first = compose(sampleContent('en'), 'screen');
  const before = structuredClone(first);
  first.page.margins.topMm = 99;
  first.page.columns.mainMm = 1;
  first.colours.ink.rgb = '#123456';
  (first.colours.accent.cmyk as unknown as number[])[0] = 1;
  (first.styles.body.family as string[]).push('Nowhere');
  first.styles.body.sizePt = 1;
  (first.styles.body.colour.cmyk as unknown as number[])[3] = 1;
  (first.styles.coverTitle.reversedOn!.cmyk as unknown as number[])[0] = 2;
  (first.spacingMm.steps as number[]).length = 0;
  (first.spacingMm as { radius: number }).radius = 77;
  first.fonts[0].path = '/nowhere';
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

// p6-f05-02: the front pages every type shares (feature-05 AC1-AC7, A1, A3, D8, D12), composed by one front matter in the
// type's theme. Written first.

/** The parts every type shares: the front pages, in order, and the back cover. */
const FRONT = ['cover', 'title-page', 'copyright', 'disclaimer', 'contents'] as const;
const sharedParts = (input: RenderInput) => input.parts.filter((p) => (FRONT as readonly string[]).includes(p.kind) || p.kind === 'back-cover') as Json[];

/** A second Course book in the same language: other title, subtitle, author, year and back cover, and a disclaimer page. */
function otherBook(lang: 'en' | 'hi'): Json {
  const content = withPage(lang, ['legal']);
  content.cover.title = `${content.cover.title} II`;
  content.cover.subtitle = `${content.cover.subtitle} II`;
  content.cover.author = `${content.cover.author} II`;
  content.copyrightPage.year = 2031;
  content.backCover.description = content.backCover.description.slice(0, 1);
  return content;
}

test('p6-f05-02 AC1: with and without a disclaimer page, the front pages come first in feature-05 order, and none of them, nor the back cover, carries a page number', () => {
  for (const content of [sampleContent('en'), withPage('en', ['medical'])]) {
    const input = compose(content, 'screen');
    const front = FRONT.filter((kind) => kind !== 'disclaimer' || content.disclaimerPage !== null);
    assert.deepEqual(input.parts.slice(0, front.length).map((p) => p.kind), front);
    assert.equal(input.parts.at(-1)!.kind, 'back-cover');
    for (const part of sharedParts(input)) {
      assert.equal(part.folio, false, `${part.kind}: no page number`);
      assert.equal(part.runningHead, undefined, `${part.kind}: no running head`);
    }
  }
});

test('p6-f05-02 AC2: a subtitle shows on the cover and the title page only when there is one; the copyright page holds ©, the version\'s year, the author and the title, and nothing of the app', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = sampleContent(lang);
    const withSub = compose(content, 'screen');
    for (const kind of ['cover', 'title-page']) assert.equal(partsOf(withSub, kind)[0].subtitle.text, content.cover.subtitle, `${lang} ${kind}`);
    delete content.cover.subtitle;
    const without = compose(content, 'screen');
    for (const kind of ['cover', 'title-page']) assert.equal(partsOf(without, kind)[0].subtitle, null, `${lang} ${kind}`);
    content.copyrightPage.year = 2029;
    const [copyright] = partsOf(compose(content, 'screen'), 'copyright');
    assert.deepEqual(Object.keys(copyright).sort(), ['folio', 'kind', 'line', 'title'], `${lang}: the copyright page holds its line and the title, nothing else`);
    assert.equal(copyright.line.text, t('book.copyright', lang, { year: 2029, author: content.cover.author }));
    for (const fact of ['©', '2029', content.cover.author]) assert.ok(copyright.line.text.includes(fact), `${lang}: "${fact}" is on the copyright line`);
    assert.equal(copyright.title.text, content.cover.title);
    const app = t('app.name', lang);
    for (const run of runsOf(sharedParts(withSub))) assert.ok(!run.text.includes(app), `${lang}: "${run.text}" names the app`);
  }
});

test('p6-f05-02 AC3: every text style of 24 pt or below on the front pages and the back cover is 100% black ink, or reversed out of a ground; two books in one language share every style value', () => {
  for (const lang of ['en', 'hi'] as const) {
    const one = compose(withPage(lang, ['medical']), 'screen');
    const two = compose(otherBook(lang), 'screen');
    for (const input of [one, two]) {
      for (const part of sharedParts(input)) {
        for (const run of runsOf(part)) {
          const style = input.styles[run.style as keyof RenderInput['styles']];
          for (const colour of [style.colour, style.reversedOn ?? style.colour]) {
            assert.match(colour.rgb, /^#[0-9A-F]{6}$/);
            assert.equal(colour.cmyk.length, 4);
          }
          if (style.sizePt > 24) continue;
          const ink = style.colour.rgb === '#000000' && style.colour.cmyk.join() === '0,0,0,100' && style.reversedOn === undefined;
          // feature-05 D12: text reversed out of a coloured ground (white, no ink) stays as drawn; only the covers have a ground.
          const reversed = ['cover', 'back-cover'].includes(part.kind) && style.colour.cmyk.join() === '0,0,0,0' && style.reversedOn !== undefined;
          assert.ok(ink || reversed, `${lang} ${part.kind} ${run.style} at ${style.sizePt} pt is ${style.colour.rgb}`);
        }
      }
    }
    const used = (input: RenderInput) => [...new Set(runsOf(sharedParts(input)).map((r) => r.style as keyof RenderInput['styles']))].sort();
    assert.deepEqual(used(two), used(one));
    for (const name of used(one)) assert.deepEqual(two.styles[name], one.styles[name], `${lang} ${name}`);
    for (const key of ['page', 'colours', 'fonts', 'spacingMm'] as const) assert.deepEqual(two[key], one[key], `${lang} ${key}`);
  }
});

/** A second theme: a copy of the course theme with other values throughout. Ink stays 100% black and paper white (owner G8). */
function otherTheme(): typeof course {
  const shifted = (c: Json) => ({ rgb: `#${((parseInt(c.rgb.slice(1), 16) + 0x111111) % 0x1000000).toString(16).toUpperCase().padStart(6, '0')}`, cmyk: c.cmyk.map((v: number) => (v + 7) % 100) });
  const colours = Object.fromEntries(Object.entries(course.colours).map(([name, c]) => [name, ['ink', 'paper'].includes(name) ? structuredClone(c) : shifted(c)])) as typeof course.colours;
  const families = { body: ['Fixture Serif'], head: ['Fixture Sans'] };
  return {
    page: { widthMm: 152.4, heightMm: 228.6, bleedMm: 0, margins: { topMm: 19, bottomMm: 21, innerMm: 17, outerMm: 13 }, headFromEdgeMm: 11, columns: { mainMm: 96, sideMm: 20, gapMm: 6 } },
    colours,
    spacingMm: { steps: [1, 2, 4, 5, 8, 11, 16], radius: 1, ruleHair: 0.2, rule: 0.4, ruleBar: 1.2, writeLine: 7 },
    frames: { 'cover': { widthMm: 110, heightMm: 90 }, 'chapter-opener': { widthMm: 120, heightMm: 70 }, 'section-figure': { widthMm: 90, heightMm: 40 } },
    stylesFor: (script) =>
      Object.fromEntries(
        Object.entries(course.stylesFor(script)).map(([name, s]) => {
          const colour = Object.entries(course.colours).find(([, c]) => c.rgb === s.colour.rgb)![0] as keyof typeof course.colours;
          const ground = s.reversedOn && (Object.entries(course.colours).find(([, c]) => c.rgb === s.reversedOn!.rgb)![0] as keyof typeof course.colours);
          return [name, { ...s, family: s.family.at(-1) === 'Charter' ? families.body : families.head, sizePt: s.sizePt + 1, lineHeight: s.lineHeight + 0.1, colour: colours[colour], ...(ground ? { reversedOn: colours[ground] } : {}) }];
        }),
      ) as unknown as ReturnType<typeof course.stylesFor>,
    fontsFor: () => [{ family: 'Fixture Serif', path: '/fixture/fonts/FixtureSerif.ttf' }, { family: 'Fixture Sans', path: '/fixture/fonts/FixtureSans.ttf' }],
  };
}

/** A part with its image frames' sizes taken out: what the pages show, in which style, whatever the theme. */
const shown = (node: unknown): unknown => JSON.parse(JSON.stringify(node, (key, value) => (['widthMm', 'heightMm', 'widthPx', 'heightPx'].includes(key) ? undefined : value)));
const noBody = () => ({ parts: [], entries: [] });

test('p6-f05-02 AC5: the front pages composed in a second theme are the same pages, in that theme\'s values', () => {
  const theme = otherTheme();
  for (const content of [sampleContent('en'), withPage('en', ['medical', 'financial'])]) {
    const inCourse = composeBook(content as BookContent, 'screen', course, new Map(), noBody);
    const inOther = composeBook(content as BookContent, 'screen', theme, new Map(), noBody);
    assert.deepEqual(inOther.parts.map((p) => p.kind), inCourse.parts.map((p) => p.kind));
    assert.deepEqual(shown(inOther.parts), shown(inCourse.parts), 'the same text in the same styles, part by part');
    assert.deepEqual(inOther.page, theme.page);
    assert.deepEqual(inOther.colours, theme.colours);
    assert.deepEqual(inOther.styles, theme.stylesFor('Latn'));
    assert.deepEqual(inOther.fonts, theme.fontsFor('Latn'));
    assert.deepEqual(inOther.spacingMm, theme.spacingMm);
    const [cover] = partsOf(inOther, 'cover');
    assert.deepEqual([cover.image.widthMm, cover.image.heightMm], [110, 90], 'the cover picture in the theme\'s frame');
    assert.deepEqual([cover.image.widthPx, cover.image.heightPx], [Math.round((110 * 300) / 25.4), Math.round((90 * 300) / 25.4)]);
  }
});

test('p6-f05-02 AC5: the front matter holds no Course-only value: nothing of the course theme reaches a book composed in another', () => {
  const text = JSON.stringify(composeBook(withPage('en', ['medical']) as BookContent, 'screen', otherTheme(), new Map(), noBody));
  for (const value of ['Charter', 'Avenir Next', '/System/Library/Fonts', ...Object.entries(course.colours).filter(([name]) => !['ink', 'paper'].includes(name)).map(([, c]) => c.rgb)]) {
    assert.ok(!text.includes(value), `the course theme's "${value}" is in a book of another theme`);
  }
  for (const key of ['widthMm', 'heightMm'] as const) assert.ok(!text.includes(`"${key}":${course.frames.cover[key]},`), `the course cover frame's ${key}`);
});

test('p6-f05-02 AC5: a type adds only its body: its parts go between the contents and the back cover, its entries make the contents', () => {
  const content = sampleContent('hi') as BookContent;
  const input = composeBook(content, 'screen', otherTheme(), new Map(), (kit) => {
    const title = kit.fixed('book.answerKey', 'answerKeyTitle');
    return {
      parts: [{ kind: 'answer-key', folio: true, id: 'answer-key', title, runningHead: { odd: title, even: title }, note: title, chapters: [] }],
      entries: [{ level: 'answer-key', number: null, text: kit.run(title.text, 'contentsChapter'), target: 'answer-key' }],
    };
  });
  assert.deepEqual(input.parts.map((p) => p.kind), ['cover', 'title-page', 'copyright', 'contents', 'answer-key', 'back-cover']);
  const [contents] = partsOf(input, 'contents');
  assert.deepEqual(plain(contents.entries), [{ level: 'answer-key', number: null, text: t('book.answerKey', 'hi'), target: 'answer-key' }]);
  assert.deepEqual(input.language, { code: 'hi', dir: 'ltr' });
  for (const run of runsOf(input.parts)) assert.deepEqual([run.lang, run.dir], ['hi', 'ltr']);
});

test('p6-f05-02 AC5: the Course book is the front matter in the course theme with the Course body: compose gives what it gave before', () => {
  for (const content of [sampleContent('en'), sampleContent('hi'), withPage('en', ['legal'])]) {
    const input = compose(content, 'screen');
    const front = composeBook(content as BookContent, 'screen', course, new Map(), noBody);
    // With no body, the contents list nothing; every other shared page is the Course book's own.
    assert.deepEqual(sharedParts(input).map((p) => (p.kind === 'contents' ? { ...p, entries: [] } : p)), front.parts);
    for (const key of ['language', 'page', 'colours', 'styles', 'fonts', 'spacingMm'] as const) assert.deepEqual(input[key], front[key], key);
  }
});

// p6-f05-02-shared-front-pages.m1-theme-contract: the `Theme` contract holds only what the shared front pages draw; a type's
// own places and styles live in its own theme. Written first.

const INK: Colour = { rgb: '#000000', cmyk: [0, 0, 0, 100] };
const PAPER: Colour = { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] };
const GROUND: Colour = { rgb: '#5A2D82', cmyk: [31, 65, 0, 49] };
const pxAt300 = (mm: number) => Math.round((mm * 300) / 25.4);

/** A text style in a face, size and line height no course style has. */
const fixtureStyle = (sizePt: number, colour: Colour, reversedOn?: Colour): TextStyle => ({
  family: ['Fixture Sans'], sizePt, lineHeight: 1.25, weight: 500, italic: false, colour, ...(reversedOn ? { reversedOn } : {}),
});

/** A type's theme with nothing of the course in it: the cover's frame and the front pages' styles only, as the bare `Theme` asks. */
function frontOnlyTheme(): Theme {
  return {
    page: { widthMm: 170, heightMm: 240, bleedMm: 0, margins: { topMm: 18, bottomMm: 20, innerMm: 16, outerMm: 12 }, headFromEdgeMm: 10, columns: { mainMm: 110, sideMm: 24, gapMm: 8 } },
    colours: { ink: INK, paper: PAPER, accent: GROUND, accentTint: { rgb: '#EFE6F5', cmyk: [2, 6, 0, 4] }, key: { rgb: '#2E8B57', cmyk: [67, 0, 37, 45] }, keyTint: { rgb: '#E3F2E9', cmyk: [6, 0, 4, 5] }, write: { rgb: '#F2F2F2', cmyk: [0, 0, 0, 5] }, rule: { rgb: '#6B6B6B', cmyk: [0, 0, 0, 58] } },
    spacingMm: { steps: [2, 4, 5, 7, 10, 13, 20], radius: 3, ruleHair: 0.3, rule: 0.6, ruleBar: 2, writeLine: 9 },
    frames: { cover: { widthMm: 100, heightMm: 75 } },
    stylesFor: (script) => {
      if (script !== 'Latn' && script !== 'Deva') throw new Error(`no fonts for "${script}"`);
      return Object.fromEntries(
        FRONT_STYLES.map((name, i) => [name, /^(cover|backCover)/.test(name) ? fixtureStyle(13 + i, PAPER, GROUND) : fixtureStyle(8 + i / 2, INK)]),
      ) as ReturnType<Theme['stylesFor']>;
    },
    fontsFor: () => [{ family: 'Fixture Sans', path: '/fixture/fonts/FixtureSans.ttf' }],
  };
}

test('m1-theme-contract AC1: the Theme contract asks for the cover\'s frame and the front pages\' styles only, and the front pages use no other', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = compose(withPage(lang, ['medical']), 'screen');
    // The contents list the body's entries in the body's styles; the front matter sets only the contents' title.
    const front = sharedParts(input).map((p) => (p.kind === 'contents' ? { ...p, entries: [] } : p));
    const used = [...new Set(runsOf(front).map((r) => r.style as string))];
    const asked = FRONT_STYLES as readonly string[];
    assert.deepEqual(used.filter((name) => !asked.includes(name)), [], `${lang}: a front page uses a style the contract does not ask for`);
    // `render` sizes every page's running-head box from `runningHead`, the front pages' too; no other asked style goes unused.
    assert.deepEqual(asked.filter((name) => !used.includes(name)), ['runningHead'], `${lang}: the contract asks for a style no front page uses`);
    assert.deepEqual(imagesOf(front).map((i) => i.placeRef), ['cover'], `${lang}: the front pages draw the cover's place only`);
  }
  const courseOnly = ['contentsChapter', 'contentsSection', 'chapterNumeral', 'chapterKicker', 'chapterTitle', 'lead', 'caption', 'calloutLabel', 'calloutText', 'summaryLabel', 'extrasHeading', 'question', 'option', 'answerKeyTitle', 'answerKey', 'folio'];
  for (const name of courseOnly) assert.ok(!(FRONT_STYLES as readonly string[]).includes(name), `${name} is Course's own`);
  const theme = frontOnlyTheme();
  assert.deepEqual(Object.keys(theme.frames), ['cover']);
  assert.deepEqual(Object.keys(theme.stylesFor('Latn')).sort(), [...FRONT_STYLES].sort());
});

test('m1-theme-contract AC3: front pages composed in a theme with no course-only frame or style come out in that theme\'s values', () => {
  const theme = frontOnlyTheme();
  for (const content of [sampleContent('en'), withPage('hi', ['medical', 'legal'])]) {
    const script: string = content.profile.language.script;
    const input = composeBook(content as BookContent, 'screen', theme, new Map(), noBody);
    const inCourse = composeBook(content as BookContent, 'screen', course, new Map(), noBody);
    assert.deepEqual(shown(input.parts), shown(inCourse.parts), `${script}: the same pages, the same text in the same styles`);
    assert.deepEqual(input.styles, theme.stylesFor(script));
    for (const run of runsOf(input.parts)) assert.ok(run.style in input.styles, `style ${run.style} is not resolved`);
    assert.deepEqual(input.page, theme.page);
    assert.deepEqual(input.colours, theme.colours);
    assert.deepEqual(input.fonts, theme.fontsFor(script));
    assert.deepEqual(input.spacingMm, theme.spacingMm);
    const [cover] = partsOf(input, 'cover');
    assert.deepEqual([cover.image.widthMm, cover.image.heightMm, cover.image.widthPx, cover.image.heightPx], [100, 75, pxAt300(100), pxAt300(75)]);
    const text = JSON.stringify(input);
    for (const value of ['Charter', 'Avenir Next', 'Kohinoor', '/System/Library/Fonts', course.colours.accent.rgb, course.colours.key.rgb]) {
      assert.ok(!text.includes(value), `${script}: the course theme's "${value}" is in a book of another theme`);
    }
  }
});

test('m1-theme-contract AC2: a type\'s own place and style live in its own theme, and its body draws them from there', () => {
  const front = frontOnlyTheme();
  // A place and a style the front matter does not ask for, standing in for a type's own (`case-photo` and the like, whose names
  // its card adds to `types.ts`): only this theme carries them; no chapter opener and no other Course style.
  const own: Theme<'section-figure', 'caption'> = {
    ...front,
    frames: { ...front.frames, 'section-figure': { widthMm: 64, heightMm: 48 } },
    stylesFor: (script) => ({ ...front.stylesFor(script), caption: fixtureStyle(7.5, INK) }),
  };
  const bytes = new Uint8Array([7, 8, 9]);
  const drawn: { picture?: ImageElement; caption?: Run } = {};
  const input = composeBook(sampleContent('en') as BookContent, 'screen', own, new Map([['own-1', bytes]]), (kit) => {
    drawn.picture = kit.image('section-figure', 'own-1');
    drawn.caption = kit.run('A caption', 'caption');
    return noBody();
  });
  assert.deepEqual(drawn.picture, { placeRef: 'section-figure', asset: 'own-1', widthMm: 64, heightMm: 48, widthPx: pxAt300(64), heightPx: pxAt300(48), bytes });
  assert.deepEqual(drawn.caption, { text: 'A caption', style: 'caption', lang: 'en', dir: 'ltr' });
  assert.deepEqual(input.styles, own.stylesFor('Latn'));
  assert.deepEqual(Object.keys(own.frames), ['cover', 'section-figure']);
  // The course theme keeps Course's own frames and styles.
  assert.deepEqual(Object.keys(course.frames), ['cover', 'chapter-opener', 'section-figure']);
  assert.deepEqual(Object.keys(course.stylesFor('Latn')).sort(), Object.keys(THEME_CSS).sort());
});

// p6-f05-02-shared-front-pages.m2-render-styles-checked: a theme that lacks a style `render` reads without a run naming it, or a
// body that asks for a place its theme lacks, fails here or in tsc, before any Typst. Written first.

/** A theme's styles for a script, without the named ones. */
const stylesWithout = (styles: Record<string, TextStyle>, names: readonly string[]) =>
  Object.fromEntries(Object.entries(styles).filter(([name]) => !names.includes(name)));

test('m2-render-styles-checked AC1: a page-numbered part in a theme with no `folio` style fails at compose, naming the style', () => {
  const front = frontOnlyTheme();
  const title = (kit: Kit<'cover', (typeof FRONT_STYLES)[number] | 'answerKeyTitle'>) => kit.fixed('book.answerKey', 'answerKeyTitle');
  const answerKey = (kit: Parameters<typeof title>[0]): Part => {
    const t = title(kit);
    return { kind: 'answer-key', folio: true, id: 'answer-key', title: t, runningHead: { odd: t, even: t }, note: t, chapters: [] };
  };
  // `answerKeyNumber`, the answers' numbers (p6-f03-05b.m1 AC4), is the other style `render` reads on an answer key: only `folio` is missing.
  const without: Theme<never, 'answerKeyTitle' | 'answerKeyNumber'> = {
    ...front,
    stylesFor: (script) => ({ ...front.stylesFor(script), answerKeyTitle: fixtureStyle(20, INK), answerKeyNumber: fixtureStyle(10, INK) }),
  };
  const body = (kit: Parameters<typeof title>[0]) => ({ parts: [answerKey(kit)], entries: [] });
  assert.throws(() => composeBook(sampleContent('en') as BookContent, 'screen', without, new Map(), body), /"folio"/);
  // With `folio` in its theme, the same body composes, and the style is in the book.
  const withFolio: Theme<never, 'answerKeyTitle' | 'answerKeyNumber' | 'folio'> = { ...without, stylesFor: (script) => ({ ...without.stylesFor(script), folio: fixtureStyle(8, INK) }) };
  const input = composeBook(sampleContent('en') as BookContent, 'screen', withFolio, new Map(), body);
  assert.ok('folio' in input.styles);
  // Pages with no page number need no `folio`: the front pages alone compose in a theme without it.
  assert.doesNotThrow(() => composeBook(sampleContent('en') as BookContent, 'screen', front, new Map(), noBody));
});

test('m2-render-styles-checked AC1: a chapter in a theme with no `contentsSection`, `calloutLabel` or `calloutText` fails at compose, naming the style', () => {
  const chapters = partsOf(compose(richContent(), 'screen'), 'chapter') as Part[];
  for (const name of ['contentsSection', 'calloutLabel', 'calloutText', 'folio'] satisfies StyleName[]) {
    // Every other Course style is there, so only the style `render` reads without a run naming it is missing.
    const theme: Theme<'chapter-opener' | 'section-figure', never> = { ...course, stylesFor: (script) => stylesWithout(course.stylesFor(script), [name]) as ReturnType<Theme['stylesFor']> };
    assert.throws(() => composeBook(sampleContent('en') as BookContent, 'screen', theme, new Map(), () => ({ parts: chapters, entries: [] })), new RegExp(`"${name}"`), name);
  }
  assert.doesNotThrow(() => composeBook(sampleContent('en') as BookContent, 'screen', course, new Map(), () => ({ parts: chapters, entries: [] })));
});

test('m2-render-styles-checked AC1: the course theme carries every style `render` reads for a Course book', () => {
  for (const content of [sampleContent('en'), sampleContent('hi'), richContent(), withPage('hi', ['medical'])]) assert.doesNotThrow(() => compose(content, 'screen'));
});

test('m2-render-styles-checked AC2: a body that asks for a place its theme lacks does not type-check, and fails at compose naming the place', () => {
  const front = frontOnlyTheme();
  const own: Theme<never, 'caption'> = { ...front, stylesFor: (script) => ({ ...front.stylesFor(script), caption: fixtureStyle(7.5, INK) }) };
  // A body typed with the bare `Kit` (every place and style) is not one `composeBook` takes for a theme that lacks some.
  const anyPlace = (kit: Kit) => ({ parts: [], entries: [], picture: kit.image('section-figure', 'own-1') });
  // @ts-expect-error -- the theme has no `section-figure` frame, so its kit cannot be the bare `Kit`.
  assert.throws(() => composeBook(sampleContent('en') as BookContent, 'screen', own, new Map(), anyPlace), /"section-figure"/);
  // A body typed with its theme's own kit cannot ask for a place the theme lacks.
  const ownPlaces = (kit: KitOf<typeof own>) => {
    kit.image('cover', 'own-1');
    // @ts-expect-error -- `section-figure` is not a place of this theme.
    kit.image('section-figure', 'own-1');
    // @ts-expect-error -- `chapterTitle` is not a style of this theme.
    kit.run('A title', 'chapterTitle');
    return noBody();
  };
  assert.throws(() => composeBook(sampleContent('en') as BookContent, 'screen', own, new Map(), ownPlaces), /"section-figure"/);
  // The course theme's kit takes every place and style of the course theme.
  const coursePlaces = (kit: KitOf<typeof course>) => ({ ...noBody(), pictures: (['cover', 'chapter-opener', 'section-figure'] as const).map((p) => kit.image(p, 'a')) });
  assert.doesNotThrow(() => composeBook(sampleContent('en') as BookContent, 'screen', course, new Map(), coursePlaces));
});

// p6-f03-04-compose-course-book.m1-gathered (AC2, AC5, AC6): written first.

/**
 * The extras' short names a chapter's extras row lists, in the book's language, in AC18's order, joined with commas, the first
 * letter a capital (p6-f03-05b.m1 AC3: the sample's "Tips, worksheet, quiz, questions, self check", in place of the headings).
 */
const EXTRAS_SHORT = ['book.extras.short.tips', 'book.extras.short.worksheet', 'book.extras.short.mcqs', 'book.extras.short.qna', 'book.extras.short.checklist'] as const;
const listed = (keys: readonly (typeof EXTRAS_SHORT)[number][], lang: 'en' | 'hi') => {
  const text = keys.map((k) => t(k, lang)).join(', ');
  return text.charAt(0).toLocaleUpperCase(lang) + text.slice(1);
};

test('m1 AC2: the contents carry one extras row per chapter that has extras, after its sections, pointing at an id its extras carry, in the book\'s language', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = sampleContent(lang);
    const input = compose(content, 'screen');
    const [contents] = partsOf(input, 'contents');
    const chapters = partsOf(input, 'chapter');
    const ids = every(input.parts, 'id').map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
    for (const chapter of chapters) {
      const entry = contents.entries.find((e: Json) => e.level === 'chapter' && e.target === chapter.id);
      assert.deepEqual(entry.extras.text.text, listed(EXTRAS_SHORT, lang));
      assert.deepEqual([entry.extras.text.style, entry.extras.text.lang, entry.extras.text.dir], ['contentsSection', lang, content.profile.language.direction]);
      for (const extra of chapter.extras) assert.equal(typeof extra.id, 'string');
      assert.equal(entry.extras.target, chapter.extras[0].id, 'the row points at the first of the chapter\'s extras');
      assert.ok(ids.includes(entry.extras.target), `no extra ${entry.extras.target}`);
      // Its place is after the chapter's own sections: the entries list the chapter, then its sections, and the row belongs to the chapter.
      const at = contents.entries.indexOf(entry);
      assert.deepEqual(contents.entries.slice(at + 1, at + 1 + chapter.sections.length).map((e: Json) => e.level), chapter.sections.map(() => 'section'));
    }
    assert.ok(contents.entries.filter((e: Json) => e.level !== 'chapter').every((e: Json) => !('extras' in e)), 'only a chapter entry has an extras row');
  }
});

test('m1 AC2: a chapter with no extras has no extras row, and one with some names only those it has', () => {
  const content = sampleContent('en');
  content.body.chapters[0].extras = {};
  delete content.body.chapters[1].extras.tips;
  delete content.body.chapters[1].extras.qna;
  const input = compose(content, 'screen');
  const [contents] = partsOf(input, 'contents');
  const [first, second, third] = partsOf(input, 'chapter');
  const row = (chapter: Json) => contents.entries.find((e: Json) => e.level === 'chapter' && e.target === chapter.id).extras;
  assert.equal(first.extras.length, 0);
  assert.equal(row(first), null);
  assert.equal(row(second).text.text, listed(['book.extras.short.worksheet', 'book.extras.short.mcqs', 'book.extras.short.checklist'], 'en'));
  assert.equal(row(second).target, second.extras[0].id);
  assert.equal(row(third).target, third.extras[0].id);
  assert.notEqual(row(second).target, row(third).target);
});

test('m1 AC5: each run the template makes has the style of its kind', () => {
  const content = richContent();
  const input = compose(content, 'screen');
  const [chapter, ...rest] = partsOf(input, 'chapter');
  const [key] = partsOf(input, 'answer-key');
  const style = (run: Json) => run.style;
  const section = chapter.sections[0];
  assert.equal(style(chapter.title), 'chapterTitle');
  assert.equal(style(chapter.intro), 'lead');
  assert.equal(style(section.heading), 'sectionHeading');
  assert.deepEqual([...new Set(section.paragraphs.map(style))], ['body']);
  assert.deepEqual([...new Set(section.callouts.map((c: Json) => style(c.label)))], ['calloutLabel']);
  assert.deepEqual([...new Set(section.callouts.map((c: Json) => style(c.text)))], ['calloutText']);
  const figure = chapter.sections.find((s: Json) => s.figure !== null).figure;
  assert.equal(style(figure.caption), 'caption');
  assert.equal(style(chapter.summary.label), 'summaryLabel');
  assert.deepEqual([...new Set(chapter.summary.paragraphs.map(style))], ['body']);
  const [tips, worksheet, mcqs, qna, checklist] = chapter.extras as Json[];
  for (const extra of chapter.extras as Json[]) assert.equal(style(extra.heading), 'extrasHeading');
  assert.deepEqual([...new Set(tips.tips.map((x: Json) => style(x.text)))], ['body']);
  assert.deepEqual([...new Set(tips.tips.filter((x: Json) => x.heading !== null).map((x: Json) => style(x.heading)))], ['question']);
  if (worksheet.title !== null) assert.equal(style(worksheet.title), 'extrasHeading');
  for (const extra of chapter.extras as Json[]) assert.deepEqual([style(extra.note.label), style(extra.note.text)], ['calloutLabel', 'calloutText']);
  assert.equal(style(key.note), 'answerKey');
  for (const c of [chapter, ...rest]) assert.equal(style(c.openerExtras), 'contentsSection');
  assert.deepEqual([...new Set(mcqs.questions.map((q: Json) => style(q.question)))], ['question']);
  assert.deepEqual([...new Set(mcqs.questions.flatMap((q: Json) => q.options.map((o: Json) => style(o.text))))], ['option']);
  assert.deepEqual([...new Set(mcqs.questions.flatMap((q: Json) => q.options.map((o: Json) => style(o.label))))], ['optionLetter']);
  assert.deepEqual([...new Set(qna.questions.map((q: Json) => style(q.question)))], ['question']);
  assert.deepEqual([...new Set(checklist.statements.map(style))], ['checkStatement']);
  for (const other of rest) assert.equal(style(other.title), 'chapterTitle');
  assert.equal(style(key.title), 'answerKeyTitle');
  assert.deepEqual([...new Set(key.chapters.map((c: Json) => style(c.title)))], ['answerKeyHeading']);
  const answers = key.chapters.flatMap((c: Json) => [...c.mcqs.flatMap((m: Json) => [m.answer, m.explanation]), ...c.qna.map((q: Json) => q.modelAnswer)]).filter((r: Json | null) => r !== null);
  assert.ok(answers.length > 0);
  assert.deepEqual([...new Set(answers.map(style))], ['answerKey']);
  const [contents] = partsOf(input, 'contents');
  assert.deepEqual([...new Set(contents.entries.filter((e: Json) => e.level === 'section').map((e: Json) => style(e.text)))], ['contentsSection']);
  assert.deepEqual([...new Set(contents.entries.filter((e: Json) => e.level !== 'section').map((e: Json) => style(e.text)))], ['contentsChapter']);
});

test('m1 AC6: the spacing steps and every colour\'s RGB and CMYK values are the theme\'s tokens', () => {
  const input = compose(sampleContent('en'), 'screen');
  assert.deepEqual(
    { ...input.spacingMm, steps: [...input.spacingMm.steps] },
    { steps: [1.5, 3, 4.5, 6, 9, 12, 18], radius: 2, ruleHair: 0.25, rule: 0.5, ruleBar: 1.5, writeLine: 8 },
  );
  assert.deepEqual(
    Object.fromEntries(Object.entries(input.colours).map(([name, c]) => [name, [c.rgb, [...c.cmyk]]])),
    {
      ink: ['#000000', [0, 0, 0, 100]],
      paper: ['#FFFFFF', [0, 0, 0, 0]],
      accent: ['#0B5C63', [89, 7, 0, 61]],
      accentTint: ['#E2F0F0', [6, 0, 0, 6]],
      key: ['#F4B740', [0, 25, 74, 4]],
      keyTint: ['#FDF1D8', [0, 5, 15, 1]],
      write: ['#EBEBEB', [0, 0, 0, 8]],
      rule: ['#7A7A7A', [0, 0, 0, 52]],
    },
  );
});

// p6-f03-05b-match-the-approved-course-layout.m1-gathered (AC1, AC3, AC4): written first. The English wordings are the approved
// sample's (design/book-themes/course-workbook/sample-screen.html, pages 4, 5, 7-9 and 25), word for word.

type FixedKey = Parameters<typeof t>[0];

/** The side note of each extra on the sample's pages 7-9: its ground, label and text (the worksheet's opens with its instructions). */
const SAMPLE_NOTES: Record<string, [variant: string, label: string, text: string]> = {
  tips: ['tip', 'How to use these', 'Pick one tip and try it this week. Come back to the others next week.'],
  worksheet: ['tip', 'Worksheet', 'Fill this in before you touch a single item. Write straight onto the page, or copy it into a notebook.'],
  mcqs: ['tip', 'Answers', 'Check your answers in the answer key at the back of the book.'],
  qna: ['tip', 'Your own words', 'Write two or three sentences for each. A model answer is in the answer key.'],
  checklist: ['key-point', 'Next step', 'Any \u201cNot yet\u201d? Read that section again before you move on.'],
};

test('p6-f03-05b.m1 AC1: each extra carries the side note the sample gives it, in the book\'s language; the checklist\'s is a key point', () => {
  const input = compose(sampleContent('en'), 'screen');
  const [first] = partsOf(input, 'chapter');
  assert.deepEqual(Object.fromEntries((first.extras as Json[]).map((e) => [e.kind, [e.note.variant, e.note.label.text, e.note.text.text]])), SAMPLE_NOTES);
  for (const lang of ['en', 'hi'] as const) {
    const content = sampleContent(lang);
    for (const [i, chapter] of partsOf(compose(content, 'screen'), 'chapter').entries()) {
      for (const e of chapter.extras as Json[]) {
        const label = e.kind === 'worksheet' ? t('book.extras.worksheet', lang) : t(`book.note.${e.kind}.label` as FixedKey, lang);
        const instructions = e.kind === 'worksheet' ? content.body.chapters[i].extras.worksheet.instructions : undefined;
        const text = [instructions, t(`book.note.${e.kind}` as FixedKey, lang)].filter((x) => x !== undefined).join(' ');
        assert.deepEqual(plain(e.note), { variant: e.kind === 'checklist' ? 'key-point' : 'tip', label, text }, `${lang} chapter ${i + 1} ${e.kind}`);
        assert.deepEqual([e.note.label.lang, e.note.text.lang], [lang, lang]);
      }
    }
  }
  // A worksheet with no instructions has the fixed sentence alone.
  const content = sampleContent('en');
  delete content.body.chapters[0].extras.worksheet.instructions;
  const worksheet = (partsOf(compose(content, 'screen'), 'chapter')[0].extras as Json[]).find((e) => e.kind === 'worksheet');
  assert.equal(worksheet!.note.text.text, 'Write straight onto the page, or copy it into a notebook.');
});

test('p6-f03-05b.m1 AC1: the answer key opens with the sample\'s line, a sentence for each kind of answer it holds', () => {
  const key = (content: Json) => partsOf(compose(content, 'screen'), 'answer-key')[0];
  assert.equal(key(sampleContent('en')).note.text, 'Quiz answers are letters. The questions and answers section shows a model answer; your own words may differ.');
  const quizOnly = sampleContent('en');
  for (const c of quizOnly.body.chapters) delete c.extras.qna;
  assert.equal(key(quizOnly).note.text, 'Quiz answers are letters.');
  const questionsOnly = sampleContent('en');
  for (const c of questionsOnly.body.chapters) delete c.extras.mcqs;
  assert.equal(key(questionsOnly).note.text, 'The questions and answers section shows a model answer; your own words may differ.');
  // One chapter with a quiz is enough for its sentence.
  const mixed = sampleContent('en');
  mixed.body.chapters.forEach((c: Json, i: number) => (i === 2 ? delete c.extras.qna : delete c.extras.mcqs));
  assert.equal(key(mixed).note.text, 'Quiz answers are letters. The questions and answers section shows a model answer; your own words may differ.');
  const hi = key(sampleContent('hi'));
  assert.deepEqual([hi.note.text, hi.note.style, hi.note.lang], [`${t('book.answerKey.note.mcqs', 'hi')} ${t('book.answerKey.note.qna', 'hi')}`, 'answerKey', 'hi']);
});

test('p6-f03-05b.m1 AC3: the extras line is the sample\'s short one: commas in the contents, "and" before the last on the opener', () => {
  const lines = (content: Json) => {
    const input = compose(content, 'screen');
    const [contents] = partsOf(input, 'contents');
    return partsOf(input, 'chapter').map((c) => [contents.entries.find((e: Json) => e.target === c.id).extras?.text.text ?? null, c.openerExtras?.text ?? null]);
  };
  for (const pair of lines(sampleContent('en'))) assert.deepEqual(pair, ['Tips, worksheet, quiz, questions, self check', 'Tips, worksheet, quiz, questions and self check']);
  const some = sampleContent('en');
  const [a, b, c, d] = some.body.chapters;
  for (const kind of ['tips', 'qna']) delete a.extras[kind];
  for (const kind of ['worksheet', 'mcqs', 'checklist']) delete b.extras[kind];
  for (const kind of ['tips', 'worksheet', 'mcqs', 'checklist']) delete c.extras[kind];
  d.extras = {};
  assert.deepEqual(lines(some), [
    ['Worksheet, quiz, self check', 'Worksheet, quiz and self check'],
    ['Tips, questions', 'Tips and questions'],
    ['Questions', 'Questions'],
    [null, null],
  ]);
  assert.deepEqual(lines(sampleContent('hi')), [['सुझाव, कार्यपत्रक, प्रश्नोत्तरी, प्रश्न, आत्म-जाँच', 'सुझाव, कार्यपत्रक, प्रश्नोत्तरी, प्रश्न और आत्म-जाँच']]);
});

test('p6-f03-05b.m1 AC4: a chapter in a theme with no opener, tip or quiz number style, or an answer key with no answer number style, fails at compose, naming it', () => {
  const input = compose(richContent(), 'screen');
  const chapters = partsOf(input, 'chapter') as Part[];
  const key = partsOf(input, 'answer-key') as Part[];
  for (const [name, parts] of [['openerNumber', chapters], ['tipNumber', chapters], ['quizNumber', chapters], ['answerKeyNumber', key]] as const) {
    const theme: Theme<'chapter-opener' | 'section-figure', never> = { ...course, stylesFor: (script) => stylesWithout(course.stylesFor(script), [name]) as ReturnType<Theme['stylesFor']> };
    assert.throws(() => composeBook(sampleContent('en') as BookContent, 'screen', theme, new Map(), () => ({ parts, entries: [] })), new RegExp(`"${name}"`), name);
    assert.doesNotThrow(() => composeBook(sampleContent('en') as BookContent, 'screen', course, new Map(), () => ({ parts, entries: [] })));
  }
});
