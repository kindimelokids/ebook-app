import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { strictSchema } from '../src/modules/book-model/index.ts';

test('strict mode gets a $ref as the shape it points to, and no $defs: strict mode reads neither keyword', () => {
  const schema = {
    type: 'object',
    properties: { first: { $ref: '#/$defs/Name', description: 'the first name' }, list: { type: 'array', items: { $ref: '#/$defs/Name' } } },
    $defs: { Name: { type: 'string', minLength: 1, description: 'a name' } },
  };
  const sent = strictSchema(schema) as any;
  assert.deepEqual(sent.properties.first, { type: 'string', description: 'the first name' });
  assert.deepEqual(sent.properties.list.items, { type: 'string', description: 'a name' });
  assert.ok(!JSON.stringify(sent).includes('$'));
});

test('a $ref through another $ref, and into a oneOf, is followed to the end', () => {
  const schema = {
    $ref: '#/$defs/Outer',
    $defs: {
      Outer: { type: 'object', properties: { x: { $ref: '#/$defs/Either' } } },
      Either: { oneOf: [{ $ref: '#/$defs/Leaf' }, { type: 'integer' }] },
      Leaf: { type: 'string' },
    },
  };
  const sent = strictSchema(schema) as any;
  assert.deepEqual(sent.properties.x.anyOf, [{ type: 'string' }, { type: 'integer' }]);
  assert.deepEqual(sent.required, ['x']);
});

test('a const is sent as a one-value enum, since strict mode has no const', () => {
  const sent = strictSchema({ type: 'object', properties: { kind: { const: 'write' }, label: { type: 'string' } } }) as any;
  assert.deepEqual(sent.properties.kind, { enum: ['write'] });
});

test('a $ref that leads back to itself cannot be sent in strict mode and says so, before any call', () => {
  const schema = { type: 'object', properties: { next: { $ref: '#' } } };
  assert.throws(() => strictSchema(schema), /recursive/);
});

test('a recursive schema in strict mode is the caller\'s bug: a plain error before any call, as for an unsupported keyword', async () => {
  const calls: unknown[] = [];
  const records: unknown[] = [];
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'sk-test-secret-123456', AI_SCHEMA_MODE: 'strict' }),
    adapter: fakeAdapter((request) => void calls.push(request)),
    record: async (ref) => void records.push(ref),
  });
  const schema = { type: 'object', properties: { next: { $ref: '#' } } };
  await assert.rejects(
    ai.complete({ purpose: 'write', tier: 'basic', prompt: 'x', schema, costRef: { orderRef: 'o-1' } }),
    (e: Error) => e.name === 'Error' && /ai-text write: .*recursive/.test(e.message),
  );
  assert.equal(calls.length, 0);
  assert.equal(records.length, 0);
});
