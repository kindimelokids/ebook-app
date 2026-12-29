import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const copy = resolve(import.meta.dirname, '../src/modules/book-model/book-schema.json');
const original = resolve(import.meta.dirname, '../../knowledge-repo/projects/ebook-generator/architecture/book-schema.json');

// The only skip in the suite: this is a check that two repos agree, not a test of behaviour, and it cannot run without the other repo.
const skip = existsSync(original)
  ? false
  : `skipped: no knowledge repo at ${original}, so this cannot check that src/modules/book-model/book-schema.json is still a copy of architecture/book-schema.json. Check out knowledge-repo beside this app to run it.`;

test('the book schema copy in book-model is byte for byte the one in the knowledge repo', { skip }, () => {
  assert.ok(
    readFileSync(copy).equals(readFileSync(original)),
    'src/modules/book-model/book-schema.json differs from architecture/book-schema.json: refresh the copy (see src/modules/book-model/README.md)',
  );
});
