import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { literalWords } from './helpers/literals.ts';

const root = new URL('..', import.meta.url).pathname;

function screenFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return screenFiles(p);
    return /\.tsx$/.test(name) || /^(layout|page)\.ts$/.test(name) ? [p] : [];
  });
}

test('the finder sees JSX text, a text attribute, a shown string and a metadata title', () => {
  const sample = `export const A = () => <div title="Hi there" aria-label="x y"><b>Hello</b>{'shown'}{t('k')}</div>;
export const metadata = { title: 'A title' };`;
  assert.deepEqual(literalWords('a.tsx', sample), ['Hi there', 'x y', 'Hello', 'shown', 'A title']);
  assert.deepEqual(literalWords('a.tsx', `export const A = () => <div className="a b">{t('k')}</div>;`), []);
});

test('no literal string in the screen files: every word comes from languages.t', () => {
  const dirs = ['src/app', 'src/modules/orders', 'src/modules/ui-kit'].map((d) => join(root, d));
  const files = dirs.flatMap(screenFiles);
  assert.ok(files.length >= 4, `found only ${files.length} screen files`);
  for (const f of files) {
    const words = literalWords(f, readFileSync(f, 'utf8'));
    assert.deepEqual(words, [], `${relative(root, f)} writes its own words`);
  }
});
