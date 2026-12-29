import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { schemaProblem, unsupportedKeyword } from '../src/modules/ai-text/schema-check.ts';

const ok = (value: unknown, schema: Record<string, unknown>) => assert.equal(schemaProblem(value, schema), null);
const bad = (value: unknown, schema: Record<string, unknown>, words: RegExp) => {
  const problem = schemaProblem(value, schema);
  assert.ok(problem !== null, `expected a problem for ${JSON.stringify(value)}`);
  assert.match(problem, words);
};

test('pattern and minimum are enforced: the finding 2 example is no longer valid', () => {
  bad({ id: 'ABC 123' }, { type: 'object', properties: { id: { pattern: '^[a-z]+$' } } }, /id.*pattern/);
  bad({ n: -5 }, { type: 'object', properties: { n: { minimum: 1 } } }, /n.*at least 1/);
  ok({ id: 'abc', n: 1 }, { type: 'object', properties: { id: { pattern: '^[a-z]+$' }, n: { minimum: 1 } } });
  ok('anywhere in it', { pattern: 'where' });
});

test('maximum, exclusive bounds and multipleOf are enforced on numbers only', () => {
  bad(11, { maximum: 10 }, /at most 10/);
  bad(10, { exclusiveMaximum: 10 }, /below 10/);
  bad(1, { exclusiveMinimum: 1 }, /above 1/);
  bad(7, { multipleOf: 5 }, /multiple of 5/);
  ok(10, { maximum: 10, multipleOf: 5 });
  ok('text', { minimum: 100 });
});

test('oneOf needs exactly one match; anyOf at least one; not none', () => {
  const either = { oneOf: [{ type: 'string' }, { type: 'integer' }] };
  bad({ x: 1 }, either, /none of the allowed/);
  ok('a', either);
  ok(3, either);
  bad(3, { oneOf: [{ type: 'integer' }, { minimum: 1 }] }, /more than one/);
  bad(true, { anyOf: [{ type: 'string' }, { type: 'integer' }] }, /none of the allowed/);
  bad('x', { not: { type: 'string' } }, /must not match/);
  ok(1, { not: { type: 'string' } });
});

test('const and enum compare whole values, objects and arrays included', () => {
  bad('b', { const: 'a' }, /must be "a"/);
  ok({ a: [1, { b: 2 }], c: null }, { const: { c: null, a: [1, { b: 2 }] } });
  bad({ a: 1 }, { const: { a: 2 } }, /must be/);
  ok({ k: 1 }, { enum: [{ k: 1 }, 'x'] });
  bad({ k: 2 }, { enum: [{ k: 1 }, 'x'] }, /not one of/);
});

test('type may be a list, and null is a type', () => {
  ok(null, { type: ['string', 'null'] });
  ok('a', { type: ['string', 'null'] });
  bad(3, { type: ['string', 'null'] }, /string or null/);
  bad(1.5, { type: 'integer' }, /integer/);
});

test('if, then and else pick the branch the value is in', () => {
  const schema = { if: { properties: { kind: { const: 'a' } } }, then: { required: ['x'] }, else: { required: ['y'] } };
  ok({ kind: 'a', x: 1 }, schema);
  bad({ kind: 'a' }, schema, /missing x/);
  ok({ kind: 'b', y: 1 }, schema);
  bad({ kind: 'b', x: 1 }, schema, /missing y/);
  ok({ kind: 'b' }, { if: { properties: { kind: { const: 'a' } } }, then: { required: ['x'] } });
});

test('$ref follows a pointer into $defs, with its sibling keywords, and a recursive schema ends with the data', () => {
  const schema = {
    $defs: { Name: { type: 'string', minLength: 2 }, Tree: { type: 'object', properties: { name: { $ref: '#/$defs/Name' }, kids: { type: 'array', items: { $ref: '#/$defs/Tree' } } }, required: ['name'] } },
    $ref: '#/$defs/Tree',
  };
  ok({ name: 'ab', kids: [{ name: 'cd', kids: [] }] }, schema);
  bad({ name: 'ab', kids: [{ name: 'c' }] }, schema, /kids\[0\]\.name.*shorter than 2/);
  bad({ name: 1 }, { $defs: { N: { type: 'string' } }, properties: { name: { $ref: '#/$defs/N', description: 'x' } } }, /name.*string/);
});

test('properties, required and additionalProperties apply to an object even when type is left out; additionalProperties may be a schema', () => {
  bad({ extra: 1 }, { properties: {}, additionalProperties: false }, /unexpected extra/);
  bad({}, { required: ['a'] }, /missing a/);
  bad({ a: 'x' }, { additionalProperties: { type: 'integer' } }, /\.a.*integer/);
  ok({ a: 1 }, { additionalProperties: { type: 'integer' } });
  bad({ a: 1 }, { properties: { a: false } }, /\.a/);
  ok('not an object', { required: ['a'], additionalProperties: false });
});

test('arrays: contains with minContains and maxContains, uniqueItems, minProperties, minLength by character', () => {
  const med = { const: 'medical' };
  bad(['a'], { contains: med }, /contain/);
  ok(['a'], { contains: med, minContains: 0, maxContains: 1 });
  bad(['medical', 'medical'], { contains: med, minContains: 0, maxContains: 1 }, /at most 1/);
  bad(['medical'], { contains: med, minContains: 2 }, /at least 2/);
  bad([1, 2, 1], { uniqueItems: true }, /repeats/);
  bad([{ a: 1 }, { a: 1 }], { uniqueItems: true }, /repeats/);
  ok([1, 2], { uniqueItems: true });
  bad({}, { minProperties: 1 }, /at least 1 propert/);
  bad('é', { minLength: 2 }, /shorter than 2/);
  ok('😀😀', { maxLength: 2 });
});

test('format date-time is enforced, and a date that does not exist is not one', () => {
  ok('2026-12-29T10:00:00Z', { format: 'date-time' });
  ok('2026-12-29T10:00:00.5+05:30', { format: 'date-time' });
  bad('2026-02-30T10:00:00Z', { format: 'date-time' }, /date-time/);
  bad('2026-12-29', { format: 'date-time' }, /date-time/);
  ok(5, { format: 'date-time' });
});

test('a keyword the check cannot enforce is refused by name, never skipped', () => {
  assert.match(unsupportedKeyword({ type: 'object', properties: { a: { patternProperties: {} } } }) ?? '', /patternProperties.*#\/properties\/a/);
  assert.match(unsupportedKeyword({ items: [{ type: 'string' }] }) ?? '', /items/);
  assert.match(unsupportedKeyword({ format: 'email' }) ?? '', /format "email"/);
  assert.match(unsupportedKeyword({ type: 'strng' }) ?? '', /type "strng"/);
  assert.match(unsupportedKeyword({ $ref: '#/$defs/Missing' }) ?? '', /\$ref.*Missing/);
  assert.match(unsupportedKeyword({ $ref: 'https://elsewhere/x.json' }) ?? '', /\$ref/);
  assert.match(unsupportedKeyword({ allOf: [{ unevaluatedProperties: false }] }) ?? '', /unevaluatedProperties.*#\/allOf\/0/);
  assert.equal(unsupportedKeyword({ type: 'object', properties: { a: { type: 'string', description: 'd', default: 'x' } }, $defs: {}, title: 't', examples: [{}] }), null);
});

test('complete refuses an unsupported keyword before the paid call, and meters nothing', async () => {
  let calls = 0;
  let records = 0;
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }),
    adapter: fakeAdapter(() => void calls++),
    record: async () => void records++,
  });
  const schema = { type: 'object', patternProperties: { '^a': { type: 'string' } } };
  await assert.rejects(ai.complete({ purpose: 'write', tier: 'basic', prompt: 'p', schema, costRef: {} }), /patternProperties/);
  assert.equal(calls, 0);
  assert.equal(records, 0);
});

test('complete returns an answer only when it matches a $ref, oneOf and pattern schema', async () => {
  const schema = { $defs: { Id: { type: 'string', pattern: '^[a-z]+$' } }, type: 'object', properties: { id: { $ref: '#/$defs/Id' }, v: { oneOf: [{ type: 'string' }, { type: 'integer' }] } }, required: ['id', 'v'] };
  const answers: unknown[] = [{ id: 'ABC 123', v: 1 }, { id: 'abc', v: { x: 1 } }, { id: 'abc', v: 1 }];
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }), adapter: fakeAdapter(() => answers.shift()), record: async () => {} });
  const ask = () => ai.complete({ purpose: 'write', tier: 'basic', prompt: 'p', schema, costRef: {} });
  await assert.rejects(ask(), { kind: 'invalid-answer' });
  await assert.rejects(ask(), { kind: 'invalid-answer' });
  assert.deepEqual((await ask()).json, { id: 'abc', v: 1 });
});

const bookSchema = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../knowledge-repo/projects/ebook-generator/architecture/book-schema.json'), 'utf8'));

test('book-schema.json uses only keywords the check enforces or knows to be notes', () => {
  assert.equal(unsupportedKeyword(bookSchema), null);
});

test('book-schema.json: its six sample books are valid', () => {
  const books = bookSchema.examples as { bookId: string }[];
  assert.equal(books.length, 6);
  for (const book of books) assert.equal(schemaProblem(book, bookSchema), null, book.bookId);
});

test('book-schema.json: a sample book broken in one place is refused, whichever keyword that place uses', () => {
  const book = () => structuredClone(bookSchema.examples[0]) as any;
  const refused = (change: (b: any) => void, words: RegExp) => {
    const b = book();
    change(b);
    bad(b, bookSchema, words);
  };
  refused((b) => (b.schemaVersion = '2.0'), /schemaVersion.*pattern/);
  refused((b) => (b.bookId = 'has spaces'), /bookId.*pattern/);
  refused((b) => (b.versions = []), /versions.*fewer than 1/);
  refused((b) => delete b.versions, /missing versions/);
  refused((b) => (b.extra = 1), /unexpected extra/);
  const withDef = (name: string) => ({ $defs: bookSchema.$defs, $ref: `#/$defs/${name}` });
  bad('line\nbreak', withDef('Text'), /must not match/);
  ok('one line', withDef('Text'));
});
