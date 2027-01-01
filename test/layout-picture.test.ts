// p6-f05-07-lay-out-picture-book, written first. `layout` composes a children's picture book in the picture-book theme (8.5 x 8.5 in):
// the shared front pages, its short titled parts, each content page one large picture and its 1 to 3 sentences in a fixed text box,
// then "Let's talk and play" once after the last part, then the answer key (feature-05 §A, §E-§H), in English or Hindi. No engine
// here: what `render` draws is in test/render-picture.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAbsolute } from 'node:path';
import { compose, imagePlaces, type Colour, type RenderInput, type Run } from '../src/modules/layout/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import { course } from '../src/modules/layout/themes/course.ts';
import { caseTheme } from '../src/modules/layout/themes/case.ts';
import { howToTheme } from '../src/modules/layout/themes/how-to.ts';
import { PICTURE_CREATED_AT, pictureAssets, pictureSample, withDisclaimer, withExtras } from './helpers/picture-book.ts';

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

/** The picture book's fixed words, and the approved sample's English for them (`sample-screen.html`). */
const FIXED: [Key, string][] = [
  ['picture.letsTalkAndPlay', 'Let\u2019s talk and play'],
  ['picture.lead', 'For the grown-up and the child to share after the story.'],
  ['picture.extras.tips', 'Tips for reading together'],
  ['picture.extras.worksheet', 'Worksheet'],
  ['picture.extras.mcqs', 'Pick the answer'],
  ['picture.note.mcqs', 'A grown-up reads each question and the three answers. Point to one.'],
  ['picture.extras.qna', 'Let\u2019s talk about it'],
  ['picture.note.qna', 'Talk about each question together. A grown-up can write down what the child says.'],
];

const BOOKS = () => [pictureSample('en'), pictureSample('hi'), withDisclaimer(pictureSample('en')), withDisclaimer(pictureSample('hi'))];
const BARE = () => [withExtras(pictureSample('en'), []), withExtras(pictureSample('hi'), [])];

test('the fixtures are valid picture-book content', () => {
  for (const content of [...BOOKS(), ...BARE(), withExtras(pictureSample('en'), ['tips', 'worksheet']), withExtras(pictureSample('hi'), ['qna'])]) {
    assert.deepEqual(validate(content, PICTURE_CREATED_AT), { valid: true });
  }
});

test('AC1: the parts come in feature-05 AC1 order, the disclaimer page when the content holds one, with extras and without, in English and in Hindi', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = pictureSample(lang);
    const n = content.body.parts.length;
    const front = ['cover', 'title-page', 'copyright', 'contents'];
    const kinds = [...front, ...Array(n).fill('story-part'), 'lets-talk-and-play', 'answer-key', 'back-cover'];
    assert.deepEqual(make(content).parts.map((p) => p.kind), kinds, lang);
    assert.deepEqual(make(withDisclaimer(content)).parts.map((p) => p.kind), [...kinds.slice(0, 3), 'disclaimer', ...kinds.slice(3)], `${lang}: the disclaimer page after the copyright page`);
    // Without extras ordered, neither Let's talk and play nor the answer key (AC17, AC20).
    assert.deepEqual(make(withExtras(content, [])).parts.map((p) => p.kind), [...front, ...Array(n).fill('story-part'), 'back-cover'], `${lang}: no extras`);
    // Neither covers, title, copyright, disclaimer, contents nor back cover carry a page number (AC7); the body's pages do.
    for (const part of make(withDisclaimer(content)).parts) assert.equal(part.folio, ['story-part', 'lets-talk-and-play', 'answer-key'].includes(part.kind), part.kind);
  }
});

test('AC1: the disclaimer page carries the content\'s wording, in the picture theme\'s heading and body styles', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = withDisclaimer(pictureSample(lang));
    const input = make(content);
    const [disclaimer] = partsOf(input, 'disclaimer');
    const [wording] = content.disclaimerPage.wordings;
    assert.deepEqual(disclaimer.wordings.map((w: Json) => [w.kind, w.heading.text, w.paragraphs.map((p: Run) => p.text)]), [['legal', wording.heading, wording.paragraphs]]);
    const heading = input.styles[disclaimer.wordings[0].heading.style as keyof RenderInput['styles']];
    const body = input.styles[disclaimer.wordings[0].paragraphs[0].style as keyof RenderInput['styles']];
    // The theme drew no disclaimer page: its heading is set as the theme's h2 (30 pt, the display face), its text as the extras' text.
    assert.deepEqual([heading.sizePt, heading.family.at(-1), heading.colour.rgb], [30, 'Arial Rounded MT', '#C4501A']);
    assert.deepEqual([body.sizePt, body.lineHeight, body.family.at(-1)], [16, 1.38, 'Avenir Next']);
  }
});

test('AC1, AC15: each part\'s title is on its first page; every content page holds one large picture and its sentences, as written', () => {
  for (const content of BOOKS()) {
    const lang = content.profile.language.code;
    const input = make(content);
    const parts = partsOf(input, 'story-part');
    assert.equal(parts.length, content.body.parts.length);
    parts.forEach((part, p) => {
      const source = content.body.parts[p];
      assert.deepEqual([part.number, part.tab.text, part.tab.style], [p + 1, t('picture.part', lang, { n: p + 1, title: source.title }), 'partTab'], 'the part\'s title, on its first page\'s tab');
      assert.equal(part.pages.length, source.pages.length, 'a page a content page');
      part.pages.forEach((page: Json, q: number) => {
        assert.deepEqual(Object.keys(page).sort(), ['picture', 'ref', 'text'], 'one picture and its sentences, nothing else');
        assert.deepEqual([page.picture.placeRef, page.picture.asset], ['story-picture', source.pages[q].picture.asset]);
        assert.deepEqual([page.text.text, page.text.style, page.text.lang], [source.pages[q].text, 'storyText', lang]);
      });
    });
    assert.deepEqual([...new Set(every(input.parts, 'placeRef').map((i) => i.placeRef))].sort(), ['cover', 'story-picture'], 'no place but the cover and the story pictures');
  }
});

test('AC15: the story picture is large: the text block\'s width and 4.6 in high, at 2130 x 1380 px', () => {
  const input = make(pictureSample('en'));
  const pictures = partsOf(input, 'story-part').flatMap((p) => p.pages.map((g: Json) => g.picture));
  assert.equal(pictures.length, 16);
  for (const image of pictures) assert.deepEqual([image.widthMm, image.heightMm, image.widthPx, image.heightPx], [inch(7.1), inch(4.6), 2130, 1380]);
  assert.equal(input.page.columns.mainMm, inch(7.1), 'the frame fills the text block\'s width');
});

test('AC16, AC17: no page carries the checklist, no extras sit between parts; with extras Let\'s talk and play comes once, after the last part', () => {
  for (const content of BOOKS()) {
    const kinds = make(content).parts.map((p) => p.kind);
    const lastPart = kinds.lastIndexOf('story-part');
    assert.deepEqual(kinds.slice(kinds.indexOf('story-part'), lastPart + 1), Array(content.body.parts.length).fill('story-part'), 'the parts follow one another, nothing between them');
    assert.equal(kinds.filter((k) => k === 'lets-talk-and-play').length, 1, 'once');
    assert.equal(kinds.indexOf('lets-talk-and-play'), lastPart + 1, 'right after the last part');
    const input = make(content);
    assert.deepEqual(every(input.parts, 'kind').filter((k) => k.kind === 'checklist'), [], 'no checklist anywhere');
    assert.deepEqual(every(input.parts, 'statements'), []);
  }
});

test('AC3 (round 1 Low 8): the cover\'s pill reads the template\'s "by" with the author, as the sample\'s "by Mira Anand"; the title page and the back cover name the author alone', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = pictureSample(lang);
    const input = make(content);
    const [cover] = partsOf(input, 'cover');
    assert.deepEqual([cover.author.text, cover.author.style, cover.author.lang], [t('picture.byline', lang, { author: content.cover.author }), 'coverAuthor', lang]);
    assert.notEqual(cover.author.text, content.cover.author);
    assert.equal(partsOf(input, 'title-page')[0].author.text, content.cover.author);
    assert.equal(partsOf(input, 'back-cover')[0].author.text, content.cover.author);
  }
  assert.equal(t('picture.byline', 'en', { author: 'Mira Anand' }), 'by Mira Anand');
});

test('AC16: content that carries a checklist in Let\'s talk and play is refused, naming the checklist, not laid out without it', () => {
  const content = pictureSample('en');
  content.body.letsTalkAndPlay.checklist = [{ statement: 'I can name the four friends.' }];
  assert.throws(() => make(content), /checklist/);
});

test('AC17: Let\'s talk and play holds the extras ordered, in AC18\'s order, each under the template\'s heading; no answer is printed with its question', () => {
  for (const lang of ['en', 'hi'] as const) {
    const content = pictureSample(lang);
    const [section] = partsOf(make(content), 'lets-talk-and-play');
    assert.deepEqual([section.id, section.title.text, section.title.style, section.lead.text], ['lets-talk-and-play', t('picture.letsTalkAndPlay', lang), 'chapterTitle', t('picture.lead', lang)]);
    assert.deepEqual(section.extras.map((e: Json) => e.kind), ['tips', 'worksheet', 'mcqs', 'qna']);
    const ws = content.body.letsTalkAndPlay.worksheet;
    assert.deepEqual(section.extras.map((e: Json) => e.heading.text), [
      t('picture.extras.tips', lang), t('picture.extras.worksheet.titled', lang, { title: ws.title }), t('picture.extras.mcqs', lang), t('picture.extras.qna', lang),
    ]);
    assert.deepEqual(section.extras.map((e: Json) => e.lead?.text ?? null), [null, null, t('picture.note.mcqs', lang), t('picture.note.qna', lang)]);
    const source = content.body.letsTalkAndPlay;
    const [tips, worksheet, mcqs, qna] = section.extras;
    assert.deepEqual(tips.tips.map((tip: Json) => tip.text.text), source.tips.map((tip: Json) => tip.text));
    assert.deepEqual(worksheet.items.map((i: Json) => [i.kind, i.label.text]), source.worksheet.items.map((i: Json) => [i.kind, i.label]));
    assert.deepEqual(mcqs.questions.map((q: Json) => [q.number, q.question.text, q.options.map((o: Json) => o.label.text + ' ' + o.text.text)]),
      source.mcqs.map((q: Json, k: number) => [k + 1, q.question, q.options.map((o: string, i: number) => `${t(`book.option.${i + 1}` as Key, lang)} ${o}`)]));
    assert.deepEqual(qna.questions.map((q: Json) => [q.number, q.question.text]), source.qna.map((q: Json, k: number) => [k + 1, q.question]));
    for (const extra of section.extras) assert.ok(every(extra, 'answer').length === 0 && every(extra, 'modelAnswer').length === 0 && every(extra, 'explanation').length === 0, extra.kind);
    // Every extra's id is unique in the book, for the contents and the bookmarks.
    const ids = section.extras.map((e: Json) => e.id);
    assert.equal(new Set([...ids, section.id]).size, ids.length + 1);
  }
  // Only the extras ordered; an untitled worksheet is headed by the template's word alone.
  for (const kinds of [['tips', 'worksheet'], ['mcqs'], ['qna']]) {
    const [section] = partsOf(make(withExtras(pictureSample('en'), kinds)), 'lets-talk-and-play');
    assert.deepEqual(section.extras.map((e: Json) => e.kind), kinds);
  }
  const untitled = withExtras(pictureSample('en'), ['worksheet']);
  delete untitled.body.letsTalkAndPlay.worksheet.title;
  assert.equal(partsOf(make(untitled), 'lets-talk-and-play')[0].extras[0].heading.text, t('picture.extras.worksheet', 'en'));
});

test('AC20: the answer key follows Let\'s talk and play, its answers grouped under "Let\'s talk and play": the quiz letters and reasons, each question\'s model answer', () => {
  for (const content of BOOKS()) {
    const lang = content.profile.language.code;
    const input = make(content);
    const kinds = input.parts.map((p) => p.kind);
    assert.equal(kinds.indexOf('answer-key'), kinds.indexOf('lets-talk-and-play') + 1);
    const [key] = partsOf(input, 'answer-key');
    assert.deepEqual([key.title.text, key.chapters.length, key.chapters[0].title.text], [t('book.answerKey', lang), 1, t('picture.letsTalkAndPlay', lang)], 'one group, under Let\'s talk and play');
    assert.equal(key.headings.mcqs.text, t('picture.extras.mcqs', lang));
    const source = content.body.letsTalkAndPlay;
    const [group] = key.chapters;
    assert.deepEqual(group.mcqs.map((m: Json) => [m.number, m.answer.text, m.explanation?.text ?? null]), source.mcqs.map((m: Json, k: number) => [k + 1, t(`book.option.${m.answer + 1}` as Key, lang), m.explanation ?? null]));
    assert.deepEqual(group.qna.map((q: Json) => [q.number, q.question.text, q.modelAnswer.text]), source.qna.map((q: Json, k: number) => [k + 1, q.question, q.modelAnswer]));
  }
  // No MCQs and no QnA: no answer key, and the contents do not list one.
  const input = make(withExtras(pictureSample('en'), ['tips', 'worksheet']));
  assert.deepEqual(partsOf(input, 'answer-key'), []);
  assert.ok(!partsOf(input, 'contents')[0].entries.some((e: Json) => e.level === 'answer-key'));
  assert.deepEqual(partsOf(make(withExtras(pictureSample('en'), ['qna'])), 'answer-key')[0].chapters[0].mcqs, [], 'QnA alone: the model answers alone');
});

test('AC7: the contents list every part with its number, then Let\'s talk and play and the answer key, each pointing at a part that is there', () => {
  for (const content of [...BOOKS(), ...BARE()]) {
    const lang = content.profile.language.code;
    const input = make(content);
    const [contents] = partsOf(input, 'contents');
    const parts = partsOf(input, 'story-part');
    const [section] = partsOf(input, 'lets-talk-and-play');
    const [key] = partsOf(input, 'answer-key');
    assert.deepEqual(
      contents.entries.map((e: Json) => [e.level, e.number, e.text.text, e.target]),
      [
        ...parts.map((p, i) => ['chapter', String(i + 1), content.body.parts[i].title, p.id]),
        ...(section ? [['extras', null, t('picture.letsTalkAndPlay', lang), section.id]] : []),
        ...(key ? [['answer-key', null, t('book.answerKey', lang), key.id]] : []),
      ],
    );
    for (const entry of contents.entries.filter((e: Json) => e.level === 'chapter')) assert.equal(entry.extras, null);
    const ids = [...parts.map((p) => p.id), ...(section ? [section.id] : []), ...(key ? [key.id] : [])];
    assert.equal(new Set(ids).size, ids.length, 'every id is unique in the book');
  }
});

test('AC24: the page is 8.5 x 8.5 in; right-hand pages\' running head names the part, Let\'s talk and play or the answer key, left-hand pages\' the book', () => {
  const content = pictureSample('en');
  const input = make(content);
  assert.deepEqual([input.page.widthMm, input.page.heightMm], [inch(8.5), inch(8.5)], 'feature-05 AC24');
  assert.deepEqual(input.page.margins, { topMm: inch(0.8), bottomMm: inch(0.8), innerMm: inch(0.8), outerMm: inch(0.6) }, 'tokens §Page, margins, spacing');
  for (const part of partsOf(input, 'story-part')) assert.deepEqual([part.runningHead.odd.text, part.runningHead.even.text], [part.tab.text, content.cover.title]);
  const [section] = partsOf(input, 'lets-talk-and-play');
  assert.deepEqual([section.runningHead.odd.text, section.runningHead.even.text], [t('picture.letsTalkAndPlay', 'en'), content.cover.title]);
  const [key] = partsOf(input, 'answer-key');
  assert.deepEqual([key.runningHead.odd.text, key.runningHead.even.text], [t('book.answerKey', 'en'), content.cover.title]);
});

test('AC2: each story page\'s text is in the theme\'s fixed box, named for an overflow by the page\'s place in the content; its picture, given, carries its bytes, else it is an empty frame', () => {
  const content = pictureSample('en');
  const assets = pictureAssets(content);
  const bytes = new Uint8Array([1, 2, 3]);
  const input = make(content, new Map([[assets[2], bytes]]));
  // The text box: the text block (0.8 in to 7.7 in) less the frame's `--sp-2` above it, the frame and the text's `--sp-3`.
  assert.ok(Math.abs(input.page.picture!.storyBoxMm - inch(6.9 - 0.16 - 4.6 - 0.24)) < 1e-9, `${input.page.picture!.storyBoxMm} mm`);
  partsOf(input, 'story-part').forEach((part, p) => {
    assert.equal(part.tabRef, `body.parts[${p}].title`);
    part.pages.forEach((page: Json, q: number) => {
      assert.equal(page.ref, `body.parts[${p}].pages[${q}]`);
      assert.deepEqual(page.picture.bytes, page.picture.asset === assets[2] ? bytes : null);
    });
  });
  assert.equal(partsOf(input, 'cover')[0].image.bytes, null, 'the cover, not given, is an empty frame too');
});

test('AC3: the fixed words come from languages in the book\'s language; the English are the approved sample\'s; the pictures carry no caption', () => {
  for (const [key, english] of FIXED) {
    assert.equal(t(key, 'en'), english, key);
    assert.match(t(key, 'hi'), /\p{Script=Devanagari}/u, `the Hindi ${key} is Hindi`);
  }
  assert.equal(t('picture.part', 'en', { n: 2, title: 'Where Did It Go?' }), 'Part 2: Where Did It Go?', 'the sample\'s tab');
  assert.equal(t('picture.extras.worksheet.titled', 'en', { title: 'Make a kite' }), 'Worksheet: Make a kite', 'the sample\'s worksheet heading');
  for (const lang of ['en', 'hi'] as const) {
    const input = make(pictureSample(lang));
    for (const run of runsOf(input.parts)) assert.equal(run.lang, lang, run.text);
    // No caption anywhere: a story page is its picture and its text (D7).
    assert.deepEqual(every(input.parts, 'caption'), []);
    assert.ok(!runsOf(input.parts).some((r) => r.style === 'caption'));
  }
});

test('AC3: a key with no wording for the book\'s language fails naming the key; it never falls back to another language', () => {
  const marathi = pictureSample('hi');
  marathi.profile.language = { code: 'mr', script: 'Deva', direction: 'ltr' };
  assert.throws(() => make(marathi), (e: Error) => /"picture\.[\w.]+"/.test(e.message) && e.message.includes('"mr"'));
});

test('AC4: every text style of 24 pt or below is 100% black ink, none reversed; each colour has an RGB and a CMYK value', () => {
  const INK: Colour = { rgb: '#000000', cmyk: [0, 0, 0, 100] };
  for (const content of BOOKS()) {
    const input = make(content);
    for (const [name, style] of Object.entries(input.styles)) {
      assert.equal(style.reversedOn, undefined, `${name}: the picture theme reverses no text out of a ground`);
      if (style.sizePt <= 24) assert.deepEqual(style.colour, INK, `${name} (${style.sizePt} pt) is 100% black`);
      else assert.deepEqual(style.colour, input.colours.key, `${name} (${style.sizePt} pt) takes the large headings' colour`);
    }
    for (const [name, colour] of Object.entries(input.colours)) {
      assert.match(colour!.rgb, /^#[0-9A-F]{6}$/, name);
      assert.equal(colour!.cmyk.length, 4, name);
      for (const v of colour!.cmyk) assert.ok(Number.isInteger(v) && v >= 0 && v <= 100, `${name}: ${v}`);
    }
  }
});

test('AC4: the picture theme\'s values are its tokens\': its colours, its three faces and type scale, none of the other themes\' colours', () => {
  const input = make(pictureSample('en'));
  assert.deepEqual(
    Object.fromEntries(Object.entries(input.colours).map(([n, c]) => [n, [c!.rgb, c!.cmyk]])),
    {
      ink: ['#000000', [0, 0, 0, 100]], paper: ['#FFFFFF', [0, 0, 0, 0]], accent: ['#F08A3C', [0, 43, 75, 6]], accentTint: ['#FFE9B8', [0, 9, 28, 0]],
      key: ['#C4501A', [0, 59, 87, 23]], keyTint: ['#FFF4DC', [0, 4, 14, 0]], write: ['#FFFFFF', [0, 0, 0, 0]], rule: ['#E4D6BC', [0, 6, 18, 11]], sky: ['#BFE6F2', [21, 5, 0, 5]],
    },
  );
  const { styles } = input;
  const of = (name: keyof RenderInput['styles']) => [styles[name].family, styles[name].sizePt, styles[name].lineHeight, styles[name].weight];
  assert.deepEqual(of('storyText'), [['Chalkboard SE'], 24, 1.42, 400], '--fs-story, --lh-story, --font-story');
  assert.deepEqual(of('coverTitle'), [['Arial Rounded MT'], 54, 1.12, 400], '--fs-cover-title, --font-display at --fw-display');
  assert.deepEqual(of('titlePageTitle'), [['Arial Rounded MT'], 42, 1.12, 400]);
  assert.deepEqual(of('chapterTitle'), [['Arial Rounded MT'], 30, 1.12, 400], 'the h2 "Let\'s talk and play"');
  assert.deepEqual(of('partTab'), [['Arial Rounded MT'], 18, 1.12, 400]);
  assert.deepEqual(of('extrasHeading'), [['Arial Rounded MT'], 20, 1.12, 400], 'an extra\'s h3');
  assert.deepEqual(of('body'), [['Avenir Next'], 16, 1.38, 400]);
  assert.deepEqual(of('question'), [['Avenir Next'], 16, 1.38, 700]);
  assert.deepEqual(of('contentsChapter'), [['Chalkboard SE'], 20, 1.38, 400]);
  assert.deepEqual(of('backCoverText'), [['Chalkboard SE'], 15, 1.38, 400]);
  assert.deepEqual(of('copyright'), [['Avenir Next'], 12, 1.38, 400]);
  // The running head and the page number fill their 0.2 in bands: 12 pt and 14 pt, each a line of 14.4 pt.
  assert.deepEqual([styles.runningHead.sizePt, +(styles.runningHead.sizePt * styles.runningHead.lineHeight).toFixed(6), styles.runningHead.trackingEm], [12, 14.4, 0.04]);
  assert.deepEqual([styles.folio.family, styles.folio.sizePt, +(styles.folio.sizePt * styles.folio.lineHeight).toFixed(6)], [['Arial Rounded MT'], 14, 14.4]);
  assert.equal(Math.min(...Object.values(styles).map((s) => s.sizePt)), 12, 'the smallest text is 12 pt');
  assert.ok(Object.values(styles).every((s) => !s.italic && !s.upper), 'nothing in italic or capitals');
  const others = [...Object.values(course.colours), ...Object.values(caseTheme.colours), ...Object.values(howToTheme.colours)].map((c) => c.rgb).filter((rgb) => !['#000000', '#FFFFFF'].includes(rgb));
  for (const rgb of others) assert.ok(!JSON.stringify(input).includes(rgb), `another theme's ${rgb}`);
});

test('AC4: two picture books in the same language compose with identical style values: the theme\'s tokens', () => {
  for (const [a, b] of [[pictureSample('en'), withDisclaimer(withExtras(pictureSample('en'), ['tips']))], [pictureSample('hi'), withDisclaimer(withExtras(pictureSample('hi'), []))]]) {
    const [x, y] = [make(a), make(b)];
    for (const key of ['page', 'colours', 'styles', 'fonts', 'spacingMm'] as const) assert.deepEqual(x[key], y[key], key);
  }
});

test('AC5: the RenderInput carries the book\'s language and direction at book level and on every run', () => {
  for (const lang of ['en', 'hi'] as const) {
    const input = make(withDisclaimer(pictureSample(lang)));
    assert.deepEqual(input.language, { code: lang, dir: 'ltr' });
    const runs = runsOf(input.parts);
    assert.ok(runs.length > 50);
    for (const run of runs) assert.deepEqual([run.lang, run.dir], [lang, 'ltr'], run.text);
  }
});

test('AC5: Hindi is set in the faces the Indian-language tokens name, before the picture theme\'s faces; English in the theme\'s three', () => {
  const en = make(pictureSample('en'));
  const hi = make(pictureSample('hi'));
  // The display and the plain sans faces take the tokens' `--f-head` row, the story's reading face their `--f-body` row.
  const rows = {
    display: [['Arial Rounded MT'], ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Arial Rounded MT'], ['coverTitle', 'partTab', 'chapterTitle', 'extrasHeading', 'answerKeyTitle', 'folio', 'contentsNumber']],
    story: [['Chalkboard SE'], ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Chalkboard SE'], ['storyText', 'contentsChapter', 'titlePageSubtitle', 'backCoverText']],
    body: [['Avenir Next'], ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'], ['body', 'lead', 'question', 'option', 'answerKey', 'copyright', 'runningHead']],
  } as const;
  for (const [role, [latin, deva, names]] of Object.entries(rows)) {
    for (const name of names) {
      assert.deepEqual(en.styles[name].family, latin, `en ${role} ${name}`);
      assert.deepEqual(hi.styles[name].family, deva, `hi ${role} ${name}`);
    }
  }
  // The display face is a bold face set at 400 (tokens: `--fw-display`, "the display face is already bold"): in Hindi its words take
  // the bold of the Devanagari face, so headings keep their weight.
  for (const name of rows.display[2]) assert.deepEqual([en.styles[name].weight, hi.styles[name].weight], [400, 700], name);
  for (const input of [en, hi]) {
    const families = new Set(input.fonts.map((f) => f.family));
    for (const style of Object.values(input.styles)) for (const family of style.family) assert.ok(families.has(family), `a file for ${family}`);
    for (const font of input.fonts) assert.ok(isAbsolute(font.path) && /\.(ttf|otf|ttc)$/.test(font.path), font.path);
  }
  assert.deepEqual(en.fonts.map((f) => f.family), ['Arial Rounded MT', 'Chalkboard SE', 'Avenir Next']);
});

test('AC5: no Devanagari text is letter-spaced, which would break its headline; the English running head is tracked', () => {
  const hi = make(pictureSample('hi'));
  for (const [name, style] of Object.entries(hi.styles)) assert.equal(style.trackingEm ?? 0, 0, `hi ${name}`);
  assert.equal(make(pictureSample('en')).styles.runningHead.trackingEm, 0.04, '--track');
});

test('AC5: imagePlaces lists the picture template\'s cover and story picture with their pixel sizes at 300 ppi', () => {
  assert.deepEqual(imagePlaces('picture-book', 'screen'), [
    { placeRef: 'cover', widthPx: pxAt300(inch(8.5)), heightPx: pxAt300(inch(5.35)) },
    { placeRef: 'story-picture', widthPx: 2130, heightPx: 1380 },
  ]);
  assert.deepEqual(imagePlaces('how-to-guide', 'screen').map((p) => p.placeRef), ['cover', 'step-figure'], 'the how-to places are unchanged');
  assert.deepEqual(imagePlaces('course', 'screen').map((p) => p.placeRef), ['cover', 'chapter-opener', 'section-figure'], 'the Course places are unchanged');
});

test('every run names a style the picture RenderInput carries, and it carries every style render reads for a picture book by name', () => {
  for (const content of [...BOOKS(), ...BARE()]) {
    const input = make(content);
    for (const run of runsOf(input.parts)) assert.ok(input.styles[run.style], `${run.style} ("${run.text.slice(0, 20)}")`);
    for (const name of ['folio', 'contentsNumber', 'contentsPage', 'tipNumber', 'quizNumber', 'optionLetter', 'answerKeyLabel'] as const) assert.ok(input.styles[name], name);
    assert.ok(input.page.picture, 'the picture book\'s own lengths, on its page');
  }
});
