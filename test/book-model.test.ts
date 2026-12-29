import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validate, sectionsOf, pageRange, type Profile } from '../src/modules/book-model/index.ts';
import { CREATED_AT, sampleContent } from './helpers/course-book.ts';

const problemsOf = (content: unknown, createdAt = CREATED_AT) => {
  const result = validate(content, createdAt);
  assert.equal(result.valid, false);
  return result.valid ? [] : result.problems;
};

test('validate accepts the schema 1.1 sample Course books in English and in Hindi', () => {
  assert.deepEqual(validate(sampleContent('en'), CREATED_AT), { valid: true });
  assert.deepEqual(validate(sampleContent('hi'), CREATED_AT), { valid: true });
});

test('validate refuses a table row whose cells differ from its columns, naming the table', () => {
  const content = sampleContent('en');
  const table = content.body.chapters[0].extras.worksheet.items[3];
  assert.equal(table.kind, 'table');
  table.rows[2] = ['Wed', '', 'one more'];
  const problems = problemsOf(content);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].part, 'body.chapters[0].extras.worksheet.items[3].rows[2]');
  assert.match(problems[0].problem, /3 cells.*2 columns/);
});

test('validate refuses a copyright year that is not the year of createdAt, naming copyrightPage.year', () => {
  const problems = problemsOf(sampleContent('en'), '2027-01-02T10:00:00+05:30');
  assert.deepEqual(problems.map((p) => p.part), ['copyrightPage.year']);
  assert.match(problems[0].problem, /2026.*2027/);
});

test('the year is the year of createdAt in UTC, so a version made just after midnight in India still matches', () => {
  assert.deepEqual(validate(sampleContent('en'), '2027-01-01T00:30:00+05:30'), { valid: true });
});

test('validate refuses a createdAt that is not a date-time, naming createdAt', () => {
  assert.deepEqual(problemsOf(sampleContent('en'), 'yesterday').map((p) => p.part), ['createdAt']);
});

test('validate refuses a course chapter with no intro, which schema 1.1 requires', () => {
  const content = sampleContent('en');
  delete content.body.chapters[1].intro;
  assert.deepEqual(problemsOf(content).map((p) => p.part), ['body.chapters[1].intro']);
});

test('validate names the part a schema rule breaks, and refuses what is not an object', () => {
  const content = sampleContent('en');
  content.cover.title = 7;
  assert.deepEqual(problemsOf(content).map((p) => p.part), ['cover.title']);
  assert.deepEqual(problemsOf('not a book').map((p) => p.part), ['content']);
  assert.deepEqual(problemsOf(null).map((p) => p.part), ['content']);
});

test('validate reports every rule it can find in one run: a schema break does not hide the year', () => {
  const content = sampleContent('en');
  content.cover.title = 7;
  const problems = problemsOf(content, '2030-01-01T00:00:00Z');
  assert.deepEqual(problems.map((p) => p.part).sort(), ['copyrightPage.year', 'cover.title']);
});

test('sectionsOf(course) is feature-05 section B in order, and pageRange(n) is n to n+2', () => {
  assert.deepEqual(sectionsOf('course'), ['title', 'intro', 'openerImage', 'sections', 'summary', 'extras']);
  assert.deepEqual(pageRange(24), [24, 26]);
  assert.deepEqual(pageRange(300), [300, 302]);
});

test('Profile is the type of schema 1.1 profile, and the sample profile fits it', () => {
  const profile: Profile = sampleContent('en').profile;
  assert.equal(profile.type, 'course-workbook');
  const caseBook: Profile = { ...profile, type: 'reference-case-book', caseHeadingSet: 'general' };
  assert.equal(caseBook.caseHeadingSet, 'general');
});
