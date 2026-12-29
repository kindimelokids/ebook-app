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
    assert.equal(group.title.text, source.title);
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
    assert.equal(chapter.label.text, t('book.chapter', lang, { n: 1 }));
    assert.equal(key.title.text, t('book.answerKey', lang));
    assert.equal(copyright.line.text, t('book.copyright', lang, { year: content.copyrightPage.year, author: content.cover.author }));
    assert.equal(chapter.summary.label.text, t('book.summary', lang));
    assert.equal(chapter.extras[0].heading.text, t('book.extras.tips', lang));
  }
  const hi = compose(sampleContent('hi'), 'screen');
  assert.equal(partsOf(hi, 'contents')[0].title.text, 'विषय-सूची');
  assert.equal(partsOf(hi, 'chapter')[0].label.text, 'अध्याय 1');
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
  const withDisclaimer = { ...content, disclaimerPage: { addedBecause: 'tick', wordings: [] } };
  assert.throws(() => compose(withDisclaimer, 'screen'), /disclaimer/);
});
