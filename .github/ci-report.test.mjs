// Run by hand and by the workflow: node --test .github/ci-report.test.mjs
import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { report } from './ci-report.mjs';

// Real `node --test` output from Node v24.14.0: 3 failures, a nested describe, a failing before hook with
// a cancelled test, a todo test, and a name holding a comma and a percent sign.
const real = readFileSync(new URL('./ci-report.fixture.log', import.meta.url), 'utf8');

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
  'ℹ cancelled 0',
  'ℹ skipped 0',
  'ℹ todo 0',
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
  assert.match(out[0], /tests 3, pass 2, fail 0, cancelled 0, skipped 1, todo 0/);
  assert.match(out[0], /PENDING: tests\/a\/ tests\/b\//);
});

test('a red log also gives one error per failed test, with its name and first error', () => {
  const out = report(red);
  assert.equal(out.length, 2);
  assert.match(out[1], /^::error file=a\.test\.mjs,line=3,title=Failed test%3A fails here::/);
  assert.match(out[1], /AssertionError \[ERR_ASSERTION\]: Expected values to be strictly equal:/);
  assert.doesNotMatch(out[1], /\n/);
});

test('a log with no summary is reported as an error, not silence', () => {
  const out = report('npm ERR! something');
  assert.match(out[0], /^::error title=Test counts::no test summary/);
});

test('real Node 24 output: counts include cancelled and todo', () => {
  const out = report(real);
  assert.equal(out[0], '::notice title=Test counts::tests 5, pass 0, fail 3, cancelled 1, skipped 0, todo 1');
});

test('real Node 24 output: one annotation per failure, each with its file, line, name and first error', () => {
  const out = report(real).slice(1);
  assert.equal(out.length, 5);
  assert.equal(out[0], '::error file=f.test.mjs,line=2,title=Failed test%3A top fail::AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:');
  assert.equal(out[1], '::error file=f.test.mjs,line=3,title=Failed test%3A nested fail::Error: boom nested');
  assert.equal(out[2], "::error file=f.test.mjs,line=4,title=Failed test%3A never runs::'test did not finish before its parent and was cancelled'");
  assert.equal(out[3], '::error file=f.test.mjs,line=4,title=Failed test%3A hooked::Error: hook broke');
});

test('real Node 24 output: a comma and a percent sign in a name are escaped', () => {
  const out = report(real);
  assert.equal(out[5], '::error file=f.test.mjs,line=5,title=Failed test%3A odd%2C name 100%25::AssertionError [ERR_ASSERTION]: odd failed');
});
