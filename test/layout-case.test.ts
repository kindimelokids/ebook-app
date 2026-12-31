// p6-f05-04-lay-out-case-book, written first. `layout` composes a reference / case book in the case theme (A4): the shared front
// pages, chapters by category with each title in a bar on its first case page, one page a case with its photo and seven parts under
// the book's heading set, in English or Hindi, extras after each chapter's last case, then the answer key (feature-05 §A, §C, §F-§H).
// No engine here: what `render` draws is in test/render-case.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { compose, imagePlaces, type Colour, type Part, type RenderInput, type Run } from '../src/modules/layout/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import { course } from '../src/modules/layout/themes/course.ts';
import { asGeneral, caseSample, CASE_CREATED_AT, TWO_DOSE_TABLES, withChapterTitle, withExtras, withTreatment, withTreatmentTable } from './helpers/case-book.ts';

type Json = Record<string, any>;

const make = (content: Json, pictures?: ReadonlyMap<string, Uint8Array>): RenderInput => compose(content as BookContent, 'screen', pictures);
const partsOf = (input: RenderInput, kind: string) => input.parts.filter((p) => p.kind === kind) as Json[];
const pxAt300 = (mm: number) => Math.round((mm * 300) / 25.4);
const inch = (n: number) => n * 25.4;
const PT = 72 / 25.4;

/** Every object in `node` holding `key`, depth first. */
function every(node: unknown, key: string, found: Json[] = []): Json[] {
  if (Array.isArray(node)) node.forEach((n) => every(n, key, found));
  else if (node !== null && typeof node === 'object') {
    if (key in node) found.push(node as Json);
    Object.values(node).forEach((n) => every(n, key, found));
  }
  return found;
}
const runsOf = (node: unknown) => every(node, 'style').filter((r) => 'text' in r && 'lang' in r) as Run[];

const MEDICAL_EN = ['Complaints', 'Diagnosis', 'Investigations', 'Treatment', 'Advice', 'Follow-up', 'Complications'];
const GENERAL_EN = ['Situation', 'What it is', 'How to check', 'What to do', 'Advice', 'When to review', 'What can go wrong'];
const MEDICAL_KEYS = ['complaints', 'diagnosis', 'investigations', 'treatment', 'advice', 'followUp', 'complications'].map((k) => `case.heading.medical.${k}` as Key);
const GENERAL_KEYS = ['situation', 'whatItIs', 'howToCheck', 'whatToDo', 'advice', 'whenToReview', 'whatCanGoWrong'].map((k) => `case.heading.general.${k}` as Key);

const BOOKS = () => [caseSample('en'), caseSample('hi'), asGeneral(caseSample('en')), asGeneral(caseSample('hi'))];

test('the fixtures are valid case content under schema 1.1', () => {
  for (const content of [...BOOKS(), withTreatment(caseSample('en'), 6), withChapterTitle(caseSample('en'), 'x'.repeat(200)), withExtras(caseSample('en'), ['tips', 'checklist']), withExtras(caseSample('hi'), [])]) {
    assert.deepEqual(validate(content, CASE_CREATED_AT), { valid: true });
  }
});

test('AC1: the parts come in feature-05 AC1 order, the disclaimer page when the content holds one, in English and in Hindi', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = caseSample(lang);
    const kinds = make(content).parts.map((p) => p.kind);
    const chapters = content.body.chapters.length;
    assert.deepEqual(kinds, ['cover', 'title-page', 'copyright', 'disclaimer', 'contents', ...Array(chapters).fill('case-chapter'), 'answer-key', 'back-cover'], lang);
    assert.deepEqual(make(asGeneral(content)).parts.map((p) => p.kind), kinds.filter((k) => k !== 'disclaimer'), `${lang}: no disclaimer page when the content holds none`);
    // Neither covers, title, copyright, disclaimer, contents nor back cover carry a page number (AC7); the body's pages do.
    for (const part of make(content).parts) assert.equal(part.folio, part.kind === 'case-chapter' || part.kind === 'answer-key', part.kind);
  }
});

test('AC1: the disclaimer page carries the content\'s wording, in the case theme\'s heading and body styles', () => {
  const content = caseSample('en');
  const input = make(content);
  const [disclaimer] = partsOf(input, 'disclaimer');
  const [wording] = content.disclaimerPage.wordings;
  assert.deepEqual(disclaimer.wordings.map((w: Json) => [w.kind, w.heading.text, w.paragraphs.map((p: Run) => p.text)]), [['medical', wording.heading, wording.paragraphs]]);
  assert.deepEqual(input.styles[disclaimer.wordings[0].heading.style as keyof RenderInput['styles']].family, ['Georgia'], 'the heading in the case theme\'s display face');
  assert.deepEqual(input.styles[disclaimer.wordings[0].paragraphs[0].style as keyof RenderInput['styles']].family, ['Avenir Next'], 'the paragraphs in its body face');
});

test('AC1: each chapter is one part, its title for the bar on its first case page, no opener and no opener picture; its cases then its extras', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    const chapters = partsOf(input, 'case-chapter');
    assert.equal(chapters.length, content.body.chapters.length);
    chapters.forEach((chapter, i) => {
      const source = content.body.chapters[i];
      assert.equal(chapter.title.text, source.title);
      assert.equal(chapter.kicker.text, t('book.chapter', content.profile.language.code, { n: i + 1 }));
      assert.ok(!('image' in chapter) && !('intro' in chapter) && !('numeral' in chapter), 'a case chapter has no opener page');
      assert.deepEqual(chapter.cases.map((c: Json) => c.title.text), source.cases.map((c: Json) => c.title));
      assert.deepEqual(chapter.extras.map((e: Json) => e.kind), ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'].filter((k) => source.extras[k] !== undefined), 'extras in AC18 order, only those ordered');
    });
    assert.deepEqual(every(input.parts, 'placeRef').map((i) => i.placeRef).filter((p) => p !== 'cover' && p !== 'case-photo'), [], 'no place but the cover and the case photos');
  }
});

test('AC1: a case is its title, one photo and the seven parts in order, each with its blocks as the content holds them, a table as numbered lines', () => {
  const content = caseSample('en');
  const chapters = partsOf(make(content), 'case-chapter');
  chapters.forEach((chapter, i) =>
    chapter.cases.forEach((c: Json, j: number) => {
      const source = content.body.chapters[i].cases[j];
      assert.equal(c.photo.placeRef, 'case-photo');
      assert.equal(c.photo.asset, source.photo.asset);
      assert.equal(c.parts.length, 7);
      c.parts.forEach((part: Json, k: number) => {
        const shown = part.blocks.map((b: Json) =>
          b.kind === 'paragraph' ? { kind: 'paragraph', text: b.text.text }
          : b.kind === 'list' ? { kind: 'list', items: b.items.map((r: Run) => r.text) }
          : { kind: 'numbered', lines: b.lines.map((l: Json) => [l.number.text, ...l.cells.map((r: Run) => r.text)]) });
        // A table is set as the style-spec's Treatment row sets it: one numbered line a row, its cells in order (round 1, High 1).
        const expected = source.parts[k].map((b: Json) => (b.kind === 'table' ? { kind: 'numbered', lines: b.rows.map((row: string[], n: number) => [`${n + 1}.`, ...row]) } : b));
        assert.deepEqual(shown, expected, `chapter ${i + 1}, case ${j + 1}, part ${k + 1}`);
      });
    }),
  );
});

test('AC1, round 1 High 1: a case table is the Treatment row\'s numbered lines (style-spec §Case page, row 4): no header line, the dose bold, each row a body line', () => {
  const input = make(withTreatment(caseSample('en'), 4));
  const [chapter] = partsOf(input, 'case-chapter');
  const [table] = chapter.cases[0].parts[3].blocks;
  assert.equal(table.kind, 'numbered');
  assert.ok(!('columns' in table), 'the column names are not drawn: the approved Treatment row has none');
  assert.deepEqual(table.lines.map((l: Json) => [l.number.style, ...l.cells.map((r: Run) => r.style)]), Array(4).fill(['body', 'body', 'caseDose', 'body']));
  // A line of the dose costs what a line of the body costs, so a row takes one of the row's five lines (page-fit README §AC3).
  const { body, caseDose } = input.styles as Record<string, Json>;
  assert.deepEqual([caseDose.sizePt, caseDose.lineHeight, caseDose.family, caseDose.weight], [body.sizePt, body.lineHeight, body.family, 700]);
});

test('M4: the last part, and only it, is on the alert ground: Complications, or What can go wrong (style-spec §Case page, row 7)', () => {
  for (const content of BOOKS()) {
    const keys = content.profile.caseHeadingSet === 'medical' ? MEDICAL_KEYS : GENERAL_KEYS;
    for (const chapter of partsOf(make(content), 'case-chapter')) {
      for (const c of chapter.cases) {
        assert.deepEqual(c.parts.map((p: Json) => p.alert), [false, false, false, false, false, false, true]);
        assert.equal(c.parts.find((p: Json) => p.alert).heading.text, t(keys[6], content.profile.language.code));
      }
    }
  }
});

test('round 1 High 2: the chapter bar and band carry the title in a second style that holds two lines in the band with the kicker', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    const line = (style: string) => {
      const s = (input.styles as Record<string, Json>)[style];
      return (s.sizePt * s.lineHeight) / PT;
    };
    for (const chapter of partsOf(input, 'case-chapter')) {
      const band = chapter.frame.bandMm;
      for (const [words, kicker, title, long] of [[chapter, 'chapterKicker', 'chapterTitle', 'chapterTitleLong'], [chapter.band, 'bandKicker', 'bandTitle', 'bandTitleLong']] as const) {
        assert.deepEqual([words.kicker.style, words.title.style, words.titleLong.style], [kicker, title, long]);
        assert.equal(words.titleLong.text, words.title.text);
        assert.ok(line(kicker) + line(title) <= band, `${title}: one line with the kicker fits the band`);
        assert.ok(line(kicker) + 2 * line(long) <= band, `${long}: two lines with the kicker fit the band`);
        assert.ok(line(long) < line(title));
      }
    }
  }
});

test('AC1: the contents list every chapter and every case under it, then the answer key, each pointing at a part that is there', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    const [contents] = partsOf(input, 'contents');
    const chapters = partsOf(input, 'case-chapter');
    const expected: [string, string][] = chapters.flatMap((chapter) => [
      ['chapter', chapter.title.text] as [string, string],
      ...chapter.cases.map((c: Json) => ['section', c.title.text] as [string, string]),
    ]);
    expected.push(['answer-key', t('book.answerKey', content.profile.language.code)]);
    assert.deepEqual(contents.entries.map((e: Json) => [e.level, e.text.text]), expected);
    const ids = new Set([...chapters.map((c) => c.id), ...chapters.flatMap((c) => c.cases.map((k: Json) => k.id)), ...chapters.flatMap((c) => c.extras.map((e: Json) => e.id)), ...partsOf(input, 'answer-key').map((a) => a.id)]);
    assert.equal(ids.size, chapters.length + chapters.reduce((n, c) => n + c.cases.length + c.extras.length, 0) + 1, 'every id is unique in the book');
    for (const entry of every(contents.entries, 'target')) assert.ok(ids.has(entry.target), `the entry's target ${entry.target} is in the book`);
    // Cases are numbered through the book, as their pages show them ("Case 5").
    assert.deepEqual(contents.entries.filter((e: Json) => e.level === 'section').map((e: Json) => e.number), chapters.flatMap((c) => c.cases).map((_: Json, k: number) => String(k + 1)));
  }
});

test('AC1: no answer is printed with its question; the answer key groups each chapter\'s answers under its title', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    const lang = content.profile.language.code;
    for (const chapter of partsOf(input, 'case-chapter')) {
      for (const extra of chapter.extras) assert.ok(every(extra, 'answer').length === 0 && every(extra, 'modelAnswer').length === 0, 'no answer in the extras');
    }
    const [key] = partsOf(input, 'answer-key');
    assert.deepEqual(
      key.chapters.map((c: Json) => c.title.text),
      content.body.chapters.map((c: Json, i: number) => t('book.chapter.runningHead', lang, { n: i + 1, title: c.title })),
    );
    key.chapters.forEach((group: Json, i: number) => {
      const extras = content.body.chapters[i].extras;
      assert.deepEqual(group.mcqs.map((m: Json) => m.answer.text), extras.mcqs.map((m: Json) => t(`book.option.${m.answer + 1}` as Key, lang)));
      assert.deepEqual(group.qna.map((q: Json) => q.modelAnswer.text), extras.qna.map((q: Json) => q.modelAnswer));
    });
  }
  // With no MCQs and no QnA there is no answer key, and none in the contents.
  const input = make(withExtras(caseSample('en'), ['tips', 'worksheet', 'checklist']));
  assert.deepEqual(partsOf(input, 'answer-key'), []);
  assert.ok(!partsOf(input, 'contents')[0].entries.some((e: Json) => e.level === 'answer-key'));
});

test('AC1: the page is A4, and the running heads name the book and the chapter, or the answer key', () => {
  const content = caseSample('en');
  const input = make(content);
  assert.deepEqual([input.page.widthMm, input.page.heightMm], [210, 297], 'A4 (feature-05 AC24)');
  for (const chapter of partsOf(input, 'case-chapter')) assert.deepEqual([chapter.runningHead.left.text, chapter.runningHead.right.text], [content.cover.title, chapter.title.text]);
  const [key] = partsOf(input, 'answer-key');
  assert.deepEqual([key.runningHead.left.text, key.runningHead.right.text], [content.cover.title, t('book.answerKey', 'en')]);
});

test('AC2: the seven headings are feature-05 AC13\'s set, medical or general, in the book\'s language, from languages', () => {
  const sets: [Json, Key[], string[] | null][] = [
    [caseSample('en'), MEDICAL_KEYS, MEDICAL_EN],
    [asGeneral(caseSample('en')), GENERAL_KEYS, GENERAL_EN],
    [caseSample('hi'), MEDICAL_KEYS, null],
    [asGeneral(caseSample('hi')), GENERAL_KEYS, null],
  ];
  for (const [content, keys, english] of sets) {
    const lang = content.profile.language.code;
    const words = keys.map((k) => t(k, lang));
    if (english) assert.deepEqual(words, english, 'the English words are AC13\'s');
    else for (const [i, word] of words.entries()) assert.match(word, /\p{Script=Devanagari}/u, `the Hindi heading ${keys[i]} is Hindi: ${word}`);
    for (const chapter of partsOf(make(content), 'case-chapter')) {
      for (const c of chapter.cases) assert.deepEqual(c.parts.map((p: Json) => [p.heading.text, p.heading.lang]), words.map((w) => [w, lang]));
    }
  }
});

test('AC2: a heading with no wording for the book\'s language fails naming the key; it never falls back to another language', () => {
  for (const [content, key] of [[caseSample('en'), MEDICAL_KEYS[0]], [asGeneral(caseSample('en')), GENERAL_KEYS[0]]] as const) {
    const marathi = structuredClone(content);
    marathi.profile.language = { code: 'mr', script: 'Deva', direction: 'ltr' };
    assert.throws(() => make(marathi), (e: Error) => e.message.includes(`"${key}"`) && e.message.includes('"mr"'), key);
  }
});

test('AC3: imagePlaces lists the case template\'s cover and case photo with their pixel sizes at 300 ppi', () => {
  const textWidth = 210 - 2 * inch(0.8);
  assert.deepEqual(imagePlaces('reference-case-book', 'screen'), [
    { placeRef: 'cover', widthPx: pxAt300(inch(6.67)), heightPx: pxAt300(inch(6)) },
    { placeRef: 'case-photo', widthPx: pxAt300(textWidth), heightPx: pxAt300(inch(2)) },
  ]);
  assert.deepEqual(imagePlaces('course', 'screen').map((p) => p.placeRef), ['cover', 'chapter-opener', 'section-figure'], 'the Course places are unchanged');
});

test('AC3: each case photo is in its place at the place\'s size; given, its bytes are carried; not made yet, it is an empty frame of that size', () => {
  const content = caseSample('en');
  const places = new Map(imagePlaces('reference-case-book', 'screen').map((p) => [p.placeRef, p]));
  const bytes = new Uint8Array([1, 2, 3]);
  const first = content.body.chapters[0].cases[0].photo.asset;
  const input = make(content, new Map([[first, bytes]]));
  const photos = partsOf(input, 'case-chapter').flatMap((c) => c.cases.map((k: Json) => k.photo));
  assert.equal(photos.length, content.body.chapters.reduce((n: number, c: Json) => n + c.cases.length, 0), 'one photo a case');
  for (const photo of photos) {
    assert.deepEqual([photo.widthPx, photo.heightPx], [places.get('case-photo')!.widthPx, places.get('case-photo')!.heightPx]);
    assert.deepEqual(photo.bytes, photo.asset === first ? bytes : null);
  }
});

test('AC3: each case names its part in the book for an overflow, and carries the template\'s fixed boxes: the title\'s and the seven rows\'', () => {
  for (const content of BOOKS()) {
    partsOf(make(content), 'case-chapter').forEach((chapter, i) => {
      chapter.cases.forEach((c: Json, j: number) => assert.deepEqual(c.partRef, { kind: 'case', chapter: i, case: j }));
      // The seven rows' heights are in the ratio `--case-rows` sets, the same on every case page (style-spec §Case page).
      assert.deepEqual(chapter.frame.rowShares, [1.15, 0.8, 1, 1.3, 1.1, 0.7, 1]);
      assert.equal(chapter.frame.bandMm, inch(0.72));
      assert.equal(chapter.frame.labelMm, inch(1.4));
      assert.ok(chapter.frame.titleMm > 0);
    });
  }
});

test('AC4: every text style of 24 pt or below is 100% black ink, or white reversed out of a ground; each colour has an RGB and a CMYK value', () => {
  const INK: Colour = { rgb: '#000000', cmyk: [0, 0, 0, 100] };
  for (const content of BOOKS()) {
    const input = make(content);
    for (const [name, style] of Object.entries(input.styles)) {
      if (style.sizePt > 24) continue;
      if (style.reversedOn) assert.deepEqual(style.colour, { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] }, `${name} is reversed out of its ground, no ink`);
      else assert.deepEqual(style.colour, INK, `${name} (${style.sizePt} pt) is 100% black`);
    }
    for (const [name, colour] of Object.entries(input.colours)) {
      assert.match(colour!.rgb, /^#[0-9A-F]{6}$/, name);
      assert.equal(colour!.cmyk.length, 4, name);
      for (const v of colour!.cmyk) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100, `${name}: ${v}`);
    }
  }
});

test('AC4: the case theme\'s colours are the tokens\' (navy ground, orange mark, red alert), none of the course theme\'s', () => {
  const input = make(caseSample('en'));
  assert.equal(input.colours.accent.rgb, '#14284B', 'navy carries structure');
  assert.equal(input.colours.key.rgb, '#F0A03C', 'the accent rule');
  assert.equal(input.colours.alert?.rgb, '#A8201A', 'complications');
  assert.equal(input.styles.coverTitle.reversedOn?.rgb, '#14284B', 'the covers are navy');
  const text = JSON.stringify(input);
  for (const value of ['Charter', ...Object.entries(course.colours).filter(([n]) => !['ink', 'paper'].includes(n)).map(([, c]) => c.rgb)]) assert.ok(!text.includes(value), `the course theme's ${value}`);
});

test('AC4: two case books in the same language compose with identical style values: the theme\'s tokens', () => {
  for (const [a, b] of [[caseSample('en'), asGeneral(withExtras(caseSample('en'), ['tips']))], [caseSample('hi'), asGeneral(caseSample('hi'))]]) {
    const [x, y] = [make(a), make(b)];
    for (const key of ['page', 'colours', 'styles', 'fonts', 'spacingMm'] as const) assert.deepEqual(x[key], y[key], key);
    assert.deepEqual(partsOf(x, 'case-chapter')[0].frame, partsOf(y, 'case-chapter')[0].frame);
  }
});

test('AC5: the RenderInput carries the book\'s language and direction at book level and on every run', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = make(caseSample(lang));
    assert.deepEqual(input.language, { code: lang, dir: 'ltr' });
    const runs = runsOf(input.parts);
    assert.ok(runs.length > 100);
    for (const run of runs) assert.deepEqual([run.lang, run.dir], [lang, 'ltr'], run.text);
  }
});

test('AC5: Hindi is set in the faces the Indian-language tokens name, before the case theme\'s two faces; English in those two', () => {
  const en = make(caseSample('en'));
  const hi = make(caseSample('hi'));
  const display = ['coverTitle', 'chapterTitle', 'caseTitle', 'sectionHeading', 'extrasHeading'] as const;
  const text = ['body', 'casePartHeading', 'runningHead', 'question'] as const;
  for (const name of display) {
    assert.deepEqual(en.styles[name].family, ['Georgia'], name);
    assert.deepEqual(hi.styles[name].family, ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Georgia'], name);
  }
  for (const name of text) {
    assert.deepEqual(en.styles[name].family, ['Avenir Next'], name);
    assert.deepEqual(hi.styles[name].family, ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'], name);
  }
  for (const name of display) assert.equal(en.styles[name].weight, 700, `${name}: the display face's bold`);
  for (const input of [en, hi]) {
    const families = new Set(input.fonts.map((f) => f.family));
    for (const style of Object.values(input.styles)) for (const family of style.family) assert.ok(families.has(family), `a file for ${family}`);
    for (const font of input.fonts) assert.ok(isAbsolute(font.path) && /\.(ttf|otf|ttc)$/.test(font.path), font.path);
  }
  assert.ok(Object.values(hi.styles).every((s) => !s.italic), 'Devanagari has no italic');
});

test('compose still refuses a type it does not lay out yet, naming it', () => {
  const content = caseSample('en');
  assert.throws(() => make({ ...content, profile: { ...content.profile, type: 'picture-book' } }), /picture-book/);
  assert.throws(() => imagePlaces('picture-book' as never, 'screen'), /picture-book/);
});

test('the case template is the shared front matter with the case body: a case-chapter part is drawn with every style render reads for it', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    for (const name of ['folio', 'bandKicker', 'bandTitle', 'chapterKicker', 'chapterTitle', 'caseNumber', 'caseTitle', 'casePartHeading', 'body', 'tableText', 'tableHeader', 'calloutLabel', 'calloutText'] as const) {
      assert.ok(input.styles[name], `the case theme carries ${name}`);
    }
    const kinds = new Set(input.parts.map((p: Part) => p.kind));
    assert.ok(!kinds.has('chapter'), 'no Course chapter in a case book');
  }
});

// ---- p6-f05-04-lay-out-case-book.f1-case-table-shape, round 1 High 1 (owner-delegated 2026-12-31: recommended option): a Treatment
// line keeps the approved form, drug, the dose bold, a note, with no header; a cell whose column is not the dose or the note by one of
// their usual names is printed with its column's name before it, so two doses are never told apart by a name the page does not show.

/** The Treatment row's numbered lines of the first case, each as [number, label or null, cell, label or null, cell, ...]. */
const treatmentLines = (content: Json): (string | null)[][] => {
  const [chapter] = partsOf(make(content), 'case-chapter');
  const numbered = (chapter.cases[0].parts[3].blocks as Json[]).filter((b) => b.kind === 'numbered');
  return numbered.flatMap((b) => b.lines.map((l: Json) => [l.number.text, ...l.cells.flatMap((c: Run, k: number) => [l.labels?.[k]?.text ?? null, c.text])]));
};
const table = (columns: string[], ...rows: string[][]) => ({ kind: 'table', columns, rows });

test('f1 H1: each of the reviewer\'s three two-dose tables prints its second and third column\'s names before their cells, in the book\'s language', () => {
  for (const { lang, table: t, labels } of TWO_DOSE_TABLES) {
    const content = withTreatmentTable(caseSample(lang), t);
    assert.deepEqual(validate(content as BookContent, CASE_CREATED_AT), { valid: true });
    assert.deepEqual(treatmentLines(content), t.rows.map((row: string[], n: number) => [`${n + 1}.`, null, row[0], labels[0], row[1], labels[1], row[2]]), labels.join(' '));
    const [chapter] = partsOf(make(content), 'case-chapter');
    const [line] = chapter.cases[0].parts[3].blocks[0].lines;
    assert.deepEqual(line.cells.map((c: Run) => c.style), ['body', 'caseDose', 'body'], 'the dose is still the bold cell');
    assert.deepEqual(line.labels.map((r: Run | null) => r?.style ?? null), [null, 'casePartHeading', 'casePartHeading'], 'a label is small, as a part heading');
    assert.deepEqual(line.labels.filter(Boolean).map((r: Run) => [r.lang, r.dir]), [[lang, 'ltr'], [lang, 'ltr']]);
  }
});

test('f1 H1: a drug / dose / note table under the usual names prints no label, in English and in Hindi, so the approved line is unchanged', () => {
  for (const lang of ['en', 'hi'] as const) {
    const [chapter] = partsOf(make(caseSample(lang)), 'case-chapter');
    const lines = chapter.cases.flatMap((c: Json) => c.parts[3].blocks.filter((b: Json) => b.kind === 'numbered').flatMap((b: Json) => b.lines));
    assert.ok(lines.length >= 2, `${lang}: the sample's Treatment tables`);
    for (const line of lines) assert.ok(!('labels' in line), `${lang}: ${JSON.stringify(line.cells.map((c: Run) => c.text))}`);
  }
  const usual = [
    ['Medicine or measure', 'Dose', 'Note'], ['Drug', 'dosage', 'notes'], ['Medicine', ' DOSE ', 'Note'],
    ['दवा', 'खुराक', 'टिप्पणी'], ['दवा', 'ख़ुराक', 'नोट'], ['दवा', '\u0959\u0941\u0930\u093E\u0915', 'टिप्पणी'], ['दवा', 'मात्रा', 'टिप्पणी'], ['दवा', 'डोज़', 'नोट'], ['दवा', 'डोज', 'नोट'],
  ];
  for (const columns of usual) {
    const lines = treatmentLines(withTreatmentTable(caseSample('en'), table(columns, ['Zinc', '20 mg a day', 'for 10 days'])));
    assert.deepEqual(lines, [['1.', null, 'Zinc', null, '20 mg a day', null, 'for 10 days']], columns.join(' / '));
  }
});

test('f1 H1: a usual name only counts in its own place: a note name over the dose, a dose name over the note, and a fourth column are labelled', () => {
  const lines = (columns: string[], row: string[]) => treatmentLines(withTreatmentTable(caseSample('en'), table(columns, row)))[0];
  assert.deepEqual(lines(['Medicine', 'Note', 'Dose'], ['Zinc', 'with food', '20 mg']), ['1.', null, 'Zinc', 'Note:', 'with food', 'Dose:', '20 mg']);
  assert.deepEqual(lines(['Medicine', 'Dose', 'Dose'], ['Paracetamol', '500 mg', '120 mg']), ['1.', null, 'Paracetamol', null, '500 mg', 'Dose:', '120 mg']);
  assert.deepEqual(lines(['Medicine', 'Adult dose', 'Note'], ['Paracetamol', '500 mg', 'with food']), ['1.', null, 'Paracetamol', 'Adult dose:', '500 mg', null, 'with food']);
  assert.deepEqual(lines(['Medicine', 'Dose', 'Note', 'Child dose'], ['Paracetamol', '500 mg', 'with food', '120 mg']), ['1.', null, 'Paracetamol', null, '500 mg', null, 'with food', 'Child dose:', '120 mg']);
  assert.deepEqual(lines(['Medicine', 'Dose:', 'Child:'], ['Paracetamol', '500 mg', '120 mg']), ['1.', null, 'Paracetamol', null, '500 mg', 'Child:', '120 mg'], 'a name ending in a colon is read without it and shown with one');
  assert.deepEqual(lines(['Medicine', '', ' '], ['Paracetamol', '500 mg', 'with food']), ['1.', null, 'Paracetamol', null, '500 mg', null, 'with food'], 'an empty name has nothing to show');
});

test('f1 round 1 Low 4: a general book\'s What to do is the writer\'s list of steps, drawn as bullets: no general part holds a table or a numbered line', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = asGeneral(caseSample(lang));
    const cases = (content.body.chapters as Json[]).flatMap((c) => c.cases);
    assert.ok(cases.some((c: Json) => c.parts[3].some((b: Json) => b.kind === 'list')), `${lang}: What to do holds a list`);
    assert.ok(cases.every((c: Json) => c.parts.every((p: Json[]) => p.every((b) => b.kind !== 'table'))), `${lang}: no table`);
    for (const chapter of partsOf(make(content), 'case-chapter')) {
      for (const c of chapter.cases) for (const part of c.parts) assert.ok(part.blocks.every((b: Json) => b.kind !== 'numbered'), `${lang}: ${part.heading.text}`);
    }
  }
});

test('f1.f1 AC4 (Low 3): a name ending in a full stop or the visarga is read without it, as one ending in a colon: a usual name prints bare, another gets one colon', () => {
  const lines = (columns: string[], row: string[]) => treatmentLines(withTreatmentTable(caseSample('en'), table(columns, row)))[0];
  assert.deepEqual(lines(['Medicine', 'Dose.', 'Child.'], ['Paracetamol', '500 mg', '120 mg']), ['1.', null, 'Paracetamol', null, '500 mg', 'Child:', '120 mg']);
  assert.deepEqual(lines(['दवा', 'खुराकः', 'टिप्पणीः'], ['पैरासिटामोल', '500 एमजी', 'खाने के बाद']), ['1.', null, 'पैरासिटामोल', null, '500 एमजी', null, 'खाने के बाद']);
  assert.deepEqual(lines(['दवा', 'बड़ों के लिएः', 'बच्चों के लिए :'], ['पैरासिटामोल', '500 एमजी', '120 एमजी']), ['1.', null, 'पैरासिटामोल', 'बड़ों के लिए:', '500 एमजी', 'बच्चों के लिए:', '120 एमजी']);
  assert.deepEqual(lines(['Medicine', 'Adult dose.:', 'Note'], ['Paracetamol', '500 mg', 'with food']), ['1.', null, 'Paracetamol', 'Adult dose:', '500 mg', null, 'with food'], 'a mixed run of marks goes whole');
});
