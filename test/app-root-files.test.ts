// p6-languages-catalogue-per-feature AC4 (ADR 0013 Decision 2): src/app's root holds only the files listed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

/** The files directly under `app` not in ROOT_FILES. Folders and names starting with `.` (a Finder `.DS_Store`, git-ignored) are not checked. */
function unlistedIn(app: string): string[] {
  return readdirSync(app, { withFileTypes: true })
    .filter((e) => !e.isDirectory() && !e.name.startsWith('.') && !ROOT_FILES.includes(e.name))
    .map((e) => `src/app/${e.name}`);
}

test('src/app\'s root holds only the files ADR 0013 Decision 2 lists (folders are not checked)', () => {
  const unlisted = unlistedIn(join(import.meta.dirname, '..', 'src', 'app'));
  assert.deepEqual(
    unlisted,
    [],
    `${unlisted.join(', ')}: not a listed root file of src/app. A card that adds a root file names it in its modules: ` +
      `(ebook-app/src/app/<file>) and adds it to ROOT_FILES in test/app-root-files.test.ts (ADR 0013 Decision 2).`,
  );
});

test('a .DS_Store or a folder at the root is not named; an unlisted file beside them is', () => {
  const app = mkdtempSync(join(tmpdir(), 'app-root-files-'));
  try {
    for (const name of ['layout.tsx', '.DS_Store', 'extra.ts']) writeFileSync(join(app, name), '');
    mkdirSync(join(app, 'new'));
    assert.deepEqual(unlistedIn(app), ['src/app/extra.ts']);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
