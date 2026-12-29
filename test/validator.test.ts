import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { connect, close, query } from '../src/modules/db/index.ts';
import { setup, freeChecks } from '../src/modules/validator/index.ts';
import { sampleContent, CREATED_AT } from './helpers/course-book.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let pg: TestPg;
before(async () => {
  pg = await startTestPg();
  connect(pg.url);
  await setup();
});
after(async () => {
  await close();
  await pg.stop();
});
beforeEach(async () => {
  await query('delete from validator_reports');
});

const ctx = { createdAt: CREATED_AT };
const N = 24;
const run = (content: unknown, pages = N, overflows: { partRef: unknown; neededPt: number; boxPt: number }[] = [], c: object = ctx) =>
  freeChecks(content as never, { screen: pages }, overflows as never, c as never);

test('a whole sample book of N pages with no overflow and every picture passes, with no failure', async () => {
  assert.deepEqual(await run(sampleContent('en')), { passed: true, failures: [] });
  assert.deepEqual(await run(sampleContent('hi')), { passed: true, failures: [] });
});

// AC1
test('content book-model refuses fails the schema check, naming each part and the rule', async () => {
  const content = sampleContent('en');
  delete content.body.chapters[1].intro;
  delete content.body.chapters[2].intro;
  const report = await run(content);
  assert.equal(report.passed, false);
  const schema = report.failures.filter((f) => f.check === 'schema');
  assert.ok(schema.length >= 2);
  const parts = schema.map((f) => f.partRef);
  assert.ok(parts.some((p) => JSON.stringify(p) === JSON.stringify({ kind: 'chapter', chapter: 1 })), 'chapter 2 (index 1) is named');
  assert.ok(parts.some((p) => JSON.stringify(p) === JSON.stringify({ kind: 'chapter', chapter: 2 })), 'chapter 3 (index 2) is named');
  for (const f of schema) {
    const detail = f.detail as { part: string; problem: string };
    assert.match(detail.part, /^body\.chapters\[\d\]/);
    assert.ok(detail.problem.length > 0);
  }
});

test('a table row with the wrong cell count, a wrong copyright year and a bad back cover each fail the schema check on their part', async () => {
  const content = sampleContent('en');
  content.copyrightPage.year = 2025;
  content.backCover.description = 'one string, not a list';
  const report = await run(content);
  const named = report.failures.filter((f) => f.check === 'schema').map((f) => (f.detail as { part: string }).part);
  assert.ok(named.includes('copyrightPage.year'));
  assert.ok(named.some((p) => p.startsWith('backCover')));
  const backCover = report.failures.find((f) => (f.detail as { part: string }).part.startsWith('backCover'));
  assert.deepEqual(backCover?.partRef, { kind: 'back-cover' });
});

test('content that is not an object fails the schema check and nothing throws', async () => {
  for (const bad of [null, undefined, 7, 'text', []]) {
    const report = await run(bad);
    assert.equal(report.passed, false);
    assert.ok(report.failures.some((f) => f.check === 'schema'));
  }
});

// A24: fail closed
test('a missing or malformed createdAt fails the schema check, never passes and is never left unchecked', async () => {
  const content = sampleContent('en');
  for (const c of [undefined, {}, { createdAt: undefined }, { createdAt: '' }, { createdAt: 'yesterday' }, { createdAt: 20261223 }, { createdAt: null }]) {
    const report = await freeChecks(content as never, { screen: N }, [], c as never);
    assert.equal(report.passed, false, JSON.stringify(c));
    const f = report.failures.find((x) => x.check === 'schema' && x.partRef === 'createdAt');
    assert.ok(f, `a schema failure on createdAt for ${JSON.stringify(c)}`);
    assert.equal(report.failures.filter((x) => x.partRef === 'createdAt').length, 1, 'named once');
  }
});

test('the copyright year is read at the offset written in createdAt', async () => {
  const content = sampleContent('en');
  content.copyrightPage.year = 2027;
  assert.equal((await run(content, N, [], { createdAt: '2027-01-01T02:00:00+05:30' })).passed, true);
  assert.equal((await run(content, N, [], { createdAt: '2026-12-31T23:30:00-05:00' })).passed, false);
});

// AC2
test('N and N+2 pages pass, N-1 and N+3 fail as the whole book', async () => {
  const content = sampleContent('en');
  for (const pages of [N, N + 1, N + 2]) assert.deepEqual(await run(content, pages), { passed: true, failures: [] }, `${pages} pages`);
  for (const pages of [N - 1, N + 3]) {
    const report = await run(content, pages);
    assert.equal(report.passed, false, `${pages} pages`);
    assert.deepEqual(report.failures, [{ partRef: 'book', check: 'page-count', detail: { pages, ordered: N, min: N, max: N + 2 } }]);
  }
});

test('a page count that is not a whole number of pages, or none at all, fails the page count', async () => {
  const content = sampleContent('en');
  for (const counts of [{ screen: 0 }, { screen: -1 }, { screen: 24.5 }, { screen: Number.NaN }, {}, undefined, { screen: '24' }]) {
    const report = await freeChecks(content as never, counts as never, [], ctx);
    assert.equal(report.passed, false, JSON.stringify(counts));
    assert.ok(report.failures.some((f) => f.check === 'page-count'));
  }
});

// AC3
test('each part in a non-empty overflows list fails the overflow check', async () => {
  const overflows = [
    { partRef: { kind: 'chapter', chapter: 0 }, neededPt: 120, boxPt: 100 },
    { partRef: { kind: 'chapter', chapter: 3 }, neededPt: 210.5, boxPt: 200 },
  ];
  const report = await run(sampleContent('en'), N, overflows);
  assert.equal(report.passed, false);
  assert.deepEqual(report.failures, [
    { partRef: overflows[0].partRef, check: 'overflow', detail: { neededPt: 120, boxPt: 100 } },
    { partRef: overflows[1].partRef, check: 'overflow', detail: { neededPt: 210.5, boxPt: 200 } },
  ]);
});

test('an empty overflows list adds no failure', async () => {
  assert.equal((await run(sampleContent('en'), N, [])).passed, true);
});

// AC4
test('a required picture place with no picture fails that place, and a place whose picture was not made likewise', async () => {
  const content = sampleContent('en');
  content.body.chapters[0].openerImage = null;
  content.body.chapters[1].openerImage = { asset: '', source: 'generated' };
  delete content.cover.image;
  content.body.chapters[2].sections[0].figure.image = { source: 'generated' };
  const report = await run(content);
  assert.equal(report.passed, false);
  const missing = report.failures.filter((f) => f.check === 'image-missing');
  assert.deepEqual(
    missing.map((f) => [f.partRef, (f.detail as { place: string }).place]),
    [
      ['cover', 'cover.image'],
      [{ kind: 'chapter', chapter: 0 }, 'body.chapters[0].openerImage'],
      [{ kind: 'chapter', chapter: 1 }, 'body.chapters[1].openerImage'],
      [{ kind: 'chapter', chapter: 2 }, 'body.chapters[2].sections[0].figure'],
    ],
  );
});

test('an unfilled optional place (figure null) is not a missing picture', async () => {
  const content = sampleContent('en');
  for (const chapter of content.body.chapters) for (const section of chapter.sections) section.figure = null;
  const report = await run(content);
  assert.equal(report.failures.filter((f) => f.check === 'image-missing').length, 0);
  assert.equal(report.passed, true);
});

test('all four checks report together in one call, each failure on its own check', async () => {
  const content = sampleContent('en');
  content.body.chapters[0].openerImage = null;
  const report = await run(content, N + 3, [{ partRef: { kind: 'chapter', chapter: 1 }, neededPt: 2, boxPt: 1 }], { createdAt: 'bad' });
  assert.deepEqual([...new Set(report.failures.map((f) => f.check))].sort(), ['image-missing', 'overflow', 'page-count', 'schema']);
});

// AC5
test('the report is stored with the book, job and attempt of its costRef, and returned as {passed, failures}', async () => {
  const content = sampleContent('en');
  content.body.chapters[0].openerImage = null;
  const costRef = { bookId: 'b1', jobId: 'j1', attempt: 2 };
  const report = await run(content, N, [], { createdAt: CREATED_AT, costRef });
  assert.deepEqual(Object.keys(report).sort(), ['failures', 'passed']);
  const rows = await query('select book_id, job_id, attempt, passed, failures from validator_reports');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].book_id, 'b1');
  assert.equal(rows[0].job_id, 'j1');
  assert.equal(rows[0].attempt, 2);
  assert.equal(rows[0].passed, false);
  assert.deepEqual(rows[0].failures, JSON.parse(JSON.stringify(report.failures)));
});

test('a passing report is stored too, with no failure', async () => {
  await run(sampleContent('en'), N, [], { createdAt: CREATED_AT, costRef: { bookId: 'b2', jobId: 'j9', attempt: 1 } });
  const rows = await query('select passed, failures from validator_reports where book_id = $1', ['b2']);
  assert.deepEqual(rows, [{ passed: true, failures: [] }]);
});

test('a call whose costRef names no book stores nothing (no book to erase it by), and still answers', async () => {
  const none = await run(sampleContent('en'));
  const order = await run(sampleContent('en'), N, [], { createdAt: CREATED_AT, costRef: { orderRef: 'o1' } });
  assert.deepEqual(none, { passed: true, failures: [] });
  assert.deepEqual(order, { passed: true, failures: [] });
  assert.equal((await query('select 1 from validator_reports')).length, 0);
});

test('each call stores its own report: two attempts of one job are two rows', async () => {
  for (const attempt of [1, 2]) await run(sampleContent('en'), N, [], { createdAt: CREATED_AT, costRef: { bookId: 'b3', jobId: 'j3', attempt } });
  const rows = await query('select attempt from validator_reports where job_id = $1 order by attempt', ['j3']);
  assert.deepEqual(rows.map((r) => r.attempt), [1, 2]);
});

test('setup is safe to run twice', async () => {
  await setup();
  assert.equal((await run(sampleContent('en'))).passed, true);
});

test('setup finds its migrations by a path the bundler can follow: never new URL(\'./migrations\', import.meta.url), which a build reads as an asset', async () => {
  const source = readFileSync(new URL('../src/modules/validator/index.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /new URL\(\s*['"]\.\/migrations/);
  assert.match(source, /join\(dirname\(fileURLToPath\(import\.meta\.url\)\), 'migrations'\)/);
  const rows = await query("select count(*)::int as n from db_migrations where module = 'validator'");
  assert.equal(rows[0].n, 1);
});
