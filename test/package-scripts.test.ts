import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Runs the `test` script of package.json, exactly as written, in a throwaway folder that holds `files` (path -> source),
 * and returns what the script did. Every fixture test file appends its own path to `ran.txt` when it runs.
 */
function runNpmTest(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'npm-test-script-'));
  try {
    const all: Record<string, string> = { 'test/helpers/tsx-register.ts': '', ...files };
    for (const [path, source] of Object.entries(all)) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      const body = path.endsWith('.test.ts')
        ? `import { appendFileSync } from 'node:fs';\nappendFileSync('ran.txt', '${path}\\n');\n${source}`
        : source;
      writeFileSync(join(dir, path), body);
    }
    const env: Record<string, string | undefined> = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}` };
    delete env.NODE_TEST_CONTEXT; // the script starts its own `node --test`, not a child of this one
    const run = spawnSync('sh', ['-c', scripts().test], { cwd: dir, env, encoding: 'utf8' });
    const ranFile = join(dir, 'ran.txt');
    const ran = existsSync(ranFile) ? readFileSync(ranFile, 'utf8').split('\n').filter(Boolean).sort() : [];
    return { status: run.status, stderr: run.stderr, output: run.stdout + run.stderr, ran };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const passes = 'import { test } from "node:test";\ntest("passes", () => {});\n';
const fails = 'import { test } from "node:test";\ntest("fails", () => { throw new Error("this suite is pending"); });\n';

test('AC19: npm test runs every test file under test/ and under tests/, and no helper', () => {
  const run = runNpmTest({
    'test/a.test.ts': passes,
    'test/helpers/h.test.ts': passes,
    'tests/d/probe.test.ts': passes,
    'tests/d/deeper/probe.test.ts': passes,
    'tests/d/support.ts': '',
  });
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, ['test/a.test.ts', 'tests/d/deeper/probe.test.ts', 'tests/d/probe.test.ts']);
});

test('AC1: npm test skips every test file under a directory listed in tests/PENDING and runs every other suite', () => {
  const run = runNpmTest({
    'test/a.test.ts': passes,
    'tests/live/z.test.ts': passes,
    'tests/pend/x.test.ts': fails,
    'tests/pend/deeper/y.test.ts': fails,
    'tests/pend-also-live/w.test.ts': passes,
    'tests/PENDING': '# a comment\n\ntests/pend  p9-card-one p9-card-two\n   \n',
  });
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, ['test/a.test.ts', 'tests/live/z.test.ts', 'tests/pend-also-live/w.test.ts']);
});

test('AC1: a suite that is not listed in tests/PENDING still fails npm test', () => {
  const run = runNpmTest({
    'tests/live/z.test.ts': fails,
    'tests/pend/x.test.ts': passes,
    'tests/PENDING': 'tests/pend  p9-card-one\n',
  });
  assert.notEqual(run.status, 0, run.output);
  assert.deepEqual(run.ran, ['tests/live/z.test.ts']);
});

const badLines: Array<[string, string]> = [
  ['a directory that does not exist', 'tests/missing  p9-card-one'],
  ['a path outside tests/', 'src  p9-card-one'],
  ['a path that climbs out of tests/', 'tests/../test  p9-card-one'],
  ['no implementer card', 'tests/pend'],
  ['a separator that is not a card', 'tests/pend - p9-card-one'],
  ['a card id with a capital letter', 'tests/pend  P9-Card'],
];

for (const [what, line] of badLines) {
  test(`AC2: npm test fails loudly, naming the line, for ${what}`, () => {
    const run = runNpmTest({
      'tests/pend/x.test.ts': passes,
      'tests/live/z.test.ts': passes,
      'tests/PENDING': `# header\n\n${line}\n`,
    });
    assert.notEqual(run.status, 0, run.output);
    assert.ok(run.stderr.includes(`tests/PENDING line 3`), `the line number is not named:\n${run.stderr}`);
    assert.ok(run.stderr.includes(line), `the line is not named:\n${run.stderr}`);
    assert.deepEqual(run.ran, [], 'a suite ran although tests/PENDING is wrong');
  });
}

test('AC2: tests/PENDING of this repo is a valid file', () => {
  const lines = readFileSync(join(root, 'tests', 'PENDING'), 'utf8').split('\n').map((l) => l.trim());
  for (const line of lines.filter((l) => l && !l.startsWith('#'))) {
    const [dir, ...cards] = line.split(/\s+/);
    assert.ok(existsSync(join(root, dir)), `tests/PENDING names ${dir}, which is not a directory`);
    assert.ok(cards.length > 0, `tests/PENDING names no card for ${dir}`);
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
