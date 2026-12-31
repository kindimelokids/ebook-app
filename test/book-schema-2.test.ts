import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAiText, settingsFromEnv } from '../src/modules/ai-text/index.ts';
import { bookSchema, strictSchema, validate, type Profile } from '../src/modules/book-model/index.ts';
import { createWriter, type Outline, type WriterSpec } from '../src/modules/writer/index.ts';
import * as schemas from '../src/modules/writer/schemas.ts';
import { assemble, backCoverAnswer, chapterAnswer, CREATED_AT, profileOf } from './helpers/course-book.ts';

// p6-f05-12: the app reads book schema 2.0, while every writer schema still asks for what it asked for on 1.1, until the practice
// put-back card (known-issues-f05 §7 bullet 11) brings marks, assertion-reason, worksheet tasks, worked examples and the exam formats.

type Json = Record<string, any>;

const fixture: Json = JSON.parse(readFileSync(resolve(import.meta.dirname, 'fixtures/writer-schemas-1.1.json'), 'utf8'));
const examples: Json[] = (bookSchema as Json).examples;

const ALL = { tips: true, worksheet: true, mcqs: true, qna: true, checklist: true };
/** A profile of each type the writer writes, each with every extra its type may order (a picture book is never ordered with the checklist). */
const PROFILES: Record<'course' | 'case' | 'how-to' | 'picture', Profile> = {
  course: { ...structuredClone(examples[0].versions[0].content.profile), extrasOrdered: ALL },
  case: { ...structuredClone(examples[1].versions[0].content.profile), extrasOrdered: ALL },
  'how-to': { ...structuredClone(examples[2].versions[0].content.profile), extrasOrdered: ALL },
  picture: { ...structuredClone(examples[3].versions[0].content.profile), extrasOrdered: { ...ALL, checklist: false } },
};

/**
 * How this test calls each export of `writer/schemas.ts`, by its name, keyed as the fixture keys it. `extrasOrdered` is no schema: its
 * lists are recorded apart. A new export fails the test by name until it is added here and to the fixture (ADR 0014; known-issues-adr §14).
 */
const SCHEMA_CALLS: Record<string, [string, () => Json][]> = {
  outlineSchema: [['outlineSchema()', () => schemas.outlineSchema()]],
  chapterSchema: [['chapterSchema(course)', () => schemas.chapterSchema(PROFILES.course)]],
  caseOutlineSchema: [['caseOutlineSchema()', () => schemas.caseOutlineSchema()]],
  caseSchema: [
    ['caseSchema(medical)', () => schemas.caseSchema('medical')],
    ['caseSchema(general)', () => schemas.caseSchema('general')],
  ],
  extrasSchema: [['extrasSchema(case)', () => schemas.extrasSchema(PROFILES.case)]],
  howToSchema: [['howToSchema(how-to)', () => schemas.howToSchema(PROFILES['how-to'])]],
  pictureOutlineSchema: [['pictureOutlineSchema()', () => schemas.pictureOutlineSchema()]],
  storyPartSchema: [['storyPartSchema(4)', () => schemas.storyPartSchema(4)]],
  letsTalkAndPlaySchema: [['letsTalkAndPlaySchema(picture)', () => schemas.letsTalkAndPlaySchema(PROFILES.picture)]],
  backCoverSchema: [['backCoverSchema()', () => schemas.backCoverSchema()]],
};
const LISTS = new Set(['extrasOrdered']);

/** `value` with every description removed: a `description` key whose value is text is a note, not a property named description. */
const bare = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(bare);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k, v]) => !(k === 'description' && typeof v === 'string')).map(([k, v]) => [k, bare(v)]));
};

/** Every description in `value`, with where it is. */
const descriptions = (value: unknown, at = ''): [string, string][] => {
  if (Array.isArray(value)) return value.flatMap((v, i) => descriptions(v, `${at}/${i}`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => (k === 'description' && typeof v === 'string' ? [[at, v] as [string, string]] : descriptions(v, `${at}/${k}`)));
};

/** Every place in `value` a key named `key` is, with where it is. */
const keysNamed = (value: unknown, key: string, at = ''): string[] => {
  if (Array.isArray(value)) return value.flatMap((v, i) => keysNamed(v, key, `${at}/${i}`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [...(k === key ? [`${at}/${k}`] : []), ...keysNamed(v, key, `${at}/${k}`)]);
};

/** Every schema the writer exports, called as the fixture was recorded, plain and through `strictSchema`. */
const everySchema = (): [string, Json, Json][] =>
  Object.values(SCHEMA_CALLS).flatMap((calls) => calls.map(([key, call]) => [key, call(), strictSchema(call())] as [string, Json, Json]));

const SCHEMA_2_WORDS = /schema 2|2\.0|assertion|\bmarks\b|\btasks?\b|WorksheetTask|worked example|curriculum|exam format|short-answer|numerical|case-based|long-answer/i;

// ---- AC1: the copy

test('AC1: the app copy of the book schema is schema 2.0', () => {
  assert.equal(bookSchema.$id, 'urn:ebook-generator:schema:book:2', 'refresh src/modules/book-model/book-schema.json (see its README)');
  assert.match(bookSchema.description, /Schema 2\.0/);
});

// ---- AC2: book-model reads every older document as stored

test('AC2: validate accepts every version of each of the seven samples, 1.0, 1.1 and 2.0, with its own createdAt, and changes none', () => {
  assert.equal(examples.length, 7);
  assert.deepEqual([...new Set(examples.map((b) => b.schemaVersion))].sort(), ['1.0', '1.1', '2.0']);
  for (const book of examples) {
    for (const [i, version] of (book.versions as Json[]).entries()) {
      const before = structuredClone(version.content);
      assert.deepEqual(validate(version.content, version.createdAt), { valid: true }, `${book.bookId} version ${i + 1}`);
      assert.deepEqual(version.content, before, `${book.bookId} version ${i + 1} is read as stored`);
    }
  }
});

test('AC2: the 2.0 sample holds every 2.0 shape validate must take: marks, assertion-reason, the four exam formats, worked examples, worksheet tasks', () => {
  const content = examples.find((b) => b.schemaVersion === '2.0')!.versions[0].content;
  const text = JSON.stringify(content);
  for (const key of ['"marks"', '"assertion-reason"', '"shortAnswers"', '"numericals"', '"caseBased"', '"longAnswers"', '"workedExamples"', '"tasks"', '"curriculum"']) {
    assert.ok(text.includes(key), `the 2.0 sample holds ${key}`);
  }
});

test('AC2: Profile admits the 2.0 sample\'s profile, with its curriculum, and still fits the 1.x ones', () => {
  const curriculum: Profile = examples.find((b) => b.schemaVersion === '2.0')!.versions[0].content.profile;
  const formats: NonNullable<Profile['curriculum']>['examFormats'] = [{ format: 'mcq', marks: 1 }, { format: 'long-answer', marks: 5 }];
  const typed: Profile = { ...PROFILES.course, curriculum: { examFormats: formats } };
  assert.deepEqual(typed.curriculum?.examFormats.map((f) => f.format), ['mcq', 'long-answer']);
  assert.ok(curriculum.curriculum && curriculum.curriculum.examFormats.length > 0);
  for (const profile of Object.values(PROFILES)) assert.equal(profile.curriculum, undefined, 'a 1.x profile has no curriculum');
});

test('AC2: no code under src/ reads schemaVersion: a reader judges a document by its shapes, never by its label', () => {
  const root = resolve(import.meta.dirname, '../src');
  const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  assert.ok(files.length > 50, 'src/ holds the app\'s code');
  const reading = files.filter((f) => readFileSync(resolve(root, f), 'utf8').includes('schemaVersion'));
  assert.deepEqual(reading, [], 'these files read schemaVersion (known-issues-architecture-part3 §4, finding 3)');
});

test('AC2 records: validate now accepts a course chapter of 4 MCQs; 2.0 counts MCQs per book, which is the practice validator card\'s check (feature-04 AC8)', () => {
  const content = structuredClone(examples[0].versions[0].content);
  content.body.chapters[0].extras.mcqs.pop();
  assert.equal(content.body.chapters[0].extras.mcqs.length, 4);
  assert.deepEqual(validate(content, CREATED_AT), { valid: true }, 'the schema no longer fixes 5; the writer still does (AC3, AC4)');
});

// ---- AC3: every writer schema is 1.1's

test('AC3: the fixture names every schema this test calls, and nothing else', () => {
  assert.deepEqual(Object.keys(fixture.schemas).sort(), Object.values(SCHEMA_CALLS).flat().map(([key]) => key).sort());
  assert.deepEqual(Object.keys(fixture.extrasOrdered).sort(), Object.keys(PROFILES).sort());
});

test('AC3: every export of writer/schemas.ts is called here; an unknown one fails by name', () => {
  for (const [name, value] of Object.entries(schemas)) {
    assert.equal(typeof value, 'function', `${name} is a function`);
    if (!Object.hasOwn(SCHEMA_CALLS, name) && !LISTS.has(name)) {
      assert.fail(`writer/schemas.ts exports ${name}, which this test does not know how to call: add it to SCHEMA_CALLS and record it in test/fixtures/writer-schemas-1.1.json`);
    }
  }
  for (const name of [...Object.keys(SCHEMA_CALLS), ...LISTS]) assert.ok(Object.hasOwn(schemas, name), `writer/schemas.ts still exports ${name}`);
});

test('AC3: every writer schema, plain and strict, is exactly schema 1.1\'s once its descriptions are removed', () => {
  for (const [key, plain, strict] of everySchema()) {
    assert.deepEqual(bare(plain), fixture.schemas[key].plain, `${key}, plain`);
    assert.deepEqual(bare(strict), fixture.schemas[key].strict, `${key}, through strictSchema`);
  }
  for (const [key, profile] of Object.entries(PROFILES)) assert.deepEqual(schemas.extrasOrdered(profile), fixture.extrasOrdered[key], `extrasOrdered(${key})`);
});

test('AC3: read concretely: 5 MCQs and 3 QnA, an MCQ with no marks and no assertion-reason, a worksheet of items alone, no worked example, no exam format', () => {
  const chapter = schemas.chapterSchema(PROFILES.course);
  const extras = chapter.properties.extras.properties;
  assert.deepEqual([extras.mcqs.minItems, extras.mcqs.maxItems, extras.qna.minItems, extras.qna.maxItems], [5, 5, 3, 3]);
  assert.deepEqual(extras.mcqs.items, { $ref: '#/$defs/Mcq' });
  assert.deepEqual(chapter.$defs.Mcq.required, ['question', 'options', 'answer']);
  assert.deepEqual(schemas.extrasSchema(PROFILES.case).$defs.Mcq.required, ['question', 'options', 'answer', 'explanation']);
  assert.equal(chapter.$defs.Worksheet.oneOf, undefined);
  assert.deepEqual(chapter.$defs.Worksheet.required, ['items']);
  for (const [key, plain, strict] of everySchema()) {
    for (const name of ['marks', 'tasks', 'workedExamples', 'shortAnswers', 'numericals', 'caseBased', 'longAnswers', 'AssertionReason', 'WorksheetTask', 'WorkedExample', 'Marks']) {
      assert.deepEqual(keysNamed(plain, name), [], `${key} holds ${name}`);
      assert.deepEqual(keysNamed(strict, name), [], `${key} through strictSchema holds ${name}`);
    }
  }
});

test('AC3: no description left in any writer schema, plain or strict, speaks of schema 2.0\'s shapes', () => {
  for (const [key, plain, strict] of everySchema()) {
    for (const [at, text] of [...descriptions(plain), ...descriptions(strict)]) assert.doesNotMatch(text, SCHEMA_2_WORDS, `${key} at ${at}`);
  }
});

test('AC3: the worksheet item\'s description the writer sends is exactly schema 1.1\'s, word for word', () => {
  const v11 = 'write: a labelled blank to fill in; choose: tick one of the options; table: prefilled rows ("" for an empty cell) and blank rows; draw: a box to draw in.';
  for (const [key, plain] of everySchema()) {
    if (plain.$defs?.WorksheetItem) assert.equal(plain.$defs.WorksheetItem.description, v11, key);
  }
  assert.equal(schemas.chapterSchema(PROFILES.course).$defs.WorksheetItem.description, v11);
});

// ---- AC4: strict mode is never refused over a 2.0-only field

const KEY = 'sk-test-secret-123456';
const costRef = { bookId: 'b-schema-2', jobId: 'j-schema-2', attempt: 1 };
const reply = (body: object) => new Response(JSON.stringify({ model: 'deepseek-flash', ...body, usage: { prompt_cache_miss_tokens: 10, completion_tokens: 5 } }), { status: 200 });

/** A writer on `ai-text` with a fake `fetch` (no network): it answers `answers` in turn, in strict mode as a tool call, in JSON mode as content. */
function fakeWriter(mode: 'strict' | 'json', answers: unknown[]) {
  const seen: { body: Json }[] = [];
  const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
    seen.push({ body: JSON.parse(String(init?.body)) });
    const text = JSON.stringify(answers[Math.min(seen.length, answers.length) - 1]);
    const message = mode === 'strict' ? { tool_calls: [{ function: { name: 'answer', arguments: text } }] } : { content: text };
    return reply({ choices: [{ message }] });
  };
  const env = mode === 'strict' ? { DEEPSEEK_API_KEY: KEY, AI_SCHEMA_MODE: 'strict' } : { DEEPSEEK_API_KEY: KEY };
  const ai = createAiText({ settings: settingsFromEnv(env), fetch: fetch as typeof globalThis.fetch, record: async () => {} });
  return { writer: createWriter({ ai }), seen };
}

const spec = (profile: Profile, outline: Outline): WriterSpec => ({ profile, chapterCap: 7, costRef, outline });
const explained = (extras: Json): Json => {
  for (const mcq of extras.mcqs ?? []) mcq.explanation ??= 'Because this option is the right one.';
  return extras;
};
const wordsIn = (value: unknown): number =>
  typeof value === 'string'
    ? value.split(/\s+/).filter(Boolean).length
    : Array.isArray(value)
      ? value.reduce((n: number, v) => n + wordsIn(v), 0)
      : value !== null && typeof value === 'object'
        ? Object.entries(value).reduce((n, [k, v]) => n + (k === 'kind' || k === 'figureDescription' ? 0 : wordsIn(v)), 0)
        : 0;

/** Each part the writer asks for with an extra in it: its schema key in the fixture, what it is written for and the 1.x answer the samples hold. */
type Case = { name: string; key: string; spec: WriterSpec; ref: Parameters<ReturnType<typeof createWriter>['writePart']>[1]; feedback?: { targetWords: number }; answer: () => Json };

const caseBook = examples[1].versions[0].content;
const howTo = examples[2].versions[0].content;
const howToAnswer = (): Json => {
  const chapter = structuredClone(howTo.body.chapters[0]);
  return { ...chapter, steps: chapter.steps.map((s: Json) => ({ title: s.title, text: s.text, figureDescription: `Hands at work: ${s.title}` })), extras: explained(chapter.extras) };
};
const CASES: Case[] = [
  {
    name: 'a course chapter',
    key: 'chapterSchema(course)',
    spec: spec(PROFILES.course, { title: 'x', chapters: [{ title: 'y' }] }),
    ref: { kind: 'chapter', chapter: 0 },
    answer: () => chapterAnswer('en', 0),
  },
  {
    name: 'a case book chapter\'s extras',
    key: 'extrasSchema(case)',
    spec: spec(PROFILES.case, { title: caseBook.cover.title, chapters: caseBook.body.chapters.map((c: Json) => ({ title: c.title, cases: c.cases.map((k: Json) => ({ title: k.title })) })) }),
    ref: { kind: 'extras', chapter: 0 },
    answer: () => explained(structuredClone(caseBook.body.chapters[0].extras)),
  },
  {
    name: 'a how-to chapter',
    key: 'howToSchema(how-to)',
    spec: spec(PROFILES['how-to'], { title: howTo.cover.title, chapters: [{ title: howTo.body.chapters[0].title, targetWords: 600 }] }),
    ref: { kind: 'howto-chapter', chapter: 0 },
    feedback: { targetWords: wordsIn(howToAnswer()) },
    answer: howToAnswer,
  },
  {
    name: 'a picture book\'s Let\'s talk and play',
    key: 'letsTalkAndPlaySchema(picture)',
    spec: spec(PROFILES.picture, { title: 'x', chapters: [], parts: [{ title: 'y', pages: 4 }], letsTalkAndPlay: true }),
    ref: { kind: 'lets-talk-and-play' },
    answer: () => explained(structuredClone(examples[3].versions[0].content.body.letsTalkAndPlay)),
  },
];

test('AC4: in strict mode each writer part with every extra is accepted on the first call when answered in the 1.x shape, and is sent 1.1\'s schema', async () => {
  for (const c of CASES) {
    const { writer, seen } = fakeWriter('strict', [c.answer()]);
    await writer.writePart(c.spec, c.ref, c.feedback);
    assert.equal(seen.length, 1, `${c.name}: one paid call, no re-ask`);
    const sent = seen[0].body.tools[0].function.parameters;
    assert.deepEqual(bare(sent), fixture.schemas[c.key].strict, `${c.name}: the schema sent is 1.1's`);
    const mcq = (sent.properties.extras ?? sent).properties.mcqs.items;
    const worksheet = (sent.properties.extras ?? sent).properties.worksheet;
    const strict11 = fixture.schemas[c.key].strict;
    const extras11 = (strict11.properties.extras ?? strict11).properties;
    assert.deepEqual(mcq.required, extras11.mcqs.items.required, `${c.name}: Mcq required`);
    assert.deepEqual(worksheet.required, extras11.worksheet.required, `${c.name}: Worksheet required`);
    if (sent.properties.sections) assert.deepEqual(sent.properties.sections.items.required, strict11.properties.sections.items.required, `${c.name}: section required`);
    if (sent.properties.steps) assert.deepEqual(sent.properties.steps.items.required, strict11.properties.steps.items.required, `${c.name}: step required`);
  }
});

test('AC4: a course book assembled from the 1.x answers passes book-model.validate', async () => {
  const { writer } = fakeWriter('strict', [chapterAnswer('en', 0)]);
  const outline = { title: 'A Book', chapters: [{ title: 'y' }] };
  const { part } = await writer.writePart(spec(PROFILES.course, outline), { kind: 'chapter', chapter: 0 });
  const content = assemble(profileOf('en', { extrasOrdered: ALL }), outline, [part], backCoverAnswer('en'));
  assert.deepEqual(validate(content, CREATED_AT), { valid: true });
});

test('AC4: in JSON mode the same 1.x answers are accepted on the first call', async () => {
  for (const c of CASES) {
    const { writer, seen } = fakeWriter('json', [c.answer()]);
    await writer.writePart(c.spec, c.ref, c.feedback);
    assert.equal(seen.length, 1, `${c.name}: one paid call, no re-ask`);
  }
});

test('AC4: in JSON mode an MCQ with marks, a worksheet with tasks beside items, a section or step with worked examples is refused by the writer\'s schema and asked again', async () => {
  const worked = { given: ['u = -30 cm'], formula: '1/v + 1/u = 1/f', substitution: '1 / (1/(-20) - 1/(-30))', answer: 'v = -60 cm', check: 'It fits.' };
  const task = { kind: 'draw', label: 'Draw it.', answer: 'A mirror.' };
  const extrasOf = (answer: Json): Json => answer.extras ?? answer;
  const breaks: { name: string; cases: Case[]; change: (answer: Json) => void; words: RegExp }[] = [
    { name: 'an MCQ with marks', cases: CASES, change: (a) => (extrasOf(a).mcqs[0].marks = 1), words: /unexpected marks/ },
    { name: 'a worksheet with tasks beside items', cases: CASES, change: (a) => (extrasOf(a).worksheet.tasks = [task, task]), words: /unexpected tasks/ },
    { name: 'a section with worked examples', cases: CASES.slice(0, 1), change: (a) => (a.sections[0].workedExamples = [worked]), words: /unexpected workedExamples/ },
    { name: 'a step with worked examples', cases: CASES.slice(2, 3), change: (a) => (a.steps[0].workedExamples = [worked]), words: /unexpected workedExamples/ },
  ];
  for (const b of breaks) {
    for (const c of b.cases) {
      const broken = c.answer();
      b.change(broken);
      const { writer, seen } = fakeWriter('json', [broken, c.answer()]);
      await writer.writePart(c.spec, c.ref, c.feedback);
      assert.equal(seen.length, 2, `${c.name}, ${b.name}: refused, then asked again`);
      const prompt = JSON.stringify(seen[1].body.messages);
      assert.match(prompt, /Your last answer was refused/, `${c.name}, ${b.name}`);
      assert.match(prompt, b.words, `${c.name}, ${b.name}: the writer's own schema check refused it`);
    }
  }
});
