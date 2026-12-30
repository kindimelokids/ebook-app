// p6-f08-12 AC1-AC5, written first: in local mode the owner downloads a version's screen PDF from the file the library stored,
// by `GET /library/versions/<versionId>/screen.pdf`; refused alike for another's or no version, asked to sign in without a session,
// and absent outside local mode. Versions are made by `library.addVersion` directly, so no generation runs.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { close, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import { libraryStore } from '../src/app/composition.ts';
import { GET } from '../src/app/library/versions/[versionId]/screen.pdf/route.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

const OWNER = 'local-test-user';
const WORKER = join(import.meta.dirname, '..', 'src', 'worker', 'index.ts');
const COMPOSITION = join(import.meta.dirname, '..', 'src', 'app', 'composition.ts');
const ROUTE = join(import.meta.dirname, '..', 'src', 'app', 'library', 'versions', '[versionId]', 'screen.pdf', 'route.ts');
const kept = ['APP_MODE', 'DATABASE_URL', 'LOCAL_BLOB_DIR'].map((name) => [name, process.env[name]] as const);

let testPg: TestPg;
let dir: string;
let gets: number;

before(async () => {
  testPg = await startTestPg();
  dir = mkdtempSync(join(tmpdir(), 'ebook-download-blobs-'));
  process.env.APP_MODE = 'local';
  process.env.DATABASE_URL = testPg.url;
  process.env.LOCAL_BLOB_DIR = dir;
  await libraryStore();
});
after(async () => {
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of kept) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});
beforeEach(async () => {
  process.env.APP_MODE = 'local';
  await query('drop schema public cascade');
  await query('create schema public');
  await library.setup();
  rmSync(join(dir, 'library'), { recursive: true, force: true });
  gets = 0;
});

/** The store the route was wired to, still at `LOCAL_BLOB_DIR`, now counting its reads. */
const countReads = () => {
  blobs.close();
  const inner = blobs.localFolder(dir);
  blobs.connect({
    ...inner,
    async get(prefix, key, options) {
      gets++;
      return inner.get(prefix, key, options);
    },
  });
};

const saveVersion = async (userId: string, title: string, pdf: string) => {
  const bookId = await tx(() => library.createBook(userId, profileOf('en') as never));
  const content = sampleContent('en');
  content.cover.title = title;
  const answer = await library.addVersion(bookId, content as never, { screenPdf: new TextEncoder().encode(pdf) }, 'order', null, 0, {
    originRef: { jobId: `job-${title}`, attempt: 1 },
    createdAt: CREATED_AT,
    checkRecord: { passed: true },
  });
  assert.ok('versionId' in answer, JSON.stringify(answer));
  return answer.versionId;
};

const download = (versionId: string, headers: Record<string, string> = {}) =>
  GET(new Request(`http://localhost/library/versions/${encodeURIComponent(versionId)}/screen.pdf`, { headers }), { params: Promise.resolve({ versionId }) });

const filesUnder = (folder: string) => {
  try {
    return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  } catch {
    return 0;
  }
};

test('AC1: the owner gets the stored file byte for byte, as application/pdf, named from the title in ASCII', async () => {
  const pdf = '%PDF-1.7\nthe screen file\n%%EOF';
  const versionId = await saveVersion(OWNER, 'Café Bees & Hives: Year 1', pdf);
  assert.equal(filesUnder(join(dir, 'library')), 1, 'the file is kept in LOCAL_BLOB_DIR, the folder the worker writes to');
  const res = await download(versionId);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="Cafe-Bees-Hives-Year-1.pdf"');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new TextEncoder().encode(pdf));
});

test('AC1: a title with no ASCII letter or digit is named book.pdf', async () => {
  const versionId = await saveVersion(OWNER, 'मधुमक्खी पालन', '%PDF hindi');
  const res = await download(versionId);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="book.pdf"');
});

test('AC1: the route reads the file through library\'s index only, never blob-store or library\'s tables (map rule 2)', () => {
  const body = readFileSync(ROUTE, 'utf8');
  const imports = [...body.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.ok(imports.some((i) => /modules\/library\/index\.ts$/.test(i)), `imports: ${imports}`);
  for (const i of imports) assert.doesNotMatch(i, /blob-store|modules\/db|modules\/library\/(?!index\.ts$)/, `the route imports ${i}`);
  assert.doesNotMatch(body, /library_(books|versions|files)/);
});

test('AC2: another user\'s version, an unknown id and a string that is not an id answer 404 with one and the same body', async () => {
  const others = await saveVersion('someone-else', 'Not Yours', '%PDF other');
  countReads();
  const answers = [];
  for (const id of [others, '00000000-0000-4000-8000-000000000000', 'not-an-id', '..%2F..']) {
    const res = await download(id);
    answers.push({ status: res.status, type: res.headers.get('content-type'), body: await res.text() });
  }
  for (const a of answers) assert.deepEqual(a, answers[0]);
  assert.equal(answers[0].status, 404);
  assert.doesNotMatch(answers[0].body, /PDF other/);
  assert.equal(gets, 0, 'no file was read for a refused request');
});

test('AC2: without a session the answer is 401 and no file is read', async () => {
  const versionId = await saveVersion(OWNER, 'Mine', '%PDF mine');
  countReads();
  const res = await download(versionId, { cookie: 'local_visitor=1' });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'sign-in' });
  assert.equal(gets, 0);
});

for (const mode of ['production', undefined]) {
  test(`AC3: with APP_MODE ${mode ?? 'unset'} the route answers 404 and reads nothing`, async () => {
    const versionId = await saveVersion(OWNER, 'Mine', '%PDF mine');
    const notFound = await (await download('00000000-0000-4000-8000-000000000000')).text();
    countReads();
    // A query of library's tables would now fail and answer 500: a 404 shows none was made.
    await query('alter table library_versions rename to library_versions_hidden');
    if (mode === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = mode;
    for (const headers of [{}, { cookie: 'local_visitor=1' }] as Record<string, string>[]) {
      const res = await download(versionId, headers);
      assert.equal(res.status, 404);
      assert.equal(await res.text(), notFound, 'the same answer as a version that does not exist');
    }
    assert.equal(gets, 0, 'no file was read');
  });
}

test('AC4: the owner\'s version whose file is missing answers 404 naming the file as missing, and nothing is made again', async () => {
  const versionId = await saveVersion(OWNER, 'Gone', '%PDF gone');
  const notFound = await (await download('00000000-0000-4000-8000-000000000000')).text();
  rmSync(join(dir, 'library'), { recursive: true, force: true });
  const res = await download(versionId);
  assert.equal(res.status, 404);
  const body = await res.text();
  assert.notEqual(body, notFound, 'a missing file is told apart from a version that is not there');
  assert.deepEqual(JSON.parse(body), { error: 'file-missing', file: 'screen.pdf' });
  assert.equal(filesUnder(dir), 0, 'no file was made again');
  assert.equal((await query('select * from library_files')).length, 1);
});

// p6-f08-12.m1-gathered AC1-AC3, written first: they pin what round 1 found no test for (findings 1, 2 and 4).

const SAFE_DISPOSITION = /^attachment; filename="[A-Za-z0-9-]+\.pdf"$/;

test('m1 AC1: no title makes a file name outside [A-Za-z0-9-] before ".pdf", so none injects a header or a parameter', async () => {
  const titles = [
    'a"b',
    'x\r\nSet-Cookie: y=1',
    "a;filename*=UTF-8''evil.exe",
    'a\nb',
    '\u{FB01}ne',
    '\uFF26\uFF55\uFF4C\uFF4C',
    'Stra\u00DFe',
    '\u0130stanbul',
    '\u{1F41D} bees',
    '-',
    'x'.repeat(200),
  ];
  for (const title of titles) {
    const res = await download(await saveVersion(OWNER, title, '%PDF safe'));
    assert.equal(res.status, 200, JSON.stringify(title));
    const disposition = res.headers.get('content-disposition') ?? '';
    assert.match(disposition, SAFE_DISPOSITION, JSON.stringify(title));
    assert.equal([...res.headers.keys()].filter((name) => name === 'set-cookie').length, 0, JSON.stringify(title));
  }
});

test('m1 AC1: a title that is all quotes and line breaks is named book.pdf', async () => {
  const res = await download(await saveVersion(OWNER, '"\r\n"', '%PDF quotes'));
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="book.pdf"');
});

test('m1 AC3: the file name is cut at 80 characters, and a hyphen the cut leaves at the end is dropped', async () => {
  const long = await download(await saveVersion(OWNER, 'a'.repeat(200), '%PDF long'));
  assert.equal(long.headers.get('content-disposition'), `attachment; filename="${'a'.repeat(80)}.pdf"`);
  const hyphen = await download(await saveVersion(OWNER, `${'a'.repeat(79)} bee`, '%PDF cut'));
  assert.equal(hyphen.headers.get('content-disposition'), `attachment; filename="${'a'.repeat(79)}.pdf"`);
});

test('m1 AC3: the download is never cached: private, no-store', async () => {
  const res = await download(await saveVersion(OWNER, 'Mine', '%PDF mine'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
});

test('m1 AC3: libraryStore itself refuses outside local mode, whatever calls it', async () => {
  for (const mode of ['production', undefined]) {
    if (mode === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = mode;
    await assert.rejects(libraryStore(), /local mode only/, `APP_MODE ${mode ?? 'unset'}`);
  }
});

test('m1 AC2: the web and the worker name one default blob folder, and the web keeps its files there when LOCAL_BLOB_DIR is unset', async () => {
  const literal = (file: string) => /const DEFAULT_BLOB_DIR = '([^']+)';/.exec(readFileSync(file, 'utf8'))?.[1];
  const workerDefault = literal(WORKER);
  assert.ok(workerDefault, 'the worker entry holds a DEFAULT_BLOB_DIR');
  assert.equal(literal(COMPOSITION), workerDefault, 'the web and the worker name the same default');

  const cwd = process.cwd();
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'ebook-download-cwd-')));
  try {
    process.chdir(work);
    delete process.env.LOCAL_BLOB_DIR;
    blobs.close();
    // A second copy of the web's wiring, so its once-per-process connection to the files is made again, now with no setting.
    const fresh = (await import(`../src/app/composition.ts?default-folder=${Date.now()}`)) as { libraryStore: () => Promise<void> };
    await fresh.libraryStore();
    mkdirSync(join(work, workerDefault), { recursive: true });
    await saveVersion(OWNER, 'Default folder', '%PDF default');
    assert.equal(filesUnder(join(work, workerDefault, 'library')), 1, `the file is kept in ${workerDefault}, under the working folder`);
    assert.equal(filesUnder(join(dir, 'library')), 0);
  } finally {
    process.chdir(cwd);
    process.env.LOCAL_BLOB_DIR = dir;
    blobs.close();
    blobs.connect(blobs.localFolder(dir));
    rmSync(work, { recursive: true, force: true });
  }
});
