import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findConditionals, KNOWN } from './helpers/conditionals.ts';

test('AC15 (d): the conditionals in the source are listed in KNOWN, each with the words it shows: a new one fails here until the drive is shown to reach it (the rendered check then reads those words)', () => {
  const key = (c: { file: string; condition: string }) => `${c.file}: ${c.condition}`;
  const found = findConditionals().map(key).sort();
  assert.deepEqual(found, KNOWN.map(key).sort(), 'a conditional that draws words is not in KNOWN (test/helpers/conditionals.ts), or one listed is gone');
});
