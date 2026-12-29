import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import * as aiText from '../src/modules/ai-text/index.ts';
import { validate, sectionsOf, pageRange, type Profile } from '../src/modules/book-model/index.ts';
import { CREATED_AT, sampleContent } from './helpers/course-book.ts';

const problemsOf = (content: unknown, createdAt = CREATED_AT) => {
  const result = validate(content, createdAt);
  assert.equal(result.valid, false);
  return result.valid ? [] : result.problems;
};

test('AC2: validate accepts the schema 1.1 sample Course books in English and in Hindi', () => {
  assert.deepEqual(validate(sampleContent('en'), CREATED_AT), { valid: true });
  assert.deepEqual(validate(sampleContent('hi'), CREATED_AT), { valid: true });
});

test('AC2: validate refuses a table row whose cells differ from its columns, naming the table', () => {
  const content = sampleContent('en');
  const table = content.body.chapters[0].extras.worksheet.items[3];
  assert.equal(table.kind, 'table');
  table.rows[2] = ['Wed', '', 'one more'];
  const problems = problemsOf(content);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].part, 'body.chapters[0].extras.worksheet.items[3].rows[2]');
  assert.match(problems[0].problem, /3 cells.*2 columns/);
});

test('AC2: a table row with too few cells is refused, naming the row', () => {
  const content = sampleContent('en');
  content.body.chapters[0].extras.worksheet.items[3].rows[0] = ['Mon'];
  const problems = problemsOf(content);
  assert.deepEqual(problems.map((p) => p.part), ['body.chapters[0].extras.worksheet.items[3].rows[0]']);
  assert.match(problems[0].problem, /1 cells.*2 columns/);
});

test('AC2: validate refuses a copyright year that is not the year of createdAt, naming copyrightPage.year', () => {
  const problems = problemsOf(sampleContent('en'), '2027-01-02T10:00:00+05:30');
  assert.deepEqual(problems.map((p) => p.part), ['copyrightPage.year']);
  assert.match(problems[0].problem, /2026.*2027/);
});

test('AC2: the year is the calendar year at the offset written in createdAt, as the user who made the version saw it, not UTC', () => {
  const at = (createdAt: string, year: number) => {
    const content = sampleContent('en');
    content.copyrightPage.year = year;
    return validate(content, createdAt);
  };
  assert.deepEqual(at('2027-01-01T02:00:00+05:30', 2027), { valid: true }, 'New Year in India, still 2026 in UTC');
  assert.deepEqual(at('2026-12-31T23:30:00-05:00', 2026), { valid: true }, 'still 2026 in New York, already 2027 in UTC');
  assert.deepEqual(at('2026-12-31T23:30:00Z', 2026), { valid: true });
  const refused = at('2027-01-01T02:00:00+05:30', 2026);
  assert.equal(refused.valid, false);
  assert.match(refused.valid ? '' : refused.problems[0].problem, /2026.*2027/);
});

test('AC2: validate refuses a createdAt that is not a date-time, naming createdAt', () => {
  assert.deepEqual(problemsOf(sampleContent('en'), 'yesterday').map((p) => p.part), ['createdAt']);
});

test('AC2: validate refuses a course chapter with no intro, which schema 1.1 requires', () => {
  const content = sampleContent('en');
  delete content.body.chapters[1].intro;
  assert.deepEqual(problemsOf(content).map((p) => p.part), ['body.chapters[1].intro']);
});

test('AC2: validate names the part a schema rule breaks, and refuses what is not an object', () => {
  const content = sampleContent('en');
  content.cover.title = 7;
  assert.deepEqual(problemsOf(content).map((p) => p.part), ['cover.title']);
  assert.deepEqual(problemsOf('not a book').map((p) => p.part), ['content']);
  assert.deepEqual(problemsOf(null).map((p) => p.part), ['content']);
});

test('AC2: validate reports every rule it can find in one run: a schema break does not hide the year', () => {
  const content = sampleContent('en');
  content.cover.title = 7;
  const problems = problemsOf(content, '2030-01-01T00:00:00Z');
  assert.deepEqual(problems.map((p) => p.part).sort(), ['copyrightPage.year', 'cover.title']);
});

test('AC2: sectionsOf(course) is feature-05 section B in order, and pageRange(n) is n to n+2', () => {
  assert.deepEqual(sectionsOf('course'), ['title', 'intro', 'openerImage', 'sections', 'summary', 'extras']);
  assert.deepEqual(pageRange(24), [24, 26]);
  assert.deepEqual(pageRange(300), [300, 302]);
});

test('AC2: Profile is the type of schema 1.1 profile, and the sample profile fits it', () => {
  const profile: Profile = sampleContent('en').profile;
  assert.equal(profile.type, 'course-workbook');
  const caseBook: Profile = { ...profile, type: 'reference-case-book', caseHeadingSet: 'general' };
  assert.equal(caseBook.caseHeadingSet, 'general');
});

test('importing book-model loads no ai-text, metering, db or pg module: layout and render may call it and reach no database', () => {
  const root = resolve(import.meta.dirname, '..');
  const run = spawnSync(
    process.execPath,
    ['--import', './test/helpers/tsx-register.ts', 'test/helpers/loaded-modules.ts', resolve(root, 'src/modules/book-model/index.ts')],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(run.status, 0, run.stderr);
  const loaded = (JSON.parse(run.stdout) as string[]).map((url) => decodeURIComponent(new URL(url).pathname).slice(root.length + 1));
  assert.ok(loaded.includes('src/modules/book-model/index.ts'));
  assert.deepEqual(loaded.filter((file) => !file.startsWith('src/modules/book-model/')), [], 'book-model loads nothing outside itself');
});

test('the schema check is book-model\'s: ai-text uses it and does not offer it', () => {
  assert.equal('schemaProblem' in aiText, false);
});
