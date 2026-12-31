// p6-f05-06-lay-out-how-to-book, written first. `layout` composes a how-to / guide in the how-to theme (6 x 9 in): the shared front
// pages, each chapter's title then its five parts under their headings, numbered steps whose optional picture closes up when it is
// not filled, then its extras, then the answer key (feature-05 §A, §D, §F-§H), in English or Hindi. No engine here: what `render`
// draws is in test/render-how-to.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { compose, imagePlaces, type Colour, type RenderInput, type Run } from '../src/modules/layout/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import { course } from '../src/modules/layout/themes/course.ts';
import { caseTheme } from '../src/modules/layout/themes/case.ts';
import { HOWTO_CREATED_AT, howToSample, withDisclaimer, withExtras, withoutFigure, withoutFigures } from './helpers/how-to-book.ts';

type Json = Record<string, any>;

const make = (content: Json, pictures?: ReadonlyMap<string, Uint8Array>): RenderInput => compose(content as BookContent, 'screen', pictures);
const partsOf = (input: RenderInput, kind: string) => input.parts.filter((p) => p.kind === kind) as Json[];
const pxAt300 = (mm: number) => Math.round((mm * 300) / 25.4);
const inch = (n: number) => n * 25.4;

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

/** The five part headings' keys, in feature-05 AC14's order. */
const PART_KEYS = ['howto.part.achieve', 'howto.part.needs', 'howto.part.steps', 'howto.part.mistakes', 'howto.part.check'] as Key[];
/** The approved sample's words for them (style-spec §Chapter pages). */
const PART_EN = ['What you will achieve', 'What you need', 'Steps', 'Common mistakes', 'How to check it worked'];

const BOOKS = () => [howToSample('en'), howToSample('hi'), withDisclaimer(howToSample('en')), withDisclaimer(howToSample('hi'))];

test('the fixtures are valid how-to content', () => {
  for (const content of [...BOOKS(), withoutFigures(howToSample('en')), withoutFigures(howToSample('hi')), withExtras(howToSample('en'), ['tips', 'checklist']), withExtras(howToSample('hi'), [])]) {
    assert.deepEqual(validate(content, HOWTO_CREATED_AT), { valid: true });
  }
});

test('AC1: the parts come in feature-05 AC1 order, the disclaimer page when the content holds one, in English and in Hindi', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = howToSample(lang);
    const chapters = content.body.chapters.length;
    const kinds = ['cover', 'title-page', 'copyright', 'contents', ...Array(chapters).fill('howto-chapter'), 'answer-key', 'back-cover'];
    assert.deepEqual(make(content).parts.map((p) => p.kind), kinds, lang);
    assert.deepEqual(make(withDisclaimer(content)).parts.map((p) => p.kind), [...kinds.slice(0, 3), 'disclaimer', ...kinds.slice(3)], `${lang}: the disclaimer page after the copyright page`);
    // Neither covers, title, copyright, disclaimer, contents nor back cover carry a page number (AC7); the body's pages do.
    for (const part of make(withDisclaimer(content)).parts) assert.equal(part.folio, part.kind === 'howto-chapter' || part.kind === 'answer-key', part.kind);
  }
});

test('AC1: the disclaimer page carries the content\'s wording, in the how-to theme\'s heading and body styles', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = withDisclaimer(howToSample(lang));
    const input = make(content);
    const [disclaimer] = partsOf(input, 'disclaimer');
    const [wording] = content.disclaimerPage.wordings;
    assert.deepEqual(disclaimer.wordings.map((w: Json) => [w.kind, w.heading.text, w.paragraphs.map((p: Run) => p.text)]), [['legal', wording.heading, wording.paragraphs]]);
    const heading = input.styles[disclaimer.wordings[0].heading.style as keyof RenderInput['styles']];
    const body = input.styles[disclaimer.wordings[0].paragraphs[0].style as keyof RenderInput['styles']];
    // The theme drew no disclaimer page: its heading is set as the theme's page headings are (26 pt heavy, the sans), its text as body text.
    assert.deepEqual([heading.sizePt, heading.weight, heading.family.at(-1)], [26, 900, 'Avenir Next']);
    assert.deepEqual([body.sizePt, body.lineHeight, body.family.at(-1)], [10.5, 1.4, 'Charter']);
  }
});

test('AC1: each chapter is its title, then the five parts in AC14\'s order under their headings, then its extras in AC18\'s order', () => {
  for (const content of BOOKS()) {
    const lang = content.profile.language.code;
    const input = make(content);
    const chapters = partsOf(input, 'howto-chapter');
    assert.equal(chapters.length, content.body.chapters.length);
    chapters.forEach((chapter, i) => {
      const source = content.body.chapters[i];
      assert.equal(chapter.title.text, source.title);
      assert.equal(chapter.numeral.text, String(i + 1));
      assert.deepEqual(['achieve', 'needs', 'steps', 'mistakes', 'check'].map((k) => chapter[k].heading.text), PART_KEYS.map((k) => t(k, lang)));
      assert.deepEqual(chapter.achieve.paragraphs.map((r: Run) => r.text), source.achieve);
      assert.deepEqual(chapter.needs.items.map((r: Run) => r.text), source.needs);
      assert.deepEqual(chapter.mistakes.items.map((r: Run) => r.text), source.mistakes);
      assert.deepEqual(chapter.check.paragraphs.map((r: Run) => r.text), source.check);
      // The steps are numbered 1, 2, ... in each chapter, each its title and text as written.
      assert.deepEqual(
        chapter.steps.steps.map((s: Json) => [s.number.text, s.title.text, s.paragraphs.map((r: Run) => r.text)]),
        source.steps.map((s: Json, j: number) => [String(j + 1), s.title, s.text]),
      );
      assert.deepEqual(chapter.extras.map((e: Json) => e.kind), ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'].filter((k) => source.extras[k] !== undefined), 'extras in AC18 order');
    });
    assert.deepEqual([...new Set(every(input.parts, 'placeRef').map((i) => i.placeRef))].sort(), ['cover', 'step-figure'], 'no place but the cover and the step pictures');
  }
});

test('AC1: the extras are headed by the template\'s words, only those ordered; no answer is printed with its question', () => {
  const content = howToSample('en');
  const [chapter] = partsOf(make(content), 'howto-chapter');
  assert.deepEqual(chapter.extras.map((e: Json) => e.heading.text), ['Tips', 'Worksheet', 'Multiple-choice questions', 'Questions and answers', 'How much did you learn?']);
  // Each extra's line under its heading, as the sample sets it: the tips' and the quiz's the template's, the worksheet's its own
  // instructions, the checklist's the tick line; the questions have none.
  assert.deepEqual(chapter.extras.map((e: Json) => e.note?.text ?? null), [
    t('howto.note.tips', 'en'), content.body.chapters[0].extras.worksheet.instructions, t('howto.note.mcqs', 'en'), null, t('howto.note.checklist', 'en'),
  ]);
  for (const extra of chapter.extras) assert.ok(every(extra, 'answer').length === 0 && every(extra, 'modelAnswer').length === 0 && every(extra, 'explanation').length === 0, extra.kind);
  for (const kinds of [['tips', 'checklist'], ['mcqs'], []]) {
    for (const c of partsOf(make(withExtras(content, kinds)), 'howto-chapter')) assert.deepEqual(c.extras.map((e: Json) => e.kind), kinds);
  }
});

test('AC1: the answer key groups each chapter\'s answers under its title, the quiz letters and the model answers under their headings', () => {
  for (const content of BOOKS()) {
    const lang = content.profile.language.code;
    const [key] = partsOf(make(content), 'answer-key');
    assert.deepEqual(key.chapters.map((c: Json) => c.title.text), content.body.chapters.map((c: Json, i: number) => t('book.chapter.runningHead', lang, { n: i + 1, title: c.title })));
    assert.deepEqual([key.headings.mcqs.text, key.headings.qna.text], [t('howto.answerKey.mcqs', lang), t('howto.answerKey.qna', lang)]);
    key.chapters.forEach((group: Json, i: number) => {
      const extras = content.body.chapters[i].extras;
      assert.deepEqual(group.mcqs.map((m: Json) => [m.answer.text, m.explanation.text]), extras.mcqs.map((m: Json) => [t(`book.option.${m.answer + 1}` as Key, lang), m.explanation]));
      assert.deepEqual(group.qna.map((q: Json) => q.modelAnswer.text), extras.qna.map((q: Json) => q.modelAnswer));
    });
  }
  const input = make(withExtras(howToSample('en'), ['tips', 'worksheet', 'checklist']));
  assert.deepEqual(partsOf(input, 'answer-key'), [], 'no answer key with no MCQs and no QnA');
  assert.ok(!partsOf(input, 'contents')[0].entries.some((e: Json) => e.level === 'answer-key'));
});

test('AC1: the contents list every chapter with its number and the answer key, each pointing at a part that is there; no extras rows', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    const [contents] = partsOf(input, 'contents');
    const chapters = partsOf(input, 'howto-chapter');
    const [key] = partsOf(input, 'answer-key');
    assert.deepEqual(
      contents.entries.map((e: Json) => [e.level, e.number, e.text.text, e.target]),
      [...chapters.map((c) => ['chapter', String(c.number), c.title.text, c.id]), ['answer-key', null, key.title.text, key.id]],
    );
    for (const entry of contents.entries.filter((e: Json) => e.level === 'chapter')) assert.equal(entry.extras, null, 'the sample lists no extras row');
    const ids = [...chapters.map((c) => c.id), ...chapters.flatMap((c) => c.extras.map((e: Json) => e.id)), key.id];
    assert.equal(new Set(ids).size, ids.length, 'every id is unique in the book');
  }
});

test('AC1: the page is 6 x 9 in; odd pages\' running head names the chapter, or the answer key, even pages\' the book', () => {
  const content = howToSample('en');
  const input = make(content);
  assert.deepEqual([input.page.widthMm, input.page.heightMm], [inch(6), inch(9)], 'feature-05 AC24');
  for (const chapter of partsOf(input, 'howto-chapter')) assert.deepEqual([chapter.runningHead.odd.text, chapter.runningHead.even.text], [chapter.title.text, content.cover.title]);
  const [key] = partsOf(input, 'answer-key');
  assert.deepEqual([key.runningHead.odd.text, key.runningHead.even.text], [t('book.answerKey', 'en'), content.cover.title]);
});

test('AC2: the part headings and fixed words come from languages in the book\'s language; the English are the approved sample\'s', () => {
  assert.deepEqual(PART_KEYS.map((k) => t(k, 'en')), PART_EN);
  const keys: Key[] = [...PART_KEYS, 'howto.extras.mcqs', 'howto.note.tips', 'howto.note.mcqs', 'howto.note.checklist', 'howto.answerKey.mcqs', 'howto.answerKey.qna'];
  for (const key of keys) assert.match(t(key, 'hi'), /\p{Script=Devanagari}/u, `the Hindi ${key} is Hindi`);
  for (const lang of ['en', 'hi'] as const) {
    const input = make(howToSample(lang));
    for (const chapter of partsOf(input, 'howto-chapter')) {
      const headings = ['achieve', 'needs', 'steps', 'mistakes', 'check'].map((k) => chapter[k].heading);
      assert.deepEqual(headings.map((r: Run) => [r.text, r.lang]), PART_KEYS.map((k) => [t(k, lang), lang]));
    }
  }
});

test('AC2: a key with no wording for the book\'s language fails naming the key; it never falls back to another language', () => {
  const marathi = howToSample('hi');
  marathi.profile.language = { code: 'mr', script: 'Deva', direction: 'ltr' };
  assert.throws(() => make(marathi), (e: Error) => e.message.includes('"howto.part.achieve"') && e.message.includes('"mr"'));
});

test('AC3: a step whose figure is null has none: no frame, no caption; a filled one carries its caption in the book\'s language', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = howToSample(lang);
    const chapters = partsOf(make(content), 'howto-chapter');
    chapters.forEach((chapter, i) =>
      chapter.steps.steps.forEach((step: Json, j: number) => {
        const source = content.body.chapters[i].steps[j].figure;
        if (source === null) assert.equal(step.figure, null, `${lang} ${i + 1}.${j + 1}: no picture, no frame`);
        else {
          assert.deepEqual([step.figure.image.placeRef, step.figure.image.asset], ['step-figure', source.image.asset]);
          assert.deepEqual([step.figure.caption.text, step.figure.caption.lang, step.figure.caption.style], [source.caption, lang, 'caption']);
        }
      }),
    );
    const none = partsOf(make(withoutFigures(content)), 'howto-chapter');
    assert.deepEqual(every(none, 'placeRef'), [], `${lang}: no step place drawn when none is filled`);
  }
  const one = partsOf(make(withoutFigure(howToSample('en'), 0, 0)), 'howto-chapter')[0];
  assert.deepEqual(one.steps.steps.map((s: Json) => s.figure !== null), [false, true, false, true]);
});

test('AC3: imagePlaces lists the how-to template\'s cover and step figure with their pixel sizes at 300 ppi', () => {
  assert.deepEqual(imagePlaces('how-to-guide', 'screen'), [
    { placeRef: 'cover', widthPx: pxAt300(inch(6)), heightPx: pxAt300(inch(4.1)) },
    { placeRef: 'step-figure', widthPx: 450, heightPx: 338 },
  ]);
  assert.deepEqual(imagePlaces('course', 'screen').map((p) => p.placeRef), ['cover', 'chapter-opener', 'section-figure'], 'the Course places are unchanged');
  assert.deepEqual(imagePlaces('reference-case-book', 'screen').map((p) => p.placeRef), ['cover', 'case-photo'], 'the case places are unchanged');
});

test('AC3: each step picture is in its place at the place\'s size; given, its bytes are carried; not made yet, it is an empty frame', () => {
  const content = howToSample('en');
  const place = imagePlaces('how-to-guide', 'screen').find((p) => p.placeRef === 'step-figure')!;
  const bytes = new Uint8Array([1, 2, 3]);
  const first = content.body.chapters[0].steps[0].figure.image.asset;
  const figures = partsOf(make(content, new Map([[first, bytes]])), 'howto-chapter').flatMap((c) => c.steps.steps.filter((s: Json) => s.figure).map((s: Json) => s.figure.image));
  assert.equal(figures.length, 9, 'the sample\'s 9 pictured steps');
  for (const image of figures) {
    assert.deepEqual([image.widthMm, image.heightMm, image.widthPx, image.heightPx], [inch(1.5), inch(1.125), place.widthPx, place.heightPx]);
    assert.deepEqual(image.bytes, image.asset === first ? bytes : null);
  }
});

test('AC4: every text style of 24 pt or below is 100% black ink, or reversed out of a cover\'s ground; each colour has an RGB and a CMYK value', () => {
  const INK: Colour = { rgb: '#000000', cmyk: [0, 0, 0, 100] };
  for (const content of BOOKS()) {
    const input = make(content);
    for (const [name, style] of Object.entries(input.styles)) {
      if (style.sizePt > 24) continue;
      if (style.reversedOn) {
        assert.ok(['coverTitle', 'coverSubtitle', 'coverAuthor', 'backCoverTitle', 'backCoverText', 'backCoverAuthor'].includes(name), `${name}: only the covers' text is reversed`);
        assert.deepEqual(style.reversedOn, input.colours.accent, `${name} is reversed out of the teal ground`);
      } else assert.deepEqual(style.colour, INK, `${name} (${style.sizePt} pt) is 100% black`);
    }
    for (const [name, colour] of Object.entries(input.colours)) {
      assert.match(colour!.rgb, /^#[0-9A-F]{6}$/, name);
      assert.equal(colour!.cmyk.length, 4, name);
      for (const v of colour!.cmyk) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100, `${name}: ${v}`);
    }
  }
});

test('AC4: the how-to theme\'s values are its tokens\': teal, orange, Avenir Next and Charter, none of the other themes\' colours', () => {
  const input = make(howToSample('en'));
  assert.deepEqual(
    Object.fromEntries(Object.entries(input.colours).map(([n, c]) => [n, c!.rgb])),
    { ink: '#000000', paper: '#FFFFFF', accent: '#0E5A66', accentTint: '#E4F0F1', key: '#E8590C', keyTint: '#FDEADB', write: '#FFFFFF', rule: '#B8C4C6', coverSub: '#CFE6E8' },
  );
  const { styles } = input;
  assert.deepEqual([styles.body.family, styles.body.sizePt, styles.body.lineHeight], [['Charter'], 10.5, 1.4]);
  assert.deepEqual([styles.chapterTitle.family, styles.chapterTitle.sizePt, styles.chapterTitle.weight], [['Avenir Next'], 26, 900]);
  assert.deepEqual([styles.chapterNumeral.sizePt, styles.chapterNumeral.colour.rgb], [44, '#FDEADB']);
  assert.deepEqual([styles.coverTitle.sizePt, styles.titlePageTitle.colour.rgb, styles.extrasHeading.colour.rgb], [40, '#0E5A66', '#0E5A66']);
  assert.deepEqual([styles.partHeading.sizePt, styles.partHeading.weight, styles.partHeading.upper, styles.partHeading.trackingEm], [13, 900, true, 0.08]);
  assert.deepEqual([styles.caption.sizePt, styles.caption.italic, styles.caption.lineHeight], [8.5, true, 1.25]);
  assert.equal(Math.min(...Object.values(styles).map((s) => s.sizePt)), 8.5, 'the smallest text is 8.5 pt');
  const others = [...Object.values(course.colours), ...Object.values(caseTheme.colours)].map((c) => c.rgb).filter((rgb) => !['#000000', '#FFFFFF'].includes(rgb));
  for (const rgb of others) assert.ok(!JSON.stringify(input).includes(rgb), `another theme's ${rgb}`);
});

test('AC4: two how-to books in the same language compose with identical style values: the theme\'s tokens', () => {
  for (const [a, b] of [[howToSample('en'), withDisclaimer(withExtras(withoutFigures(howToSample('en')), ['tips']))], [howToSample('hi'), withDisclaimer(withoutFigures(howToSample('hi')))]]) {
    const [x, y] = [make(a), make(b)];
    for (const key of ['page', 'colours', 'styles', 'fonts', 'spacingMm'] as const) assert.deepEqual(x[key], y[key], key);
  }
});

test('AC5: the RenderInput carries the book\'s language and direction at book level and on every run', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = make(withDisclaimer(howToSample(lang)));
    assert.deepEqual(input.language, { code: lang, dir: 'ltr' });
    const runs = runsOf(input.parts);
    assert.ok(runs.length > 100);
    for (const run of runs) assert.deepEqual([run.lang, run.dir], [lang, 'ltr'], run.text);
  }
});

test('AC5: Hindi is set in the faces the Indian-language tokens name, before the how-to theme\'s two faces; English in those two', () => {
  const en = make(howToSample('en'));
  const hi = make(howToSample('hi'));
  const head = ['coverTitle', 'chapterTitle', 'partHeading', 'stepTitle', 'extrasHeading', 'runningHead', 'tableText'] as const;
  const body = ['body', 'caption', 'question', 'checkStatement', 'answerKey'] as const;
  for (const name of head) {
    assert.deepEqual(en.styles[name].family, ['Avenir Next'], name);
    assert.deepEqual(hi.styles[name].family, ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'], name);
  }
  for (const name of body) {
    assert.deepEqual(en.styles[name].family, ['Charter'], name);
    assert.deepEqual(hi.styles[name].family, ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Charter'], name);
  }
  // `--fw-heavy` is 800 in CSS; Avenir Next's Heavy face is 900 (ADR 0003 Decision 3).
  for (const name of ['chapterTitle', 'chapterNumeral', 'extrasHeading', 'partHeading', 'coverTitle'] as const) assert.equal(en.styles[name].weight, 900, name);
  assert.ok(Object.values(hi.styles).every((s) => !s.italic), 'Devanagari has no italic: the captions are upright');
  for (const input of [en, hi]) {
    const families = new Set(input.fonts.map((f) => f.family));
    for (const style of Object.values(input.styles)) for (const family of style.family) assert.ok(families.has(family), `a file for ${family}`);
    for (const font of input.fonts) assert.ok(isAbsolute(font.path) && /\.(ttf|otf|ttc)$/.test(font.path), font.path);
  }
});

test('round 1 Medium 1: a Devanagari book\'s caps styles carry no letter-spacing, which would break the headline; an English book\'s are tracked', () => {
  const en = make(howToSample('en'));
  const hi = make(howToSample('hi'));
  const caps = Object.entries(en.styles).filter(([, s]) => s.upper).map(([name]) => name);
  assert.ok(caps.includes('partHeading') && caps.includes('runningHead'), caps.join(', '));
  for (const name of caps) assert.equal(en.styles[name as keyof typeof en.styles].trackingEm, 0.08, `en ${name}`);
  for (const [name, style] of Object.entries(hi.styles)) assert.equal(style.trackingEm ?? 0, 0, `hi ${name}`);
});

test('round 1 Low 7: the Hindi checklist note pairs the plural "जो-जो" with the plural "उन पर"', () => {
  assert.match(t('howto.note.checklist', 'hi'), /^जो-जो .* उन पर /);
});

test('every run names a style the how-to RenderInput carries, and it carries every style render reads for a how-to by name', () => {
  for (const content of BOOKS()) {
    const input = make(content);
    for (const run of runsOf(input.parts)) assert.ok(input.styles[run.style], `${run.style} ("${run.text.slice(0, 20)}")`);
    // Read by render without a run naming them: the page number, the contents' number and page, the tips' and quiz's badges.
    for (const name of ['folio', 'contentsNumber', 'contentsPage', 'tipNumber', 'quizNumber', 'answerKeyNumber'] as const) assert.ok(input.styles[name], name);
    assert.ok(input.page.howTo, 'the how-to\'s own lengths, on its page');
  }
});

test('the how-to\'s own lengths are its tokens\', in millimetres', () => {
  const { spacingMm, page } = make(howToSample('en'));
  const pt = (n: number) => (n * 25.4) / 72;
  assert.deepEqual(page.howTo, {
    badgeMm: inch(0.34), tickBoxMm: inch(0.16), sketchMm: inch(2.4), columnGapMm: inch(0.2), numeralMm: inch(0.7), contentsNumberMm: inch(0.4),
    coverBandMm: pt(9), coverSafeMm: inch(0.5), calloutBarMm: pt(4), radiusSmallMm: pt(3),
  });
  assert.deepEqual(spacingMm, { steps: [2, 4, 6, 9, 12, 18, 24, 36].map(pt), radius: pt(6), ruleHair: pt(0.5), rule: pt(1), ruleBar: pt(2), writeLine: inch(0.3) });
  assert.deepEqual([page.margins.innerMm, page.margins.outerMm, page.columns.mainMm, page.columns.sideMm], [inch(0.8), inch(0.6), inch(4.6), 0]);
});
