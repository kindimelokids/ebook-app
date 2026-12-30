// p6-languages-catalogue-per-feature (ADR 0011 Decision 1): the words live in one catalogue folder per feature, merged in one place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { t } from '../src/modules/languages/index.ts';

const dir = join(import.meta.dirname, '..', 'src', 'modules', 'languages', 'catalogue');
const FOLDERS = ['core', ...Array.from({ length: 12 }, (_, i) => `f${String(i + 1).padStart(2, '0')}`)];
const LANGS = ['en', 'hi'] as const;

type Words = Record<string, string>;

async function folderWords(folder: string, lang: string): Promise<Words> {
  return (await import(pathToFileURL(join(dir, folder, `${lang}.ts`)).href)).default as Words;
}

/** Each key defined in more than one folder of one language, as "<lang>: <key> in <folder> and <folder>". */
function twice(byFolder: [string, Words][], lang: string): string[] {
  const seen = new Map<string, string>();
  const found: string[] = [];
  for (const [folder, words] of byFolder) {
    for (const key of Object.keys(words)) {
      const first = seen.get(key);
      if (first === undefined) seen.set(key, folder);
      else found.push(`${lang}: ${key} in ${first} and ${folder}`);
    }
  }
  return found;
}

/** The catalogue's folders, its own files, and each folder's files, sorted; names starting with `.` (a Finder `.DS_Store`, git-ignored) left out. */
function shape(root: string): { folders: string[]; files: string[]; inside: Record<string, string[]> } {
  const shown = (names: string[]) => names.filter((n) => !n.startsWith('.')).sort();
  const entries = readdirSync(root, { withFileTypes: true });
  const folders = shown(entries.filter((e) => e.isDirectory()).map((e) => e.name));
  const files = shown(entries.filter((e) => !e.isDirectory()).map((e) => e.name));
  return { folders, files, inside: Object.fromEntries(folders.map((f) => [f, shown(readdirSync(join(root, f)))])) };
}

test('the catalogue is one folder per feature, f01 to f12, and core, each with en.ts and hi.ts, and the merge', () => {
  const { folders, files, inside } = shape(dir);
  assert.deepEqual(folders, [...FOLDERS].sort());
  assert.deepEqual(files, ['index.ts']);
  for (const folder of FOLDERS) assert.deepEqual(inside[folder], ['en.ts', 'hi.ts'], folder);
});

test('a .DS_Store beside index.ts or in a folder does not change the catalogue\'s shape', () => {
  const root = mkdtempSync(join(tmpdir(), 'languages-catalogue-'));
  try {
    for (const name of ['index.ts', '.DS_Store']) writeFileSync(join(root, name), '');
    mkdirSync(join(root, 'core'));
    for (const name of ['en.ts', 'hi.ts', '.DS_Store']) writeFileSync(join(root, 'core', name), '');
    assert.deepEqual(shape(root), { folders: ['core'], files: ['index.ts'], inside: { core: ['en.ts', 'hi.ts'] } });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('no key is defined in two folders, in either language', async () => {
  const found: string[] = [];
  for (const lang of LANGS) {
    const byFolder: [string, Words][] = [];
    for (const folder of FOLDERS) byFolder.push([folder, await folderWords(folder, lang)]);
    found.push(...twice(byFolder, lang));
  }
  assert.deepEqual(found, [], `a key is defined in two folders:\n${found.join('\n')}`);
});

test('each folder has a Hindi entry for each of its English keys, and the reverse', async () => {
  for (const folder of FOLDERS) {
    const en = await folderWords(folder, 'en');
    const hi = await folderWords(folder, 'hi');
    assert.deepEqual(Object.keys(hi).sort(), Object.keys(en).sort(), folder);
  }
});

test('catalogue/index.ts merges every folder: each word of each folder is the merged one', async () => {
  const merged = (await import(pathToFileURL(join(dir, 'index.ts')).href)) as Record<string, Words>;
  for (const lang of LANGS) {
    const all: Words = {};
    for (const folder of FOLDERS) Object.assign(all, await folderWords(folder, lang));
    assert.deepEqual(merged[lang], all, lang);
  }
});

test('core holds the words no one feature owns: app.name, nav.*, notfound.* and error.*', async () => {
  const core = Object.keys(await folderWords('core', 'en'));
  assert.ok(core.includes('app.name') && core.some((k) => k.startsWith('nav.')), core.join(' '));
  assert.ok(core.some((k) => k.startsWith('notfound.')) && core.some((k) => k.startsWith('error.')), core.join(' '));
});

test('Key is the union of every folder\'s English keys: a key of core, of f02 and of f03 type-check, an unknown key does not', () => {
  assert.equal(t('app.name', 'en'), 'Book Workshop');
  assert.equal(t('form.back', 'en'), 'Back');
  assert.equal(t('book.answerKey', 'en'), 'Answer key');
  // @ts-expect-error -- `tsc --noEmit` fails here if `Key` ever widens to accept any string.
  assert.throws(() => t('no.such.key', 'en'), /no\.such\.key/);
});
