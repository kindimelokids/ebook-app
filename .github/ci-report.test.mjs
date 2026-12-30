// Run by hand and by the workflow: node --test .github/ci-report.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { report } from './ci-report.mjs';

const green = [
  'tests/PENDING: skipping tests/a/ tests/b/',
  '✔ passes (1.3ms)',
  '﹣ skips (0.2ms) # why',
  'ℹ tests 3',
  'ℹ suites 0',
  'ℹ pass 2',
  'ℹ fail 0',
  'ℹ cancelled 0',
  'ℹ skipped 1',
  'ℹ todo 0',
].join('\n');

const red = [
  '✖ fails here (1.4ms)',
  'ℹ tests 2',
  'ℹ pass 1',
  'ℹ fail 1',
  'ℹ skipped 0',
  '',
  '✖ failing tests:',
  '',
  'test at a.test.mjs:3:1',
  '✖ fails here (1.4ms)',
  '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
  '  ',
  '  1 !== 2',
  '      at TestContext.<anonymous> (file:///x/a.test.mjs:3:32)',
].join('\n');

test('a green log gives one notice with the counts and the PENDING skip', () => {
  const out = report(green);
  assert.equal(out.length, 1);
  assert.match(out[0], /^::notice title=Test counts::/);
  assert.match(out[0], /tests 3, pass 2, fail 0, skipped 1/);
  assert.match(out[0], /PENDING: tests\/a\/ tests\/b\//);
});

test('a red log also gives one error per failed test, with its name and first error', () => {
  const out = report(red);
  assert.equal(out.length, 2);
  assert.match(out[1], /^::error title=Failed test%3A fails here::/);
  assert.match(out[1], /AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal:/);
  assert.doesNotMatch(out[1], /\n/);
});

test('a log with no summary is reported as an error, not silence', () => {
  const out = report('npm ERR! something');
  assert.match(out[0], /^::error title=Test counts::no test summary/);
});
