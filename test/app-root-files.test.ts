// p6-languages-catalogue-per-feature AC4 (ADR 0013 Decision 2): src/app's root holds only the files listed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT_FILES = [
  'layout.tsx',
  'page.tsx',
  'not-found.tsx',
  'error.tsx',
  'global-error.tsx',
  'page-context.ts',
  'client-lang.ts',
  'error-screen.tsx',
  'composition.ts',
  'ai.ts',
  'local-ai.ts',
];

test('src/app\'s root holds only the files ADR 0013 Decision 2 lists (folders are not checked)', () => {
  const app = join(import.meta.dirname, '..', 'src', 'app');
  const unlisted = readdirSync(app, { withFileTypes: true })
    .filter((e) => !e.isDirectory() && !ROOT_FILES.includes(e.name))
    .map((e) => `src/app/${e.name}`);
  assert.deepEqual(
    unlisted,
    [],
    `${unlisted.join(', ')}: not a listed root file of src/app. A card that adds a root file names it in its modules: ` +
      `(ebook-app/src/app/<file>) and adds it to ROOT_FILES in test/app-root-files.test.ts (ADR 0013 Decision 2).`,
  );
});
