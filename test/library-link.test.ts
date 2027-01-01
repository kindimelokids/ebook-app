// p6-f08-04, written first: what tests/f08-download (p6-f08-01) does not pin. The local signed address and its key setting (AC5), the
// link's refusals and its access rules beyond the suite's (AC2-AC4), A13's words and its phone view (AC3, AC5), and the whole path in the
// app as `npm run dev` runs it (AC2, AC5).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import pg from 'pg';
import { close, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import { t, type Key, type Lang } from '../src/modules/languages/index.ts';
import { libraryStore } from '../src/app/composition.ts';
import { POST as askRoute } from '../src/app/api/library/download/route.ts';
import { GET as linkRoute } from '../src/app/d/[token]/route.ts';
import { GET as blobRoute } from '../src/app/blob/[...path]/route.ts';
import { LinkRefusedScreen } from '../src/app/link-refused/link-refused-screen.tsx';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

const SIGNING_KEY = 'a-test-signing-key-p6-f08-04';
const OWNER = 'local-test-user';
const OTHER = 'user-b-f08-04';
const ADMIN = 'admin-f08-04';
const WINDOW_MS = 900_000;
const kept = ['APP_MODE', 'DATABASE_URL', 'LOCAL_BLOB_DIR', 'BLOB_LOCAL_SIGNING_KEY'].map((name) => [name, process.env[name]] as const);
const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest('hex');

let testPg: TestPg;
let dir: string;

before(async () => {
  testPg = await startTestPg();
  dir = mkdtempSync(join(tmpdir(), 'ebook-library-link-'));
  process.env.APP_MODE = 'local';
  process.env.DATABASE_URL = testPg.url;
  process.env.LOCAL_BLOB_DIR = dir;
  process.env.BLOB_LOCAL_SIGNING_KEY = SIGNING_KEY;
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

let n = 0;
/** A version of a new book of `userId`, kept as generation keeps one, with `pdf` as its screen file. */
async function keep(userId: string, pdf = `%PDF-1.7 f08-04 ${++n}`): Promise<{ versionId: string; bookId: string; pdf: string }> {
  const bookId = await tx(() => library.createBook(userId, profileOf('en') as never));
  const answer = await library.addVersion(bookId, sampleContent('en') as never, { screenPdf: new TextEncoder().encode(pdf) }, 'order', null, 0, {
    originRef: { jobId: `job-f08-04-${n}`, attempt: 1 },
    createdAt: CREATED_AT,
    checkRecord: { passed: true },
  });
  assert.ok('versionId' in answer, JSON.stringify(answer));
  return { versionId: answer.versionId, bookId, pdf };
}

const asked = (body: unknown, headers: Record<string, string> = {}) =>
  askRoute(
    new Request('http://localhost/api/library/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
const opened = (token: string) => linkRoute(new Request(`http://localhost/d/${encodeURIComponent(token)}`), { params: Promise.resolve({ token }) });
const fetched = (address: string) => {
  const url = new URL(address, 'http://localhost/');
  const path = url.pathname.slice('/blob/'.length).split('/').map(decodeURIComponent);
  return blobRoute(new Request(url.href), { params: Promise.resolve({ path }) });
};
const text = async (res: Response) => new TextDecoder().decode(await res.arrayBuffer());

// ---- blob-store: the local signed address (plan §Library interface row 5; AC5) ---------------------------------------------------

test('AC5: signedUrl signs "<prefix>/<key>:<exp>" with BLOB_LOCAL_SIGNING_KEY, as wired by the setting that picks the local adapter', async () => {
  const { versionId } = await keep(OWNER);
  const key = (await library.version(versionId))!.files[0].key;
  const before = Math.floor(Date.now() / 1000);
  const address = new URL(await blobs.signedUrl('library', key, 60, { fresh: true }), 'http://localhost/');
  assert.equal(address.pathname, `/blob/library/${key}`);
  const exp = address.searchParams.get('exp')!;
  assert.ok(Number(exp) >= before + 60 && Number(exp) <= before + 61, `exp ${exp} is 60 s from now (${before})`);
  assert.equal(address.searchParams.get('sig'), hmac(SIGNING_KEY, `library/${key}:${exp}`), 'sig is the HMAC of the setting\'s key');
});

test('AC5: signedUrl refuses a ttl that is not a whole number of seconds above 0, and a name that is not plain', async () => {
  for (const ttl of [0, -1, 1.5, Number.NaN]) await assert.rejects(blobs.signedUrl('library', 'a/b.pdf', ttl), RangeError, String(ttl));
  await assert.rejects(blobs.signedUrl('library', '../x.pdf', 60), RangeError);
  await assert.rejects(blobs.signedUrl('../library', 'x.pdf', 60), RangeError);
});

test('AC5: readSigned serves the bytes for the address signed; a changed sig, key, prefix or exp, a passed exp or a bad name is refused', async () => {
  const { versionId, pdf } = await keep(OWNER);
  const key = (await library.version(versionId))!.files[0].key;
  const address = new URL(await blobs.signedUrl('library', key, 60), 'http://localhost/');
  const exp = address.searchParams.get('exp')!;
  const sig = address.searchParams.get('sig')!;
  const good = await blobs.readSigned('library', key, { exp, sig });
  assert.ok('bytes' in good && new TextDecoder().decode(good.bytes) === pdf);
  const refused: [string, string, string, { exp: string | null; sig: string | null }][] = [
    ['sig of another key', 'library', key, { exp, sig: hmac('another-key', `library/${key}:${exp}`) }],
    ['sig upper-cased', 'library', key, { exp, sig: sig.toUpperCase() }],
    ['sig short', 'library', key, { exp, sig: sig.slice(2) }],
    ['no sig', 'library', key, { exp, sig: null }],
    ['no exp', 'library', key, { exp: null, sig }],
    ['exp with a sign', 'library', key, { exp: `+${exp}`, sig }],
    ['exp in ms', 'library', key, { exp: `${exp}000`, sig }],
    ['another prefix', 'images', key, { exp, sig }],
    ['a path out of the folder', 'library', `../${key}`, { exp, sig }],
    ['an empty key', 'library', '', { exp, sig }],
  ];
  for (const [what, prefix, k, proof] of refused) assert.deepEqual(await blobs.readSigned(prefix, k, proof), { refused: true }, what);
  const passed = String(Math.floor(Date.now() / 1000) - 1);
  assert.deepEqual(await blobs.readSigned('library', key, { exp: passed, sig: hmac(SIGNING_KEY, `library/${key}:${passed}`) }), { refused: true }, 'a passed exp, signed rightly');
  const at = 2_000_000_000;
  const edge = { exp: String(at), sig: hmac(SIGNING_KEY, `library/${key}:${at}`) };
  const clocked = (ms: number) => blobs.localFolder(dir, { signingKey: SIGNING_KEY, now: () => ms });
  assert.ok('bytes' in (await clocked(at * 1000 - 1).readSigned!('library', key, edge)), '1 ms before exp it serves');
  assert.deepEqual(await clocked(at * 1000).readSigned!('library', key, edge), { refused: true }, 'exp is the first instant it no longer serves');
  const gone = 'no-book/no-file.pdf';
  const far = String(Math.floor(Date.now() / 1000) + 60);
  assert.deepEqual(await blobs.readSigned('library', gone, { exp: far, sig: hmac(SIGNING_KEY, `library/${gone}:${far}`) }), { missing: true }, 'signed rightly, no file');
});

/** Signs one fixed address in a fresh Node process with no key setting; prints the sig. */
function signInAnotherProcess(): string {
  const script = `
    const { localFolder } = await import(${JSON.stringify(join(import.meta.dirname, '..', 'src', 'modules', 'blob-store', 'adapters', 'local-folder.ts'))});
    const a = localFolder('/nowhere', { now: () => 1_000_000 });
    process.stdout.write(new URL(a.signedUrl('library', 'a/b.pdf', 60), 'http://x/').searchParams.get('sig'));`;
  const env = { ...process.env };
  delete env.BLOB_LOCAL_SIGNING_KEY;
  return execFileSync(process.execPath, ['--import', './test/helpers/tsx-register.ts', '--input-type=module', '-e', script], { cwd: join(import.meta.dirname, '..'), env }).toString();
}

test('AC5 (plan Risk 4): with no key setting a random key is made once per process: two processes sign apart, and neither with an empty key', () => {
  const [one, two] = [signInAnotherProcess(), signInAnotherProcess()];
  assert.match(one, /^[0-9a-f]{64}$/);
  assert.notEqual(one, two, 'two processes made the same key: it is not random');
  assert.notEqual(one, hmac('', 'library/a/b.pdf:1060'), 'signed with an empty key');
});

test('AC5: with no key setting, every copy of the adapter in one process signs with the same key, so a route bundled apart accepts it', async () => {
  const copy = (await import(`../src/modules/blob-store/adapters/local-folder.ts?copy=${randomUUID()}`)) as typeof import('../src/modules/blob-store/adapters/local-folder.ts');
  const first = blobs.localFolder(dir, { now: () => 1_000_000 });
  const second = copy.localFolder(dir, { now: () => 1_000_000 });
  assert.notEqual(copy.localFolder, blobs.localFolder, 'the copy is a module of its own');
  assert.equal(first.signedUrl!('library', 'a/b.pdf', 60), second.signedUrl!('library', 'a/b.pdf', 60));
  const keyed = blobs.localFolder(dir, { now: () => 1_000_000, signingKey: SIGNING_KEY });
  assert.notEqual(keyed.signedUrl!('library', 'a/b.pdf', 60), first.signedUrl!('library', 'a/b.pdf', 60), 'the setting\'s key is used when set');
});

test('AC5: an adapter with no signed addresses answers signedUrl with an error naming it, not an address', async () => {
  blobs.close();
  try {
    const inner = blobs.localFolder(dir);
    blobs.connect({ put: inner.put, get: inner.get, remove: inner.remove });
    await assert.rejects(blobs.signedUrl('library', 'a/b.pdf', 60), /signed address/);
    assert.deepEqual(await blobs.readSigned('library', 'a/b.pdf', { exp: '1', sig: 'a'.repeat(64) }), { refused: true });
  } finally {
    blobs.close();
    blobs.connect(blobs.localFolder(dir, { signingKey: SIGNING_KEY }));
  }
});

// ---- library.download and library.open (plan §Library interface rows 1-3; AC2-AC4) ---------------------------------------------

test('AC2: open asks blob-store for a 60-second fresh address of the version\'s screen file under library/', async () => {
  const { versionId } = await keep(OWNER);
  const key = (await library.version(versionId))!.files[0].key;
  const answer = await library.download({ userId: OWNER }, versionId, 'screen');
  assert.ok('link' in answer);
  const calls: unknown[][] = [];
  blobs.close();
  try {
    const inner = blobs.localFolder(dir, { signingKey: SIGNING_KEY });
    blobs.connect({ ...inner, signedUrl: (...args: unknown[]) => (calls.push(args), '/blob/made-by-the-fake') });
    assert.deepEqual(await library.open(answer.link.slice('/d/'.length)), { url: '/blob/made-by-the-fake' });
  } finally {
    blobs.close();
    blobs.connect(blobs.localFolder(dir, { signingKey: SIGNING_KEY }));
  }
  assert.deepEqual(calls, [['library', key, 60, { fresh: true }]]);
});

test('AC2: a format other than screen is refused as {refused: format} and 400 {error: format}, writing nothing', async () => {
  const { versionId } = await keep(OWNER);
  for (const format of ['print', 'epub', 'SCREEN', '', undefined, 1]) {
    assert.deepEqual(await library.download({ userId: OWNER }, versionId, format as string), { refused: 'format' }, String(format));
    const res = await asked({ versionId, format });
    assert.equal(res.status, 400, String(format));
    assert.deepEqual(await res.json(), { error: 'format' });
  }
  const res = await asked('not json at all');
  assert.equal(res.status, 400, 'a body that is not JSON names no format');
  assert.equal((await query('select count(*)::int as n from library_links'))[0].n, 0);
});

test('AC4: the route asks as the session\'s user only: a body naming another user or an admin gets no link to A\'s version', async () => {
  const ofA = await keep(OTHER);
  for (const extra of [{ userId: OTHER }, { admin: ADMIN }, { requester: { admin: ADMIN } }, { requester_kind: 'admin', requester_id: ADMIN }]) {
    const res = await asked({ versionId: ofA.versionId, format: 'screen', ...extra });
    assert.equal(res.status, 404, JSON.stringify(extra));
    assert.deepEqual(await res.json(), { error: 'not-found' });
  }
  const mine = await keep(OWNER);
  const res = await asked({ versionId: mine.versionId, format: 'screen', admin: ADMIN });
  assert.equal(res.status, 200);
  const [row] = await query('select requester_kind, requester_id from library_links');
  assert.deepEqual({ ...row }, { requester_kind: 'user', requester_id: OWNER }, 'the link is the user\'s, whatever the body says');
});

test('AC4: library.download refuses a requester that is neither {userId} nor {admin}, and writes nothing', async () => {
  const { versionId } = await keep(OWNER);
  for (const requester of [null, {}, { userId: '' }, { admin: '' }, { userId: OWNER, admin: ADMIN }, { userId: 7 }, { user: OWNER }]) {
    await assert.rejects(library.download(requester as never, versionId, 'screen'), TypeError, JSON.stringify(requester));
  }
  assert.equal((await query('select count(*)::int as n from library_links'))[0].n, 0);
});

test('AC4: user B\'s own link to B\'s version never opens A\'s file; each link leads to its own version\'s file only', async () => {
  const ofA = await keep(OTHER, '%PDF-1.7 A only');
  const mine = await keep(OWNER, '%PDF-1.7 mine');
  const link = await library.download({ userId: OWNER }, mine.versionId, 'screen');
  assert.ok('link' in link);
  const res = await opened(link.link.slice(3));
  assert.equal(res.status, 302);
  const served = await text(await fetched(res.headers.get('location')!));
  assert.equal(served, '%PDF-1.7 mine');
  assert.notEqual(served, ofA.pdf);
});

test('AC3: a link whose version or file row is gone opens as refused (A13 #s-fatal), serving nothing', async () => {
  const { versionId } = await keep(OWNER);
  const a = await library.download({ userId: OWNER }, versionId, 'screen');
  const b = await library.download({ admin: ADMIN }, versionId, 'screen');
  assert.ok('link' in a && 'link' in b);
  await query('delete from library_files where version_id = $1', [versionId]);
  assert.deepEqual(await library.open(a.link.slice(3)), { refused: true }, 'no file row');
  await query('delete from library_versions where version_id = $1', [versionId]);
  assert.deepEqual(await library.open(b.link.slice(3)), { refused: true }, 'no version');
  assert.equal((await opened(b.link.slice(3))).headers.get('location'), '/link-refused?reason=invalid');
});

test('AC3: the link is expired from exactly 900 s after issue, by library\'s clock; a token that is not 43 base64url characters is refused', async (t) => {
  const { versionId } = await keep(OWNER);
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2027, 0, 2, 0, 0, 0, 500) });
  const issued = Date.now();
  const answer = await library.download({ userId: OWNER }, versionId, 'screen');
  assert.ok('link' in answer);
  assert.equal(answer.expiresAt, new Date(issued + WINDOW_MS).toISOString(), 'expiresAt is ISO 8601 UTC, issue + 900 s');
  const token = answer.link.slice(3);
  t.mock.timers.setTime(issued + WINDOW_MS - 1);
  assert.ok('url' in (await library.open(token)), '1 ms before the end it opens');
  t.mock.timers.setTime(issued + WINDOW_MS);
  assert.deepEqual(await library.open(token), { expired: true });
  for (const bad of ['', 'x', token.slice(1), `${token}=`, token.replace(/.$/, '.'), 'A'.repeat(43).replace(/^A/, '/')]) {
    assert.deepEqual(await library.open(bad), { refused: true }, JSON.stringify(bad));
  }
});

test('AC2 (round 1 M2): with no clock configured, library refuses to give or open a link, naming the missing clock, and writes nothing', async () => {
  // A copy of library's link code that the app's wiring never configured: the one in use was given its clock by libraryStore().
  const unconfigured = (await import(`../src/modules/library/links.ts?unconfigured=${randomUUID()}`)) as typeof import('../src/modules/library/links.ts');
  const { versionId } = await keep(OWNER);
  await assert.rejects(unconfigured.download({ userId: OWNER }, versionId, 'screen'), /library has no clock/);
  assert.equal((await query('select count(*)::int as n from library_links'))[0].n, 0, 'no link row without a clock');
  const given = await library.download({ userId: OWNER }, versionId, 'screen');
  assert.ok('link' in given);
  await assert.rejects(unconfigured.open(given.link.slice(3)), /library has no clock/);
});

test('AC2: the link and its redirect are not cached and send no referrer, so the token does not leave in a header', async () => {
  const { versionId } = await keep(OWNER);
  const res = await asked({ versionId, format: 'screen' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('cache-control') ?? '', /no-store/);
  const { link } = await res.json();
  const redirect = await opened(link.slice(3));
  assert.match(redirect.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(redirect.headers.get('referrer-policy'), 'no-referrer');
  const file = await fetched(redirect.headers.get('location')!);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.match(file.headers.get('cache-control') ?? '', /private/);
  assert.match(file.headers.get('cache-control') ?? '', /no-store/, 'the served file is not kept after its address ends (round 1 L5)');
  assert.match(file.headers.get('content-disposition') ?? '', /^attachment/);
});

test('AC5: the storage route is the local adapter\'s: in any other mode it answers 404 and serves nothing', async () => {
  const { versionId, pdf } = await keep(OWNER);
  const answer = await library.download({ userId: OWNER }, versionId, 'screen');
  assert.ok('link' in answer);
  const address = (await opened(answer.link.slice(3))).headers.get('location')!;
  process.env.APP_MODE = 'production';
  try {
    const res = await fetched(address);
    assert.equal(res.status, 404);
    assert.notEqual(await text(res), pdf);
  } finally {
    process.env.APP_MODE = 'local';
  }
  assert.equal(await text(await fetched(address)), pdf);
});

test('AC5: a signed address whose file is gone answers 404, not the file and not 403', async () => {
  const { versionId } = await keep(OWNER);
  const key = (await library.version(versionId))!.files[0].key;
  const address = await blobs.signedUrl('library', key, 60);
  await blobs.remove('library', key);
  assert.equal((await fetched(address)).status, 404);
});

// ---- A13: the page a refused link leads to (AC3, AC5) ---------------------------------------------------------------------------

const EXPIRED: Key[] = ['library.link.expired.title', 'library.link.expired.lead', 'library.link.expired.notice', 'library.link.expired.body', 'library.link.expired.action'];
const INVALID: Key[] = ['library.link.invalid.title', 'library.link.invalid.notice', 'library.link.invalid.body', 'library.link.invalid.action'];
const screen = (reason: string | undefined, lang: Lang) => renderToStaticMarkup(createElement(LinkRefusedScreen, { reason, lang }));
const unescape = (html: string) => html.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');

for (const lang of ['en', 'hi'] as const) {
  test(`AC3, AC5 (${lang}): reason=expired is A13 #s-recov, download again from My Library, in the catalogue's words`, () => {
    const html = unescape(screen('expired', lang));
    for (const key of EXPIRED) assert.ok(html.includes(t(key, lang)), `${key}: ${t(key, lang)}`);
    for (const key of INVALID) assert.ok(!html.includes(t(key, lang)), `the fatal page's ${key} shown on the expired one`);
    assert.match(html, /<a [^>]*href="\/library"/, 'a way to My Library');
    assert.match(html, /data-refused="expired"/);
    assert.match(html, /class="notice warn"/, 'a recoverable error: warn');
  });

  test(`AC3, AC5 (${lang}): reason=invalid, or any other or none, is A13 #s-fatal, in the catalogue's words`, () => {
    for (const reason of ['invalid', undefined, 'other', 'EXPIRED']) {
      const html = unescape(screen(reason, lang));
      for (const key of INVALID) assert.ok(html.includes(t(key, lang)), `${reason}: ${key}`);
      for (const key of EXPIRED) assert.ok(!html.includes(t(key, lang)), `${reason}: the expired page's ${key} shown`);
      assert.match(html, /data-refused="invalid"/);
      assert.match(html, /class="notice err"/, 'a final outcome: err');
      assert.match(html, /<a [^>]*href="\/library"/);
    }
  });
}

test('AC5: the Hindi words of A13 are all Devanagari and differ from the English', () => {
  for (const key of [...EXPIRED, ...INVALID, 'meta.linkRefused' as Key]) {
    assert.doesNotMatch(t(key, 'hi'), /[A-Za-z]/, key);
    assert.notEqual(t(key, 'hi'), t(key, 'en'), key);
  }
});

// ---- In the app as `npm run dev` runs it -------------------------------------------------------------------------------------------

let app: Server | null = null;
let chrome: Browser | null = null;
let appBlobs: string | null = null;
let seeded: { versionId: string; pdf: string } | null = null;

/** The app, on a folder of its own, with one version of the local user's kept as `library` keeps one; no key setting (AC5). */
async function theApp(): Promise<{ app: Server; seeded: { versionId: string; pdf: string } }> {
  if (!app) {
    appBlobs = mkdtempSync(join(tmpdir(), 'ebook-library-link-app-'));
    app = await startApp({ APP_MODE: 'local', LOCAL_BLOB_DIR: appBlobs, BLOB_LOCAL_SIGNING_KEY: '' });
    const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${app.pgPort}/ebook` });
    await c.connect();
    try {
      const bookId = randomUUID();
      const versionId = randomUUID();
      const key = `${bookId}/${randomUUID()}.pdf`;
      const pdf = `%PDF-1.7 app ${versionId}`;
      await c.query('insert into library_books (book_id, user_id, profile) values ($1, $2, $3::jsonb)', [bookId, OWNER, JSON.stringify(profileOf('en'))]);
      await c.query(
        `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at) values ($1, $2, 1, $3::jsonb, '{"passed": true}'::jsonb, 'order', null, $4)`,
        [versionId, bookId, JSON.stringify(sampleContent('en')), CREATED_AT],
      );
      mkdirSync(join(appBlobs, 'library', bookId), { recursive: true });
      writeFileSync(join(appBlobs, 'library', bookId, key.split('/')[1]), pdf);
      await c.query(`insert into library_files (file_id, version_id, format, blob_key) values ($1, $2, 'screen', $3)`, [randomUUID(), versionId, key]);
      seeded = { versionId, pdf };
    } finally {
      await c.end();
    }
  }
  return { app, seeded: seeded! };
}
after(async () => {
  await chrome?.close();
  await app?.stop();
  if (appBlobs) rmSync(appBlobs, { recursive: true, force: true });
});

test('AC2, AC5: in the app as npm run dev runs it, with no key setting, the owner\'s link leads through /d to the stored bytes; a visitor is asked to sign in', { timeout: 240_000 }, async () => {
  const { app, seeded } = await theApp();
  const asks = await fetch(`${app.url}/api/library/download`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'local_visitor=0' },
    body: JSON.stringify({ versionId: seeded.versionId, format: 'screen' }),
  });
  assert.equal(asks.status, 200, await asks.clone().text());
  const { link, expiresAt } = await asks.json();
  assert.match(expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const redirect = await fetch(`${app.url}${link}`, { redirect: 'manual', headers: { cookie: 'local_visitor=1' } });
  assert.equal(redirect.status, 302);
  const file = await fetch(new URL(redirect.headers.get('location')!, app.url), { headers: { cookie: 'local_visitor=1' } });
  assert.equal(file.status, 200);
  assert.equal(await file.text(), seeded.pdf);
  const visitor = await fetch(`${app.url}/api/library/download`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: 'local_visitor=1' },
    body: JSON.stringify({ versionId: seeded.versionId, format: 'screen' }),
  });
  assert.equal(visitor.status, 401);
  assert.deepEqual(await visitor.json(), { error: 'sign-in' });
  const bad = await fetch(`${app.url}/d/${'A'.repeat(43)}`, { redirect: 'manual' });
  assert.equal(bad.status, 302);
  assert.equal(new URL(bad.headers.get('location')!, app.url).pathname + new URL(bad.headers.get('location')!, app.url).search, '/link-refused?reason=invalid');
});

test('AC3: a visitor opening /link-refused is sent to sign in, returning to the page after', { timeout: 240_000 }, async () => {
  const { app } = await theApp();
  const res = await fetch(`${app.url}/link-refused?reason=expired`, { redirect: 'manual', headers: { cookie: 'local_visitor=1' } });
  assert.ok([302, 303, 307, 308].includes(res.status), `a visitor got ${res.status}`);
  const to = new URL(res.headers.get('location')!, app.url);
  assert.equal(to.pathname, '/sign-in');
  assert.equal(to.searchParams.get('returnTo'), '/link-refused?reason=expired');
});

async function open(path: string, lang: Lang): Promise<Page> {
  const { app } = await theApp();
  chrome ??= await launchChrome();
  const page = await chrome.page({ width: 360, acceptLanguage: lang, cookies: [{ name: 'local_visitor', value: '0', url: app.url }] });
  await page.open(`${app.url}${path}`);
  await page.waitFor(`document.readyState === 'complete' && document.querySelector('[data-refused]')`, 30_000);
  return page;
}

for (const lang of ['en', 'hi'] as const) {
  for (const reason of ['expired', 'invalid'] as const) {
    test(`AC5 (${lang}, ${reason}): at 360 px A13 has no sideways scroll, in the page's language, its title the catalogue's`, { timeout: 240_000 }, async () => {
      const page = await open(`/link-refused?reason=${reason}`, lang);
      const m = await page.eval<{ scroll: number; width: number }>(`({ scroll: document.documentElement.scrollWidth, width: window.innerWidth })`);
      assert.equal(m.width, 360);
      assert.ok(m.scroll <= m.width, `the page is ${m.scroll} wide`);
      assert.equal(await page.eval<string>('document.documentElement.lang'), lang);
      assert.ok((await page.eval<string>('document.title')).startsWith(t('meta.linkRefused', lang)));
      assert.equal(await page.eval<string>(`document.querySelector('h1').innerText`), t(`library.link.${reason}.title`, lang));
    });
  }
}

test('the token is stored as its SHA-256 only: the hash this suite computes is the row\'s key', async () => {
  const { versionId } = await keep(OWNER);
  const answer = await library.download({ userId: OWNER }, versionId, 'screen');
  assert.ok('link' in answer);
  const token = answer.link.slice(3);
  const [row] = await query('select token_hash from library_links');
  assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'));
});
