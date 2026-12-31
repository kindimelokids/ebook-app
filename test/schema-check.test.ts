import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { schemaProblem, schemaProblems, unsupportedKeyword } from '../src/modules/book-model/index.ts';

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

// The app's own copy (book-model owns it); test/book-schema-copy.test.ts checks it against the knowledge repo.
const bookSchema = JSON.parse(readFileSync(resolve(import.meta.dirname, '../src/modules/book-model/book-schema.json'), 'utf8'));

test('book-schema.json uses only keywords the check enforces or knows to be notes', () => {
  assert.equal(unsupportedKeyword(bookSchema), null);
});

test('book-schema.json: its seven sample books are valid', () => {
  const books = bookSchema.examples as { bookId: string }[];
  assert.equal(books.length, 7);
  for (const book of books) assert.equal(schemaProblem(book, bookSchema), null, book.bookId);
});

test('book-schema.json: a sample book broken in one place is refused, whichever keyword that place uses', () => {
  const book = () => structuredClone(bookSchema.examples[0]) as any;
  const refused = (change: (b: any) => void, words: RegExp) => {
    const b = book();
    change(b);
    bad(b, bookSchema, words);
  };
  refused((b) => (b.schemaVersion = '3.0'), /schemaVersion.*pattern/);
  refused((b) => (b.bookId = 'has spaces'), /bookId.*pattern/);
  refused((b) => (b.versions = []), /versions.*fewer than 1/);
  refused((b) => delete b.versions, /missing versions/);
  refused((b) => (b.extra = 1), /unexpected extra/);
  const withDef = (name: string) => ({ $defs: bookSchema.$defs, $ref: `#/$defs/${name}` });
  bad('line\nbreak', withDef('Text'), /must not match/);
  ok('one line', withDef('Text'));
});

/** `complete` on `schema` with a fake adapter that counts the paid calls and the metering rows. */
function counted() {
  const seen = { calls: 0, records: 0 };
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }),
    adapter: fakeAdapter(() => (seen.calls++, {})),
    record: async () => void seen.records++,
  });
  const ask = (schema: Record<string, unknown>) => ai.complete({ purpose: 'write', tier: 'basic', prompt: 'p', schema, costRef: {} });
  return { seen, ask };
}

test('AC1: a pattern that does not compile with the u flag is refused by name before any call', async () => {
  const schema = { type: 'object', properties: { a: { type: 'string', pattern: '\\_' } } };
  assert.match(unsupportedKeyword(schema) ?? '', /pattern "\\_".*#\/properties\/a/);
  const { seen, ask } = counted();
  await assert.rejects(ask(schema), (e: Error) => e.constructor === Error && /pattern "\\_"/.test(e.message));
  assert.deepEqual(seen, { calls: 0, records: 0 });
  assert.match(unsupportedKeyword({ pattern: '(' }) ?? '', /pattern "\("/);
  assert.match(unsupportedKeyword({ $defs: { P: { pattern: 5 } } }) ?? '', /pattern.*#\/\$defs\/P/);
  assert.equal(unsupportedKeyword({ pattern: '^[a-z]+\\d$' }), null);
});

test('AC2: a $ref cycle that never reaches data is refused by name before any call, with no RangeError', async () => {
  const cycles: Record<string, Record<string, unknown>> = {
    'self reference': { $ref: '#' },
    'allOf self reference': { allOf: [{ $ref: '#' }] },
    'anyOf self reference': { anyOf: [{ type: 'string' }, { $ref: '#' }] },
    'not self reference': { not: { $ref: '#' } },
    'if/then self reference': { if: { type: 'string' }, then: { $ref: '#' } },
    '$defs A to B to A': { $defs: { A: { $ref: '#/$defs/B' }, B: { $ref: '#/$defs/A' } }, $ref: '#/$defs/A' },
    '$defs cycle only reached through data': {
      $defs: { A: { allOf: [{ $ref: '#/$defs/B' }] }, B: { oneOf: [{ $ref: '#/$defs/A' }] } },
      type: 'object',
      properties: { x: { type: 'array', items: { $ref: '#/$defs/A' } } },
    },
  };
  for (const [name, schema] of Object.entries(cycles)) {
    assert.match(unsupportedKeyword(schema) ?? '', /\$ref.*without reaching any data/, name);
    const { seen, ask } = counted();
    await assert.rejects(ask(schema), (e: Error) => e.constructor === Error && /\$ref.*without reaching any data/.test(e.message), name);
    assert.deepEqual(seen, { calls: 0, records: 0 }, name);
  }
});

test('AC2: a $ref that reaches data before it repeats is still allowed, and a repeated target is not a cycle', async () => {
  const tree = {
    $defs: { Tree: { type: 'object', properties: { kids: { type: 'array', items: { $ref: '#/$defs/Tree' } }, next: { $ref: '#/$defs/Tree' } } }, S: { type: 'string' } },
    allOf: [{ $ref: '#/$defs/Tree' }, { $ref: '#/$defs/Tree' }],
    anyOf: [{ $ref: '#/$defs/S' }, { $ref: '#/$defs/S' }, { type: 'object' }],
  };
  assert.equal(unsupportedKeyword(tree), null);
  assert.equal(unsupportedKeyword({ type: 'object', properties: { a: { $ref: '#' } } }), null);
  ok({ kids: [{ kids: [] }], next: { next: {} } }, { ...tree, anyOf: undefined });
});

const KEYWORD = { patternProperties: {} };
/** The ten nesting places of AC3, and the two that make the three list keywords. Each holds `KEYWORD`, which must be refused with its path. */
const PLACES: Record<string, [Record<string, unknown>, RegExp]> = {
  properties: [{ properties: { a: KEYWORD } }, /patternProperties.*#\/properties\/a\b/],
  $defs: [{ $defs: { a: KEYWORD } }, /patternProperties.*#\/\$defs\/a\b/],
  items: [{ items: KEYWORD }, /patternProperties.*#\/items\b/],
  additionalProperties: [{ additionalProperties: KEYWORD }, /patternProperties.*#\/additionalProperties\b/],
  contains: [{ contains: KEYWORD }, /patternProperties.*#\/contains\b/],
  not: [{ not: KEYWORD }, /patternProperties.*#\/not\b/],
  if: [{ if: KEYWORD }, /patternProperties.*#\/if\b/],
  then: [{ then: KEYWORD }, /patternProperties.*#\/then\b/],
  else: [{ else: KEYWORD }, /patternProperties.*#\/else\b/],
  allOf: [{ allOf: [{ type: 'string' }, KEYWORD] }, /patternProperties.*#\/allOf\/1\b/],
  anyOf: [{ anyOf: [{ type: 'string' }, KEYWORD] }, /patternProperties.*#\/anyOf\/1\b/],
  oneOf: [{ oneOf: [{ type: 'string' }, KEYWORD] }, /patternProperties.*#\/oneOf\/1\b/],
};

test('AC3: an unsupported keyword is refused by name and path in every place a schema can nest', () => {
  for (const [place, [schema, words]] of Object.entries(PLACES)) {
    assert.match(unsupportedKeyword(schema) ?? '', words, place);
    assert.match(unsupportedKeyword({ properties: { deep: { items: { allOf: [schema] } } } }) ?? '', /patternProperties/, `${place}, nested`);
  }
});

test('AC3: the same places are refused through complete, before any call', async () => {
  for (const [place, [schema, words]] of Object.entries(PLACES)) {
    const { seen, ask } = counted();
    await assert.rejects(ask(schema), words, place);
    assert.deepEqual(seen, { calls: 0, records: 0 }, place);
  }
});

test('AC6: a keyword value of the wrong shape is refused by name and path, never coerced', async () => {
  const wrong: [Record<string, unknown>, RegExp][] = [
    [{ enum: 'abc' }, /enum.*must be a list/],
    [{ required: 'ab' }, /required.*must be a list of names/],
    [{ required: [1] }, /required.*must be a list of names/],
    [{ minimum: '5' }, /minimum.*must be a number/],
    [{ maximum: null }, /maximum.*must be a number/],
    [{ exclusiveMinimum: true }, /exclusiveMinimum.*must be a number/],
    [{ exclusiveMaximum: false }, /exclusiveMaximum.*must be a number/],
    [{ multipleOf: 0 }, /multipleOf.*above 0/],
    [{ multipleOf: '2' }, /multipleOf.*must be a number/],
    [{ minLength: -1 }, /minLength.*whole number/],
    [{ maxLength: 1.5 }, /maxLength.*whole number/],
    [{ minItems: '1' }, /minItems.*whole number/],
    [{ maxItems: -2 }, /maxItems.*whole number/],
    [{ minProperties: 0.5 }, /minProperties.*whole number/],
    [{ maxProperties: '3' }, /maxProperties.*whole number/],
    [{ minContains: -1 }, /minContains.*whole number/],
    [{ maxContains: 'x' }, /maxContains.*whole number/],
    [{ uniqueItems: 'yes' }, /uniqueItems.*true or false/],
    [{ type: { a: 1 } }, /type/],
    [{ type: 'constructor' }, /type "constructor"/],
    [{ format: ['date-time'] }, /format/],
  ];
  for (const [schema, words] of wrong) {
    const refused = unsupportedKeyword({ properties: { a: schema } }) ?? '';
    assert.match(refused, words, JSON.stringify(schema));
    assert.ok(refused.includes('#/properties/a'), refused);
    const { seen, ask } = counted();
    await assert.rejects(ask({ properties: { a: schema } }), words, JSON.stringify(schema));
    assert.deepEqual(seen, { calls: 0, records: 0 }, JSON.stringify(schema));
  }
  assert.equal(unsupportedKeyword({ enum: [null], required: [], minimum: 0, exclusiveMaximum: 2.5, multipleOf: 0.5, minLength: 0, uniqueItems: false, type: ['string', 'null'] }), null);
});

test('AC6: a $ref must point at a place walked as a schema', () => {
  const at = (ref: string, more: Record<string, unknown> = {}) => unsupportedKeyword({ properties: { a: { type: 'string' }, b: { $ref: ref } }, examples: [{ patternProperties: {} }], ...more });
  assert.equal(at('#/properties/a'), null);
  assert.equal(at('#'), null);
  assert.match(at('#/properties') ?? '', /\$ref "#\/properties".*not a schema/);
  assert.match(at('#/examples/0') ?? '', /\$ref "#\/examples\/0".*not a schema/);
  assert.match(at('#/properties/a/type') ?? '', /\$ref "#\/properties\/a\/type"/);
  assert.match(at('#/$defs') ?? '', /\$ref "#\/\$defs"/);
  assert.match(at('#/%') ?? '', /\$ref "#\/%".*does not point inside/);
  assert.equal(at('#/$defs/a%20b', { $defs: { 'a b': true } }), null);
  assert.equal(at('#/properties/a', { properties: { a: true, b: { $ref: '#/properties/a' } } }), null);
});

test('AC7: maxProperties is enforced, and so is a lowercase t or z in a date-time (RFC 3339 allows both)', () => {
  bad({ a: 1, b: 2 }, { maxProperties: 1 }, /at most 1 propert/);
  ok({ a: 1 }, { maxProperties: 1 });
  ok('2026-12-29t10:00:00z', { format: 'date-time' });
  ok('2026-12-29t10:00:00+05:30', { format: 'date-time' });
});

test('AC7: a $ref pointer unescapes ~1 as / and ~0 as ~', () => {
  const schema = { $defs: { 'a/b': { type: 'string' }, 'c~d': { type: 'integer' }, '~1': { type: 'boolean' } }, properties: { x: { $ref: '#/$defs/a~1b' }, y: { $ref: '#/$defs/c~0d' }, z: { $ref: '#/$defs/~01' } } };
  assert.equal(unsupportedKeyword(schema), null);
  ok({ x: 'text', y: 3, z: true }, schema);
  bad({ x: 1 }, schema, /\.x.*string/);
  bad({ y: 'no' }, schema, /\.y.*integer/);
  bad({ z: 'no' }, schema, /\.z.*boolean/);
});

test('AC7: a leap second is accepted only at 23:59:60 UTC', () => {
  bad('2026-12-29T10:00:60Z', { format: 'date-time' }, /date-time/);
  bad('2026-12-29T23:59:60+05:30', { format: 'date-time' }, /date-time/);
  bad('2026-12-29T23:58:60Z', { format: 'date-time' }, /date-time/);
  ok('2026-12-31T23:59:60Z', { format: 'date-time' });
  ok('2026-12-31T23:59:60.5Z', { format: 'date-time' });
  ok('2027-01-01T05:29:60+05:30', { format: 'date-time' });
  ok('2026-12-31T18:59:60-05:00', { format: 'date-time' });
  bad('2026-12-29T10:00:61Z', { format: 'date-time' }, /date-time/);
  ok('2026-12-29T10:00:59Z', { format: 'date-time' });
});

test('m3 AC1: a cycle through if or through else is refused by name before any call, and a mutant that drops either from SAME_VALUE fails here', async () => {
  const cycles: Record<string, Record<string, unknown>> = {
    'if self reference': { if: { $ref: '#' } },
    'else self reference': { if: { type: 'string' }, else: { $ref: '#' } },
    'if through $defs': { $defs: { A: { if: { $ref: '#/$defs/A' } } }, $ref: '#/$defs/A' },
  };
  for (const [name, schema] of Object.entries(cycles)) {
    assert.match(unsupportedKeyword(schema) ?? '', /\$ref.*without reaching any data/, name);
    const { seen, ask } = counted();
    await assert.rejects(ask(schema), (e: Error) => e.constructor === Error && /\$ref.*without reaching any data/.test(e.message), name);
    assert.deepEqual(seen, { calls: 0, records: 0 }, name);
  }
});

test('m3 AC1: legal recursion that reaches data directly through items, additionalProperties and contains is accepted', () => {
  const again = { anyOf: [{ type: 'string' }, { $ref: '#' }] };
  const legal: Record<string, Record<string, unknown>> = {
    items: { type: 'array', items: again },
    additionalProperties: { type: 'object', additionalProperties: again },
    contains: { type: 'array', contains: again },
  };
  for (const [name, schema] of Object.entries(legal)) assert.equal(unsupportedKeyword(schema), null, name);
  ok(['a', ['b', ['c']]], legal.items);
  bad(['a', [1]], legal.items, /matches none of the allowed/);
  ok({ k: 'a', j: { m: 'b' } }, legal.additionalProperties);
  ok([1, ['x']], legal.contains);
});

test('m3 AC2: enum, type, anyOf and oneOf that no value can satisfy are refused by name before any call, and type null is not read as "null"', async () => {
  const wrong: [Record<string, unknown>, RegExp][] = [
    [{ enum: [] }, /enum.*at least one value/],
    [{ type: [] }, /type.*type name/],
    [{ anyOf: [] }, /anyOf.*at least one schema/],
    [{ oneOf: [] }, /oneOf.*at least one schema/],
    [{ type: null }, /type.*type name/],
    [{ type: [null] }, /type.*type name/],
    [{ type: [3] }, /type.*type name/],
    [{ type: ['string', null] }, /type.*type name/],
    [{ allOf: [] }, /allOf.*at least one schema/],
  ];
  for (const [schema, words] of wrong) {
    const full = { type: 'object', properties: { k: schema }, required: ['k'] };
    const refused = unsupportedKeyword(full) ?? '';
    assert.match(refused, words, JSON.stringify(schema));
    assert.ok(refused.includes('#/properties/k'), refused);
    const { seen, ask } = counted();
    await assert.rejects(ask(full), words, JSON.stringify(schema));
    assert.deepEqual(seen, { calls: 0, records: 0 }, JSON.stringify(schema));
  }
  for (const schema of [{ enum: [null] }, { type: ['null'] }, { type: 'null' }, { anyOf: [true] }, { oneOf: [{ type: 'string' }] }, { required: [] }]) {
    assert.equal(unsupportedKeyword({ properties: { k: schema } }), null, JSON.stringify(schema));
  }
});

test('m3 AC3: 20 chained $defs that each point twice at the next finish at once, so the loopFree memo is needed', () => {
  const $defs: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) $defs[`D${i}`] = i === 19 ? { type: 'string' } : { allOf: [{ $ref: `#/$defs/D${i + 1}` }, { $ref: `#/$defs/D${i + 1}` }] };
  const schema = { $defs, $ref: '#/$defs/D0' };
  const start = performance.now();
  const refused = unsupportedKeyword(schema);
  const ms = performance.now() - start;
  assert.equal(refused, null);
  // With the memo this takes about 2 ms; without it the walk doubles with each level (15.8 s at 20), so 3 s fails it on any host.
  assert.ok(ms < 3000, `the check took ${Math.round(ms)} ms`);
});

const chained = (combine: 'allOf' | 'anyOf') => {
  const $defs: Record<string, unknown> = {};
  for (let i = 0; i < 20; i++) $defs[`D${i}`] = i === 19 ? { type: 'string' } : { [combine]: [{ $ref: `#/$defs/D${i + 1}` }, { $ref: `#/$defs/D${i + 1}` }] };
  return { $defs, $ref: '#/$defs/D0' };
};

test('m4 AC1: schemaProblem on 20 chained $defs that each point twice at the next finishes in under 100 ms', () => {
  const start = performance.now();
  const problem = schemaProblem('x', chained('allOf'));
  const ms = performance.now() - start;
  assert.equal(problem, null);
  // Without a memo the walk doubles with each level (about 1.7 s at 20 levels), so 100 ms fails it.
  assert.ok(ms < 100, `schemaProblem took ${Math.round(ms)} ms`);
  const failing = performance.now();
  assert.equal(schemaProblem(5, chained('anyOf')), 'the answer matches none of the allowed shapes');
  assert.deepEqual(schemaProblems(5, chained('allOf')), ['the answer is not of type string']);
  assert.ok(performance.now() - failing < 100, `a refused value took ${Math.round(performance.now() - failing)} ms`);
});

test('m4 AC1: schemaProblems gives the same answers when one shape judges one value twice, once as an alternative and once in full', () => {
  const $defs = { O: { properties: { a: { type: 'string' }, b: { type: 'string' } } } };
  const both = ['the answer.a is not of type string', 'the answer.b is not of type string'];
  assert.deepEqual(schemaProblems({ a: 1, b: 2 }, { $defs, if: { $ref: '#/$defs/O' }, else: { $ref: '#/$defs/O' } }), both);
  assert.deepEqual(schemaProblems({ a: 1, b: 2 }, { $defs, anyOf: [{ $ref: '#/$defs/O' }, true], allOf: [{ $ref: '#/$defs/O' }, { $ref: '#/$defs/O' }] }), both);
  assert.deepEqual(schemaProblems({ a: 1, b: 2 }, { $defs, not: { not: { $ref: '#/$defs/O' } }, $ref: '#/$defs/O' }), [
    ...both,
    'the answer matches a shape it must not match',
  ]);
  assert.deepEqual(schemaProblems([{ a: 1 }, { a: 1 }], { $defs, items: { allOf: [{ $ref: '#/$defs/O' }, { $ref: '#/$defs/O' }] } }), [
    'the answer[0].a is not of type string',
    'the answer[1].a is not of type string',
  ]);
  assert.equal(schemaProblem({ a: 1, b: 2 }, { $defs, if: { $ref: '#/$defs/O' }, else: { $ref: '#/$defs/O' } }), 'the answer.a is not of type string');
});
