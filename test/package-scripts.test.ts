import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Runs the `test` script of package.json, exactly as written, in a throwaway folder that holds `files` (path -> source),
 * and returns what the script did. Every fixture test file appends its own path to `ran.txt` when it runs.
 */
function runNpmTest(files: Record<string, string>, links: Record<string, string> = {}) {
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
    for (const [path, target] of Object.entries(links)) symlinkSync(target, join(dir, path));
    // NODE_TEST_CONTEXT unset: the script starts its own `node --test`, not a child of this one
    const env = { ...process.env, PATH: `${dirname(process.execPath)}:${process.env.PATH}`, NODE_TEST_CONTEXT: undefined };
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

test('p6-f02-01 m2 Low 8: running the script leaves nothing in the checkout: its files are written in a temporary folder, not under tests/', () => {
  const before = readdirSync(root).sort();
  const run = runNpmTest({ 'tests/d/probe.test.ts': passes });
  assert.deepEqual(run.ran, ['tests/d/probe.test.ts'], run.output);
  assert.deepEqual(readdirSync(root).sort(), before, 'a run of the script left a file or folder in the checkout');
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
  ['an existing directory outside tests/', 'src  p9-card-one'],
  ['the directory test/ of the implementers', 'test  p9-card-one'],
  ['a path that climbs out of tests/', 'tests/../test  p9-card-one'],
  ['a file, not a directory', 'tests/live/l.test.ts  p9-card-one'],
  ['a doubled slash', 'tests/pend//  p9-card-one'],
  ['a directory spelled in the wrong case', 'tests/PEND  p9-card-one'],
  ['a path below a file', 'tests/live/l.test.ts/b  p9-card-one'],
  ['a directory name with a space', 'tests/with space  p9-card-one'],
  ['no implementer card', 'tests/pend'],
  ['a separator that is not a card', 'tests/pend - p9-card-one'],
  ['a card id with a capital letter', 'tests/pend  P9-Card'],
];

const dirs = {
  'src/keep.ts': '',
  'test/a.test.ts': passes,
  'tests/pend/x.test.ts': passes,
  'tests/live/z.test.ts': passes,
  'tests/live/l.test.ts': passes,
  'tests/with space/s.test.ts': passes,
};

for (const [what, line] of badLines) {
  test(`AC2: npm test fails loudly, naming the line, for ${what}`, () => {
    const run = runNpmTest({ ...dirs, 'tests/PENDING': `# header\n\n${line}\n` });
    assert.notEqual(run.status, 0, run.output);
    assert.ok(run.stderr.includes(`tests/PENDING line 3`), `the line number is not named:\n${run.stderr}`);
    assert.ok(run.stderr.includes(line), `the line is not named:\n${run.stderr}`);
    assert.deepEqual(run.ran, [], 'a suite ran although tests/PENDING is wrong');
  });
}

test('AC2: npm test reports every bad line, not only the first', () => {
  const run = runNpmTest({
    ...dirs,
    'tests/PENDING': 'tests/missing  p9-card-one\ntests/pend  p9-card-one\ntest  p9-card-one\ntests/pend\n',
  });
  assert.notEqual(run.status, 0, run.output);
  for (const named of ['line 1 (tests/missing  p9-card-one)', 'line 3 (test  p9-card-one)', 'line 4 (tests/pend)']) {
    assert.ok(run.stderr.includes(named), `${named} is not reported:\n${run.stderr}`);
  }
  assert.ok(!run.stderr.includes('line 2'), `a good line is reported:\n${run.stderr}`);
});

for (const [what, parent, listed] of [
  ['an earlier part spelled in the wrong case', 'tests/a/b', 'tests/A/b'],
  ['an earlier part in another Unicode form', 'tests/caf\u00e9/b', 'tests/cafe\u0301/b'],
]) {
  test(`AC1: npm test fails loudly, naming the line, for ${what}`, () => {
    const run = runNpmTest({ 'test/a.test.ts': passes, [`${parent}/x.test.ts`]: passes, 'tests/PENDING': `${listed}  p9-card-one\n` });
    assert.notEqual(run.status, 0, run.output);
    assert.ok(run.stderr.includes(`tests/PENDING line 1 (${listed}  p9-card-one)`), run.stderr);
    assert.ok(!run.output.includes('skipping'), run.output);
    assert.deepEqual(run.ran, []);
  });
}

test('m1 AC2: npm test does not follow a symlinked directory, so its files neither run twice nor escape tests/PENDING', () => {
  const run = runNpmTest(
    { 'test/a.test.ts': passes, 'tests/real/r.test.ts': fails, 'tests/live/z.test.ts': passes, 'tests/PENDING': 'tests/real  p9-card-one\n' },
    { 'tests/link': 'real', 'tests/livelink': 'live', 'tests/loop': '..' },
  );
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, ['test/a.test.ts', 'tests/live/z.test.ts']);
});

test('m1 AC3: npm test names a line whose directory has a parent that does not exist, with no stack trace', () => {
  const line = 'tests/nope/b  p9-card-one';
  const run = runNpmTest({ ...dirs, 'tests/PENDING': `# header\n\n${line}\n` });
  assert.notEqual(run.status, 0, run.output);
  assert.ok(run.stderr.includes(`tests/PENDING line 3 (${line})`), run.stderr);
  assert.ok(!run.stderr.includes('    at '), `a stack trace was printed:\n${run.stderr}`);
  assert.deepEqual(run.ran, []);
});

for (const [what, line, links] of [
  ['a symlinked directory', 'tests/link  p9-card-one', { 'tests/link': 'real' }],
  ['a path through a symlinked directory', 'tests/link/sub  p9-card-one', { 'tests/link': 'real' }],
  ['a symlink to the repo root', 'tests/loop  p9-card-one', { 'tests/loop': '..' }],
] as Array<[string, string, Record<string, string>]>) {
  test(`m2 AC2: npm test refuses ${what}, naming the line, and runs no suite`, () => {
    const run = runNpmTest(
      { 'test/a.test.ts': passes, 'tests/real/r.test.ts': fails, 'tests/real/sub/s.test.ts': fails, 'tests/PENDING': `${line}\n` },
      links,
    );
    assert.notEqual(run.status, 0, run.output);
    assert.ok(run.stderr.includes(`tests/PENDING line 1 (${line})`), run.stderr);
    assert.ok(!run.output.includes('skipping'), run.output);
    assert.deepEqual(run.ran, []);
  });
}

test('m2 AC3: npm test runs a test file that is a symlink, under test/ and under tests/', () => {
  const linked = (name: string) => `import { appendFileSync } from 'node:fs';\nappendFileSync('ran.txt', '${name}\\n');\n`;
  const run = runNpmTest(
    { 'test/real.ts': linked('test/linked.test.ts'), 'tests/d/real.ts': linked('tests/d/linked.test.ts') },
    { 'test/linked.test.ts': 'real.ts', 'tests/d/linked.test.ts': 'real.ts' },
  );
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.ran, ['test/linked.test.ts', 'tests/d/linked.test.ts']);
});

for (const [what, line, links] of [
  ['a path that goes through a file', 'tests/live/z.test.ts/sub  p9-card-one', {}],
  ['a dangling symlink', 'tests/dangling  p9-card-one', { 'tests/dangling': 'nowhere' }],
] as Array<[string, string, Record<string, string>]>) {
  test(`AC4: npm test names ${what} and still reports the other bad lines`, () => {
    const run = runNpmTest(
      { 'test/a.test.ts': passes, 'tests/live/z.test.ts': passes, 'tests/PENDING': `${line}\ntests/missing  p9-card-two\n` },
      links,
    );
    assert.notEqual(run.status, 0, run.output);
    assert.ok(run.stderr.includes(`tests/PENDING line 1 (${line})`), run.stderr);
    assert.ok(run.stderr.includes('tests/PENDING line 2 (tests/missing  p9-card-two)'), run.stderr);
    assert.ok(!run.stderr.includes('    at '), `a stack trace was printed:\n${run.stderr}`);
    assert.deepEqual(run.ran, []);
  });
}

test('AC1: a directory listed with one trailing slash is skipped, as without it', () => {
  const run = runNpmTest({ ...dirs, 'tests/pend/x.test.ts': fails, 'tests/PENDING': 'tests/pend/  p9-card-one\n' });
  assert.equal(run.status, 0, run.output);
  assert.ok(!run.ran.includes('tests/pend/x.test.ts'));
  assert.ok(run.ran.includes('test/a.test.ts'));
});

test('AC1: npm test refuses to run when tests/PENDING leaves no test file, rather than letting node find its own', () => {
  const run = runNpmTest({ 'tests/pend/x.test.ts': passes, 'tests/PENDING': 'tests/pend  p9-card-one\n' });
  assert.notEqual(run.status, 0, run.output);
  assert.match(run.stderr, /no test files/);
  assert.deepEqual(run.ran, []);
});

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

test('AC20: npm test runs one test file at a time (ADR 0010 Decision 2)', () => {
  assert.match(scripts().test, /--test --test-concurrency=1/);
});

test('AC20: npm test loads .tsx files, through the hook in test/helpers', () => {
  assert.match(scripts().test, /--import \.\/test\/helpers\/tsx-register\.ts/);
});

test('p6-f03-17a AC4: npm run dev runs, in local mode, the runner that starts next dev and the worker entry, with no new dependency', async () => {
  assert.equal(scripts().dev, 'APP_MODE=local node src/worker/dev.ts');
  const dev = await import('../src/worker/dev.ts');
  assert.deepEqual(dev.WEB, ['next', ['dev']]);
  assert.deepEqual(dev.WORKER, [process.execPath, ['src/worker/index.ts']]);
  assert.ok(existsSync(join(root, dev.WORKER[1][0])), 'the worker entry is not where the runner starts it');
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['next', 'pg', 'pg-boss', 'react', 'react-dom', 'sharp']);
});
