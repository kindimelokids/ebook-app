import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import * as aiText from '../src/modules/ai-text/index.ts';
import { validate, schemaProblem, bookSchema, versionTime, sectionsOf, pageRange, type Profile } from '../src/modules/book-model/index.ts';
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

test('m1 AC1: validate reports every schema problem, each naming its part: three chapters with three defects give three problems', () => {
  const content = sampleContent('en');
  delete content.body.chapters[0].summary;
  content.body.chapters[1].extras.mcqs = 'x';
  content.body.chapters[2].title = 7;
  const problems = problemsOf(content);
  assert.deepEqual(
    problems.map((p) => p.part),
    ['body.chapters[0]', 'body.chapters[1].extras.mcqs', 'body.chapters[2].title'],
  );
  assert.match(problems[0].problem, /missing summary/);
  assert.match(problems[2].problem, /not of type string/);
});

test('m1 AC1: a defect the schema finds and the rules it cannot check are reported together, and no problem is repeated', () => {
  const content = sampleContent('en');
  content.body.chapters[0].title = 7;
  content.body.chapters[3].title = 7;
  delete content.body.chapters[1].intro;
  content.body.chapters[1].extras.worksheet.items[3].rows[2] = ['Wed', '', 'one more'];
  const problems = problemsOf(content);
  assert.deepEqual(
    problems.map((p) => p.part).sort(),
    ['body.chapters[0].title', 'body.chapters[1].intro', 'body.chapters[1].extras.worksheet.items[3].rows[2]', 'body.chapters[3].title'].sort(),
  );
  assert.equal(new Set(problems.map((p) => `${p.part}|${p.problem}`)).size, problems.length);
});

test('m1 AC1: a body that is not an object is reported once, the problem the two shapes that refuse it share is not repeated', () => {
  const content = sampleContent('en');
  content.body = null;
  const problems = problemsOf(content);
  assert.equal(problems.filter((p) => p.part === 'body').length, 1);
  assert.equal(new Set(problems.map((p) => `${p.part}|${p.problem}`)).size, problems.length);
});

test('m1 AC1: the first problem is the one schemaProblem gives, which still answers only that one', () => {
  const content = sampleContent('en');
  content.body.chapters[0].title = 7;
  content.body.chapters[2].title = 7;
  const problems = problemsOf(content);
  assert.equal(problems.length, 2);
  assert.equal(problems[0].problem, schemaProblem(content, { $ref: '#/$defs/BookContent', $defs: bookSchema.$defs } as never));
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

test('AC1: versionTime writes an instant at +05:30, the same instant', () => {
  assert.equal(versionTime(Date.parse('2026-12-31T19:00:00.000Z')), '2027-01-01T00:30:00+05:30');
  assert.equal(versionTime(Date.parse('2026-06-15T06:29:59.000Z')), '2026-06-15T11:59:59+05:30');
  assert.equal(versionTime(0), '1970-01-01T05:30:00+05:30');
});

test('AC1: versionTime keeps a fraction of a second, so the instant is never another', () => {
  const ms = Date.parse('2026-12-31T19:00:00.250Z');
  const text = versionTime(ms);
  assert.equal(text, '2027-01-01T00:30:00.250+05:30');
  assert.equal(Date.parse(text), ms);
});

test('AC1: versionTime is the same instant for any whole-second time', () => {
  for (const iso of ['2026-02-28T18:29:59Z', '2026-02-28T18:30:00Z', '2024-02-29T18:30:00Z', '2026-12-31T18:29:59Z', '2026-12-31T18:30:00Z']) {
    assert.equal(Date.parse(versionTime(Date.parse(iso))), Date.parse(iso));
  }
});

test('AC1: versionTime throws on a non-finite time', () => {
  for (const bad of [NaN, Infinity, -Infinity]) assert.throws(() => versionTime(bad));
});

test('AC1: versionTime throws a RangeError for a time whose local year is outside 0000-9999', () => {
  for (const bad of [1e15, Date.parse('9999-12-31T18:30:00Z'), -62198755200000, Date.now() * 1000, -62167239000001]) {
    assert.throws(() => versionTime(bad), RangeError, `ms ${bad}`);
  }
});

test('AC1: versionTime writes the first and last local instants of years 0000 and 9999', () => {
  assert.equal(versionTime(-62167239000000), '0000-01-01T00:00:00+05:30');
  assert.equal(versionTime(Date.parse('9999-12-31T18:29:59.999Z')), '9999-12-31T23:59:59.999+05:30');
});

test('AC2: versionTime keeps a fraction under 100 ms as three digits, the same instant', () => {
  for (const [iso, fraction] of [['2026-12-31T19:00:00.005Z', '.005'], ['2026-12-31T19:00:00.050Z', '.050'], ['2026-12-31T19:00:00.099Z', '.099'], ['2026-12-31T19:00:00.001Z', '.001']]) {
    const ms = Date.parse(iso);
    const text = versionTime(ms);
    assert.equal(text, `2027-01-01T00:30:00${fraction}+05:30`);
    assert.equal(Date.parse(text), ms);
  }
});

test('AC3: versionTime floors a sub-millisecond part, the way a Date keeps whole milliseconds', () => {
  assert.equal(versionTime(0.5), '1970-01-01T05:30:00+05:30');
  assert.equal(versionTime(1767205800000.7), '2026-01-01T00:00:00+05:30');
  assert.equal(Date.parse(versionTime(1767205800000.7)), 1767205800000);
  assert.equal(versionTime(-0.5), '1970-01-01T05:29:59.999+05:30');
});

test('AC2: the year rule passes for the local year across 18:30 UTC on 31 December', () => {
  const check = (iso: string, year: number) => {
    const content = sampleContent('en');
    content.copyrightPage.year = year;
    return validate(content, versionTime(Date.parse(iso)));
  };
  assert.deepEqual(check('2026-12-31T18:29:59Z', 2026), { valid: true });
  assert.deepEqual(check('2026-12-31T18:30:00Z', 2027), { valid: true });
  assert.equal(check('2026-12-31T18:30:00Z', 2026).valid, false);
  assert.equal(check('2026-12-31T18:29:59Z', 2027).valid, false);
});

test('AC3: versionTime reads no clock and imports nothing', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(resolve('src/modules/book-model/version-time.ts'), 'utf8');
  assert.doesNotMatch(source, /Date\.now|new Date\(\)|^\s*import /m);
  assert.equal(versionTime(1e12), versionTime(1e12));
});
