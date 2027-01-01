import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiText, settingsFromEnv, fakeAdapter, type AdapterRequest, type Usage } from '../src/modules/ai-text/index.ts';
import { bookSchema, validate, type PartRef, type Profile, type StoryRef } from '../src/modules/book-model/index.ts';
import { createWriter, WriterError, type Outline, type WriterSpec } from '../src/modules/writer/index.ts';
import { assemble, backCoverAnswer, chapterAnswer, CREATED_AT, outlineAnswer, profileOf } from './helpers/course-book.ts';

// p6-f12-03-writer-keeps-the-book-language: the writer's language rules (f12 plan §Languages interface, row "writer rules"), on
// `ai-text`'s fake adapter. No network, no key.

const KEY = 'sk-test-secret-123456';
const costRef = { bookId: 'b-lang', jobId: 'j-lang', attempt: 1 };

type Lang = 'en' | 'hi';
type Json = Record<string, any>;
type Recorded = { ref: unknown; kind: string; units: Usage; cost: number | null };
type BookType = 'course' | 'case' | 'how-to' | 'picture';

/** A writer on `ai-text` with a fake adapter: `script` answers call `n` (from 0). Nothing leaves the process. */
const setup = (script: (request: AdapterRequest, n: number) => unknown) => {
  const calls: AdapterRequest[] = [];
  const records: Recorded[] = [];
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }),
    adapter: fakeAdapter((request) => {
      calls.push(request);
      return script(request, calls.length - 1);
    }),
    record: async (ref, kind, units, cost) => void records.push({ ref, kind, units: units as Usage, cost }),
    log: () => undefined,
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  return { writer: createWriter({ ai }), calls, records };
};

const HINDI = { code: 'hi', script: 'Deva', direction: 'ltr' };
const ENGLISH = { code: 'en', script: 'Latn', direction: 'ltr' };

/** The schema's sample profile of each type (Course 0, case 1, how-to 2, picture 3). */
const SAMPLE: Record<BookType, number> = { course: 0, case: 1, 'how-to': 2, picture: 3 };

/** A topic typed in English, and one typed in Devanagari (with the user's own digits: AC9 keeps them as typed). */
const ENGLISH_TOPIC = 'How to mend a flat bicycle tyre at home';
const DEVANAGARI_TOPIC = 'घर पर साइकिल का पंचर ठीक करना, कक्षा १० के लिए';

/** A profile of `type` whose book language is `lang` and whose topic is typed in the other language. */
const crossProfile = (type: BookType, lang: Lang): Profile => {
  const profile = structuredClone((bookSchema as Json).examples[SAMPLE[type]].versions[0].content.profile);
  profile.language = lang === 'hi' ? HINDI : ENGLISH;
  profile.topic = lang === 'hi' ? ENGLISH_TOPIC : DEVANAGARI_TOPIC;
  return profile as Profile;
};

/** Each type's outline, as `generation` passes it back to `writePart`, and the parts written from it. */
const BOOKS: Record<BookType, { outline: Outline; parts: (PartRef | StoryRef)[] }> = {
  course: { outline: { title: 'T', chapters: [{ title: 'C' }] }, parts: [{ kind: 'chapter', chapter: 0 }, { kind: 'back-cover' }] },
  case: {
    outline: { title: 'T', chapters: [{ title: 'C', cases: [{ title: 'K' }] }] },
    parts: [{ kind: 'case', chapter: 0, case: 0 }, { kind: 'case', chapter: 0, case: 1 }, { kind: 'extras', chapter: 0 }, { kind: 'back-cover' }],
  },
  'how-to': { outline: { title: 'T', chapters: [{ title: 'C', targetWords: 300 }] }, parts: [{ kind: 'howto-chapter', chapter: 0 }, { kind: 'back-cover' }] },
  picture: {
    outline: { title: 'T', chapters: [], parts: [{ title: 'P', pages: 4 }], letsTalkAndPlay: true },
    parts: [{ kind: 'story-part', part: 0, pages: 4 }, { kind: 'lets-talk-and-play' }, { kind: 'back-cover' }],
  },
};

/**
 * Every prompt the writer sends for a book of `type` in `lang`: its outline and each of its parts, each asked 3 times (the fake answers
 * what is not JSON, so each retry's prompt is in too). `outline` is the prompts of the outline calls alone.
 */
const promptsOf = async (type: BookType, lang: Lang): Promise<{ all: string[]; outline: string[]; parts: string[] }> => {
  const t = setup(() => 'not json');
  const profile = crossProfile(type, lang);
  const refused = (e: unknown) => e instanceof WriterError && e.kind === 'invalid-answer';
  await assert.rejects(t.writer.outline({ profile, chapterCap: 7, costRef }), refused);
  const outline = t.calls.map((c) => c.prompt);
  for (const ref of BOOKS[type].parts) await assert.rejects(t.writer.writePart({ profile, chapterCap: 7, costRef, outline: BOOKS[type].outline }, ref), refused);
  const all = t.calls.map((c) => c.prompt);
  assert.equal(all.length, 3 * (1 + BOOKS[type].parts.length), 'three calls for the outline and for each part');
  return { all, outline, parts: all.slice(outline.length) };
};

/** A prompt without the topic's JSON string: what the writer itself asks, apart from what the user typed. */
const ownWords = (prompt: string, topic: string): string => prompt.split(JSON.stringify(topic)).join('');

const TYPES: BookType[] = ['course', 'case', 'how-to', 'picture'];

// ---- AC1: every prompt names the book language, whatever the topic's

for (const type of TYPES) {
  test(`AC1: a ${type} book in Hindi on a topic typed in English: every outline and part prompt asks for Hindi (hi), never the topic's English`, async () => {
    const { all } = await promptsOf(type, 'hi');
    for (const prompt of all) {
      assert.match(prompt, /Write all the book's text in Hindi \(language code hi\), in the Devanagari script, whatever language or script the topic is written in\./);
      assert.deepEqual([...prompt.matchAll(/language code (\w+)/g)].map((m) => m[1]), ['hi'], 'the one language code named is the book\'s');
      assert.doesNotMatch(prompt, /Latin script|\bin English \(/);
      assert.doesNotMatch(prompt, /(?:in|into) the (?:topic's language|language of the topic|same language as the topic)/i);
    }
  });

  test(`AC1: a ${type} book in English on a topic typed in Devanagari: every outline and part prompt asks for English (en), never Hindi or Devanagari`, async () => {
    const { all } = await promptsOf(type, 'en');
    for (const prompt of all) {
      assert.match(prompt, /Write all the book's text in English \(language code en\), in the Latin script, whatever language or script the topic is written in\./);
      assert.ok(prompt.includes(JSON.stringify(DEVANAGARI_TOPIC)), 'the topic reaches the model as typed, its own digits too');
      const own = ownWords(prompt, DEVANAGARI_TOPIC);
      assert.deepEqual([...own.matchAll(/language code (\w+)/g)].map((m) => m[1]), ['en'], 'the one language code named is the book\'s');
      assert.doesNotMatch(own, /Hindi|Devanagari|\p{Script=Devanagari}/u);
      assert.doesNotMatch(own, /(?:in|into) the (?:topic's language|language of the topic|same language as the topic)/i);
    }
  });
}

// ---- AC2: a Hindi book's terms in Devanagari with their English after them; English as subject inside “ ” or a table

const TERM_LINE = /Write each technical term in Devanagari, with its English form after it in brackets, in English letters/;
const SET_APART_LINE = /Put code, commands, formulas, titles of books, songs or programs, and English shown as the subject \(an English sentence quoted or taught\) inside “ and ” \(U\+201C, U\+201D\), never inside straight quotes " or ', or put them in a table\./;

for (const type of TYPES) {
  test(`AC2: every part prompt of a Hindi ${type} book states the technical-term line and the “ ” line; no prompt of an English one holds either`, async () => {
    const hindi = await promptsOf(type, 'hi');
    assert.ok(hindi.parts.length >= 6);
    for (const prompt of hindi.parts) {
      assert.match(prompt, TERM_LINE);
      assert.match(prompt, SET_APART_LINE);
      assert.ok(prompt.includes('\u201c') && prompt.includes('\u201d'), 'the curly marks themselves, U+201C and U+201D');
    }
    const english = await promptsOf(type, 'en');
    for (const prompt of english.all) {
      assert.doesNotMatch(prompt, /technical term/);
      assert.doesNotMatch(prompt, /straight quotes/);
      assert.ok(!ownWords(prompt, DEVANAGARI_TOPIC).includes('\u201c'), 'no curly quote rule in an English book');
    }
  });
}

test('AC2: the “ ” line asks the writer not to quote the titles it writes itself (known-issues-f12 round 2, finding 6)', async () => {
  const { all } = await promptsOf('course', 'hi');
  for (const prompt of all) assert.match(prompt, /Leave the chapter, section and part titles you write unquoted\./);
});

// ---- AC3: digits the AI writes in a script's own form become 0-9 before any check sees them

/** A Hindi chapter answer with three Texts changed: a paragraph, the summary's first paragraph and a callout. */
const hindiChapterWith = (paragraph: string, summary: string, callout: string): Json => {
  const chapter = chapterAnswer('hi', 0);
  chapter.sections[0].paragraphs[0] = paragraph;
  chapter.summary[0] = summary;
  chapter.sections[0].callouts[0].text = callout;
  return chapter;
};

const NATIVE = hindiChapterWith(
  'अध्याय ३ में हम सीखेंगे कि हर दिन दस मिनट में एक छोटी जगह कैसे साफ़ करें।',
  'यह योजना २०२६ के हर हफ़्ते के लिए है, और इसे आप कभी भी शुरू कर सकते हैं।',
  'हर दिन ٣ चीज़ें हटाइए जिनकी आपको ज़रूरत नहीं है।',
);
const ASCII = hindiChapterWith(
  'अध्याय 3 में हम सीखेंगे कि हर दिन दस मिनट में एक छोटी जगह कैसे साफ़ करें।',
  'यह योजना 2026 के हर हफ़्ते के लिए है, और इसे आप कभी भी शुरू कर सकते हैं।',
  'हर दिन 3 चीज़ें हटाइए जिनकी आपको ज़रूरत नहीं है।',
);

const OTHER_DIGIT = /(?![0-9])\p{Nd}/u;
const hindiSpec = (outline?: Outline): WriterSpec => ({ profile: profileOf('hi') as Profile, chapterCap: 7, costRef, outline });

test('AC3: a Hindi chapter answered with "अध्याय ३", "२०२६" and "٣" comes back with "अध्याय 3", "2026" and "3", in one call', async () => {
  const t = setup(() => NATIVE);
  const { part } = await t.writer.writePart(hindiSpec({ title: 'x', chapters: [{ title: 'y' }] }), { kind: 'chapter', chapter: 0 });
  assert.equal(t.calls.length, 1);
  assert.deepEqual(part, ASCII);
  assert.doesNotMatch(JSON.stringify(part), OTHER_DIGIT);
});

test('AC3: an answer holding only 0-9 comes back unchanged byte for byte', async () => {
  const t = setup(() => ASCII);
  const { part } = await t.writer.writePart(hindiSpec({ title: 'x', chapters: [{ title: 'y' }] }), { kind: 'chapter', chapter: 0 });
  assert.equal(JSON.stringify(part), JSON.stringify(ASCII));
});

test('AC3: the outline\'s titles, the back cover and a story page are Texts the AI wrote: their own digits become 0-9 too', async () => {
  const o = setup(() => ({ title: 'घर की सफ़ाई: ३० दिन', chapters: [{ title: 'पहला क़दम १' }, { title: 'दूसरा क़दम २' }] }));
  const outline = await o.writer.outline(hindiSpec());
  assert.deepEqual({ title: outline.title, chapters: outline.chapters.map((c) => c.title) }, { title: 'घर की सफ़ाई: 30 दिन', chapters: ['पहला क़दम 1', 'दूसरा क़दम 2'] });

  const cover = backCoverAnswer('hi');
  cover.description[0] = `${cover.description[0]} इसमें ७ अध्याय हैं।`;
  const b = setup(() => cover);
  const { part: back } = await b.writer.writePart(hindiSpec(outline), { kind: 'back-cover' });
  assert.ok((back.description as string[])[0].endsWith('इसमें 7 अध्याय हैं।'));

  const pictureProfile = { ...crossProfile('picture', 'hi'), topic: 'एक छोटी लोमड़ी की लाल पतंग' } as Profile;
  const page = { text: 'लोमड़ी ने आसमान में ३ पतंगें देखीं।', pictureDescription: 'A fox looks at three kites in the sky' };
  const p = setup(() => ({ pages: [page, page] }));
  const picture: Outline = { title: 'पतंग', chapters: [], parts: [{ title: 'आसमान', pages: 2 }], letsTalkAndPlay: true };
  const { part: story } = await p.writer.writePart({ profile: pictureProfile, chapterCap: 7, costRef, outline: picture }, { kind: 'story-part', part: 0, pages: 2 });
  assert.deepEqual((story.pages as Json[]).map((x) => x.text), ['लोमड़ी ने आसमान में 3 पतंगें देखीं।', 'लोमड़ी ने आसमान में 3 पतंगें देखीं।']);
});

test('AC3: every decimal digit set Unicode has (each numbering system Intl knows, 76 of them) becomes 0-9 by its value', async () => {
  const systems = Intl.supportedValuesOf('numberingSystem').filter((system) => {
    const zero = new Intl.NumberFormat('en', { numberingSystem: system, useGrouping: false }).format(0);
    return zero !== '0' && [...zero].length === 1 && /\p{Nd}/u.test(zero);
  });
  assert.ok(systems.length >= 70, `the runtime knows ${systems.length} digit sets`);
  const digits = systems.map((system) => [...'0123456789'].map((d) => new Intl.NumberFormat('en', { numberingSystem: system, useGrouping: false }).format(Number(d))).join(''));
  for (const set of digits) assert.match(set, /^(?:(?![0-9])\p{Nd}){10}$/u, 'ten digits, none of them 0-9');
  const answer = hindiChapterWith(`अध्याय में अंक हैं ${digits.join(' ')} और बस इतना ही।`, ASCII.summary[0], ASCII.sections[0].callouts[0].text);
  const t = setup(() => answer);
  const { part } = await t.writer.writePart(hindiSpec({ title: 'x', chapters: [{ title: 'y' }] }), { kind: 'chapter', chapter: 0 });
  assert.equal((part.sections as Json[])[0].paragraphs[0], `अध्याय में अंक हैं ${digits.map(() => '0123456789').join(' ')} और बस इतना ही।`);
});

test('AC3 (round 1 Medium 3): an English book is not spared: its outline title "Class १० basics" comes back as "Class 10 basics"', async () => {
  const t = setup(() => ({ title: 'Class १० basics', chapters: [{ title: 'Light and १ mirror' }] }));
  const outline = await t.writer.outline({ profile: profileOf('en') as Profile, chapterCap: 7, costRef });
  assert.equal(t.calls.length, 1);
  assert.equal(outline.title, 'Class 10 basics');
  assert.equal(outline.chapters[0].title, 'Light and 1 mirror');
});

test('AC3 (round 1 Medium 3): a table cell, a Text in an array inside an array, is turned too: a worksheet row\'s "१० मिनट" comes back as "10 मिनट"', async () => {
  const answer = structuredClone(ASCII);
  const table = answer.extras.worksheet.items.find((item: Json) => item.kind === 'table');
  table.rows[0][1] = '१० मिनट';
  const t = setup(() => answer);
  const { part } = await t.writer.writePart(hindiSpec({ title: 'x', chapters: [{ title: 'y' }] }), { kind: 'chapter', chapter: 0 });
  const written = (part.extras as Json).worksheet.items.find((item: Json) => item.kind === 'table');
  assert.equal(written.rows[0][1], '10 मिनट');
  assert.doesNotMatch(JSON.stringify(part), OTHER_DIGIT);
});

test('AC3: the digits become 0-9 before the checks: a new case titled "मामला १.१" is refused as the title of case "मामला 1.1", and asked again', async () => {
  const profile = { ...crossProfile('case', 'hi'), topic: 'प्राथमिक चिकित्सा में दिखने वाली आम बीमारियाँ' } as Profile;
  const caseAnswer = (request: AdapterRequest, title: string): Json => {
    const slots = Object.keys((request.schema as Json).properties).filter((k) => k !== 'title' && k !== 'photoDescription');
    const answer: Json = { title, photoDescription: 'A doctor listening to the chest of an adult patient' };
    for (const slot of slots) answer[slot] = [{ kind: 'paragraph', text: 'रोगी को रात में सूखी खाँसी और साँस फूलने की तकलीफ़ होती है।' }];
    return answer;
  };
  const t = setup((request, n) => caseAnswer(request, n === 0 ? 'मामला १.१' : 'मामला १.२'));
  const outline: Outline = { title: 'केस पुस्तक', chapters: [{ title: 'श्रेणी 1', cases: [{ title: 'मामला 1.1' }] }] };
  const { part } = await t.writer.writePart({ profile, chapterCap: 7, costRef, outline }, { kind: 'case', chapter: 0, case: 1 });
  assert.equal(t.calls.length, 2);
  assert.match(t.calls[1].prompt, /"मामला 1\.1" is already another case's/);
  assert.equal(part.title, 'मामला 1.2');
});

test('AC3: the profile is never changed: the user\'s own digits in the topic stay as typed, in the profile and in every prompt', async () => {
  const profile = profileOf('hi', { topic: 'कक्षा १० के लिए घर की सफ़ाई' }) as Profile;
  const before = structuredClone(profile);
  const t = setup((request) => (request.purpose === 'outline' ? { title: 'सफ़ाई ३', chapters: [{ title: 'क़दम १' }] } : NATIVE));
  const outline = await t.writer.outline({ profile, chapterCap: 7, costRef });
  await t.writer.writePart({ profile, chapterCap: 7, costRef, outline }, { kind: 'chapter', chapter: 0 });
  assert.deepEqual(profile, before);
  assert.equal(profile.topic, 'कक्षा १० के लिए घर की सफ़ाई');
  for (const call of t.calls) assert.ok(call.prompt.includes('"कक्षा १० के लिए घर की सफ़ाई"'));
});

// ---- AC4: the rules and the digit step add no `ai-text` call

/** A Course book of `chapters` chapters on answers that all pass, the Hindi ones with a script's own digits in their Texts. */
const courseBook = async (lang: Lang, chapters: number) => {
  const native = (json: Json): Json => (lang === 'hi' ? JSON.parse(JSON.stringify(json).replace(/[0-9]/g, (d) => String.fromCodePoint(0x966 + Number(d)))) : json);
  const t = setup((request, n) =>
    request.purpose === 'outline' ? native(outlineAnswer(lang, chapters)) : n <= chapters ? (lang === 'hi' ? NATIVE : chapterAnswer(lang, n - 1)) : native(backCoverAnswer(lang)),
  );
  const outline = await t.writer.outline({ profile: profileOf(lang) as Profile, chapterCap: 7, costRef });
  const spec: WriterSpec = { profile: profileOf(lang) as Profile, chapterCap: 7, costRef, outline };
  const parts = [];
  for (let chapter = 0; chapter < chapters; chapter++) parts.push((await t.writer.writePart(spec, { kind: 'chapter', chapter })).part);
  const backCover = (await t.writer.writePart(spec, { kind: 'back-cover' })).part;
  return { ...t, content: assemble(profileOf(lang), outline, parts as Json[], backCover) };
};

for (const lang of ['en', 'hi'] as const) {
  test(`AC4: a ${lang} Course book of 3 chapters whose answers all pass is metered as one outline call and one write call per part`, async () => {
    const book = await courseBook(lang, 3);
    assert.deepEqual(book.calls.map((c) => c.purpose), ['outline', 'write', 'write', 'write', 'write'], 'the outline, 3 chapters, the back cover');
    assert.equal(book.records.length, 5);
    for (const r of book.records) {
      assert.deepEqual(r.ref, costRef);
      assert.equal(r.kind, 'ai-text');
    }
    assert.deepEqual(validate(book.content, CREATED_AT), { valid: true });
    assert.doesNotMatch(JSON.stringify({ ...book.content, profile: null }), OTHER_DIGIT);
  });
}
