import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

/** The file patterns `npm test` hands to `node --test`, as written in package.json (quotes stripped). */
function patterns(): string[] {
  const script: string = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts.test;
  const words = script.split(/\s+/);
  return words
    .filter((word, i) => !word.startsWith('-') && word !== 'node' && words[i - 1] !== '--import')
    .map((word) => word.replace(/^['"]|['"]$/g, ''));
}

const matched = () => patterns().flatMap((p) => globSync(p, { cwd: root }));

test('AC19: npm test runs every test file under test/ and under tests/, and no helper', () => {
  const dir = join(root, 'tests', `throwaway-${process.pid}`);
  mkdirSync(join(dir, 'deeper'), { recursive: true });
  try {
    writeFileSync(join(dir, 'probe.test.ts'), '');
    writeFileSync(join(dir, 'deeper', 'probe.test.ts'), '');
    writeFileSync(join(dir, 'support.ts'), '');
    const files = matched().map((f) => f.split('\\').join('/'));
    assert.ok(files.includes('test/package-scripts.test.ts'), 'a test under test/ is not run');
    const here = `tests/throwaway-${process.pid}`;
    assert.ok(files.includes(`${here}/probe.test.ts`), 'a test under tests/<dir>/ is not run');
    assert.ok(files.includes(`${here}/deeper/probe.test.ts`), 'a test under tests/<dir>/<dir>/ is not run');
    assert.ok(!files.includes(`${here}/support.ts`), 'a helper that is no test is run as one');
    assert.ok(!files.some((f) => f.startsWith('test/helpers/')), 'a helper under test/helpers is run as a test');
  } finally {
    rmSync(join(root, 'tests', `throwaway-${process.pid}`), { recursive: true, force: true });
  }
});

const scripts = (): Record<string, string> => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts;

test('AC2: npm start does not turn on the local sign-in stand-in; a named script for the local run does', () => {
  const s = scripts();
  assert.doesNotMatch(s.start, /APP_MODE/, '`npm start` sets APP_MODE: a self-hosted start would sign every visitor in');
  assert.equal(s['start:local'], 'APP_MODE=local next start');
});

test('AC20: npm test loads .tsx files, through the hook in test/helpers', () => {
  assert.match(scripts().test, /--import \.\/test\/helpers\/tsx-register\.ts/);
});
