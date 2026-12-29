// p6-f08-12 AC1-AC5, written first: in local mode the owner downloads a version's screen PDF from the file the library stored,
// by `GET /library/versions/<versionId>/screen.pdf`; refused alike for another's or no version, asked to sign in without a session,
// and absent outside local mode. Versions are made by `library.addVersion` directly, so no generation runs.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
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
