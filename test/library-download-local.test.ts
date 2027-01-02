// p6-f08-12 AC1-AC5, written first, re-pointed by p6-f08-04.m1 (the coordinator's exception to p6-f08-06 AC1, owner-delegated
// 2027-01-02): milestone A's direct route `GET /library/versions/<versionId>/screen.pdf` and `library.screenPdf` are retired; in local
// mode the owner downloads a version's screen PDF by the 15-minute link (`POST /api/library/download`, `GET /d/<token>`, the local
// signed address), refused alike for another's or no version, asked to sign in without a session. Versions are made by
// `library.addVersion` directly, so no generation runs. The app's own route handlers are called in this process.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { close, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import { t } from '../src/modules/languages/index.ts';
import { libraryStore } from '../src/app/composition.ts';
import { POST as askForLink } from '../src/app/api/library/download/route.ts';
import { GET as openLink } from '../src/app/d/[token]/route.ts';
import { GET as serveAddress } from '../src/app/blob/[...path]/route.ts';
import { LinkRefusedScreen } from '../src/app/link-refused/link-refused-screen.tsx';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

const OWNER = 'local-test-user';
const SRC = join(import.meta.dirname, '..', 'src');
const WORKER = join(SRC, 'worker', 'index.ts');
const COMPOSITION = join(SRC, 'app', 'composition.ts');
const OLD_ROUTE = join(SRC, 'app', 'library', 'versions');
const kept = ['APP_MODE', 'DATABASE_URL', 'LOCAL_BLOB_DIR'].map((name) => [name, process.env[name]] as const);

let testPg: TestPg;
let dir: string;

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
});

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

/** `POST /api/library/download` for the screen PDF of `versionId`, as the local user, or a visitor with `local_visitor=1`. */
const ask = (versionId: string, headers: Record<string, string> = {}) =>
  askForLink(
    new Request('http://localhost/api/library/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ versionId, format: 'screen' }),
    }),
  );

/**
 * The owner's download: the 15-minute link asked for, opened (`GET /d/<token>`), and the storage address it leads to read (`GET
 * /blob/...`). Answers the first answer that is not a step on: a refused ask, a link that does not lead to storage, or the file's.
 */
const download = async (versionId: string, headers: Record<string, string> = {}): Promise<Response> => {
  const asked = await ask(versionId, headers);
  if (asked.status !== 200) return asked;
  const { link } = (await asked.json()) as { link: string };
  assert.match(link, /^\/d\/[A-Za-z0-9_-]{43}$/, link);
  const opened = await openLink(new Request(`http://localhost${link}`), { params: Promise.resolve({ token: link.slice(3) }) });
  assert.equal(opened.status, 302);
  const address = new URL(opened.headers.get('location') ?? '', 'http://localhost');
  if (!address.pathname.startsWith('/blob/')) return opened;
  const path = address.pathname.slice('/blob/'.length).split('/').map(decodeURIComponent);
  return serveAddress(new Request(address), { params: Promise.resolve({ path }) });
};

const links = async () => (await query('select * from library_links')).length;

const filesUnder = (folder: string) => {
  try {
    return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  } catch {
    return 0;
  }
};

/** Every source file under `src`, with its text. */
const sources = () =>
  readdirSync(SRC, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|tsx)$/.test(e.name))
    .map((e) => ({ file: join(e.parentPath, e.name), text: readFileSync(join(e.parentPath, e.name), 'utf8') }));

test('p6-f08-04.m1 AC1: no code links to or serves /library/versions/<id>/screen.pdf; the route and library.screenPdf are gone', () => {
  assert.equal(existsSync(OLD_ROUTE), false, 'the milestone-A route folder src/app/library/versions is still there');
  assert.equal((library as Record<string, unknown>).screenPdf, undefined, "library's index still exports screenPdf");
  for (const { file, text } of sources()) {
    assert.doesNotMatch(text, /\/library\/versions\//, `${file} names the retired route`);
    assert.doesNotMatch(text, /screen\.pdf[`'"]/, `${file} names a screen.pdf address`);
    assert.doesNotMatch(text, /\bscreenPdf\(/, `${file} calls screenPdf`);
  }
});

test('AC1: the owner gets the stored file byte for byte, as application/pdf, by a 15-minute link with its library_links row', async () => {
  const pdf = '%PDF-1.7\nthe screen file\n%%EOF';
  const versionId = await saveVersion(OWNER, 'Cafe Bees', pdf);
  assert.equal(filesUnder(join(dir, 'library')), 1, 'the file is kept in LOCAL_BLOB_DIR, the folder the worker writes to');
  const res = await download(versionId);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; /);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), new TextEncoder().encode(pdf));
  assert.equal(await links(), 1, 'the download went through one link, one row');
});

test('AC2: another user\'s version, an unknown id and a string that is not an id answer 404 with one and the same body, and give no link', async () => {
  const others = await saveVersion('someone-else', 'Not Yours', '%PDF other');
  const answers = [];
  for (const id of [others, '00000000-0000-4000-8000-000000000000', 'not-an-id', '../..']) {
    const res = await download(id);
    answers.push({ status: res.status, type: res.headers.get('content-type'), body: await res.text() });
  }
  for (const a of answers) assert.deepEqual(a, answers[0]);
  assert.equal(answers[0].status, 404);
  assert.deepEqual(JSON.parse(answers[0].body), { error: 'not-found' });
  assert.doesNotMatch(answers[0].body, /PDF other/);
  assert.equal(await links(), 0, 'a link was given for a refused request');
});

test('AC2: without a session the answer is 401 and no link is given', async () => {
  const versionId = await saveVersion(OWNER, 'Mine', '%PDF mine');
  const res = await download(versionId, { cookie: 'local_visitor=1' });
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: 'sign-in' });
  assert.equal(await links(), 0);
});

test('AC4: the owner\'s version whose file is missing serves no file by its link, and nothing is made again', async () => {
  const versionId = await saveVersion(OWNER, 'Gone', '%PDF gone');
  rmSync(join(dir, 'library'), { recursive: true, force: true });
  const res = await download(versionId);
  assert.equal(res.status, 404);
  assert.doesNotMatch(await res.text(), /PDF gone/);
  assert.equal(filesUnder(dir), 0, 'no file was made again');
  assert.equal((await query('select * from library_files')).length, 1);
});

test('m1 AC3: the download is never cached: private, no-store', async () => {
  const res = await download(await saveVersion(OWNER, 'Mine', '%PDF mine'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
});

// p6-f08-04.m1 AC3 (owner-delegated 2027-01-02, option (a)): the file a link serves is named after the book's title in ASCII, by the
// retired route's rule (accents dropped, other runs one hyphen, cut at 80, else book.pdf): `library.downloadName(key)`, which the blob
// route asks for the `library` prefix only, after the signature check. The retired route's name tests, re-pointed at the link.
const SAFE_DISPOSITION = /^attachment; filename="[A-Za-z0-9-]+\.pdf"$/;

test('p6-f08-04.m1 AC3: the link\'s file is named from the title in ASCII', async () => {
  const res = await download(await saveVersion(OWNER, 'Café Bees & Hives: Year 1', '%PDF cafe'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="Cafe-Bees-Hives-Year-1.pdf"');
  const inWord = await download(await saveVersion(OWNER, 'Résumé', '%PDF resume'));
  assert.equal(inWord.headers.get('content-disposition'), 'attachment; filename="Resume.pdf"', 'an accent inside a word is dropped, not made a hyphen');
});

test('p6-f08-04.m1 AC3: a Hindi title, with no ASCII letter or digit, is named book.pdf', async () => {
  const res = await download(await saveVersion(OWNER, 'मधुमक्खी पालन', '%PDF hindi'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="book.pdf"');
});

test('p6-f08-04.m1 AC3: no title makes a file name outside [A-Za-z0-9-] before ".pdf", so none injects a header or a parameter', async () => {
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
    assert.match(res.headers.get('content-disposition') ?? '', SAFE_DISPOSITION, JSON.stringify(title));
    assert.equal([...res.headers.keys()].filter((name) => name === 'set-cookie').length, 0, JSON.stringify(title));
  }
  const quotes = await download(await saveVersion(OWNER, '"\r\n"', '%PDF quotes'));
  assert.equal(quotes.headers.get('content-disposition'), 'attachment; filename="book.pdf"');
});

test('p6-f08-04.m1 AC3: the file name is cut at 80 characters, and a hyphen the cut leaves at the end is dropped', async () => {
  const long = await download(await saveVersion(OWNER, 'a'.repeat(200), '%PDF long'));
  assert.equal(long.headers.get('content-disposition'), `attachment; filename="${'a'.repeat(80)}.pdf"`);
  const hyphen = await download(await saveVersion(OWNER, `${'a'.repeat(79)} bee`, '%PDF cut'));
  assert.equal(hyphen.headers.get('content-disposition'), `attachment; filename="${'a'.repeat(79)}.pdf"`);
});

test('p6-f08-04.m1 round 1 L1: a title that starts with punctuation or an emoji gives a name with no leading hyphen', async () => {
  for (const [title, name] of [['\u201CBees\u201D', 'Bees.pdf'], ['\u{1F41D} bees', 'bees.pdf']]) {
    const res = await download(await saveVersion(OWNER, title, '%PDF lead'));
    assert.equal(res.headers.get('content-disposition'), `attachment; filename="${name}"`, JSON.stringify(title));
  }
});

/** Serves a signed address of `prefix`/`key` through the blob route, as the browser would after `/d`. */
const serve = (address: string) => {
  const url = new URL(address, 'http://localhost');
  const path = url.pathname.slice('/blob/'.length).split('/').map(decodeURIComponent);
  return serveAddress(new Request(url), { params: Promise.resolve({ path }) });
};

test('p6-f08-04.m1 AC3: a file of another prefix keeps its key\'s name; library.downloadName answers null for a key it does not hold', async () => {
  const versionId = await saveVersion(OWNER, 'Cafe Bees', '%PDF cafe');
  // The same key as the book's file, under another prefix: named by its key, not by the book's title.
  const key = String((await query('select blob_key from library_files where version_id = $1', [versionId]))[0].blob_key);
  await blobs.put('images', key, new TextEncoder().encode('%PDF other prefix'));
  const res = await serve(await blobs.signedUrl('images', key, 60));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="${key.split('/').pop()}"`);
  assert.equal(await library.downloadName('x/picture.pdf'), null);
});

test('p6-f08-04.m1 AC3: an address with a bad signature is refused before library is read', async () => {
  const versionId = await saveVersion(OWNER, 'Cafe Bees', '%PDF cafe');
  const [row] = await query('select blob_key from library_files where version_id = $1', [versionId]);
  const good = new URL(await blobs.signedUrl('library', String(row.blob_key), 60), 'http://localhost');
  const sig = good.searchParams.get('sig') ?? '';
  good.searchParams.set('sig', sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0'));
  // A query of library's tables would now fail and answer 500: a 403 shows none was made.
  await query('alter table library_files rename to library_files_hidden');
  const res = await serve(good.pathname + good.search);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('content-disposition'), null);
});

// p6-f08-04.m1 AC4 (round 1 Low 7 of p6-f08-04): A13's #s-fatal is shown for a token never given and for a link whose book, version or
// file was removed; its words fit both, and no longer say the link was not ours or blame the copying alone.
const FATAL = ['library.link.invalid.notice', 'library.link.invalid.body'] as const;
const WORDS_FOR = {
  en: { notOurs: /not a download link we gave/i, incomplete: /\b(in full|complete|all of it)\b/i, removed: /\bremoved\b/i },
  hi: { notOurs: /हमारा दिया हुआ डाउनलोड लिंक नहीं/, incomplete: /अधूरा|पूरा/, removed: /हटा/ },
};
for (const lang of ['en', 'hi'] as const) {
  test(`p6-f08-04.m1 AC4 (${lang}): #s-fatal reads right for a link never given and for one whose book, version or file was removed`, () => {
    const words = FATAL.map((key) => t(key, lang)).join(' ');
    assert.doesNotMatch(words, WORDS_FOR[lang].notOurs, `the page still says the link is not ours: ${words}`);
    assert.match(words, WORDS_FOR[lang].incomplete, `no word for a link not copied whole: ${words}`);
    assert.match(words, WORDS_FOR[lang].removed, `no word for a book, version or file removed: ${words}`);
    const html = renderToStaticMarkup(createElement(LinkRefusedScreen, { reason: 'invalid', lang }))
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&');
    for (const key of FATAL) assert.ok(html.includes(t(key, lang)), `${key} is not on the #s-fatal page`);
  });
}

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
