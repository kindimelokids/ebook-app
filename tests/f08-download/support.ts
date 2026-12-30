// The world of the f08 download-link suite (p6-f08-01, written before p6-f08-04): a real Postgres, `library` and `blob-store` on a
// temp folder, the app's own route handlers called in this process, and a clock this suite moves. Public interfaces only: the routes
// of plan §Library interface rows 4 and 5, `library`'s index (row 1), and `library_links` (row 3), whose row the card's AC1 names.
// While a route or a call is missing, each use fails naming it and the card that adds it (not an import error). See VERIFY.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';
import { CREATED_AT, profileOf, sampleContent } from '../../test/helpers/course-book.ts';

const IMPLEMENTER = 'p6-f08-04-download-a-version';
const appRoot = fileURLToPath(new URL('../..', import.meta.url));

// ---------------------------------------------------------------------------------------------------------------------------
// The clock. The app's wiring gives `library` the system clock; this suite mocks `Date` (node:test's MockTimers) before any app
// module is loaded, so whatever reads the time in this process reads the suite's. T0 is a whole second far from the real date, so
// a time taken from the database's own clock (`now()`) instead of `library`'s injected one shows as a wrong answer, not a pass.
// ---------------------------------------------------------------------------------------------------------------------------

export const T0 = Date.UTC(2027, 2, 1, 4, 30, 0);
export const WINDOW_MS = 900_000;
export const ADDRESS_LIFE_S = 60;

/** Sets the time every app module reads, in ms since the epoch. */
export const setNow = (ms: number): void => mock.timers.setTime(ms);
export const now = (): number => Date.now();

// ---------------------------------------------------------------------------------------------------------------------------
// The modules this suite drives. Loaded after the clock is mocked.
// ---------------------------------------------------------------------------------------------------------------------------

type Mod = Record<string, any>;
let pg: TestPg | null = null;
let dir = '';
let db: Mod;
let blobs: Mod;
let library: Mod;
let billing: Mod;
let accounts: Mod;
const kept = ['APP_MODE', 'DATABASE_URL', 'LOCAL_BLOB_DIR', 'BLOB_LOCAL_SIGNING_KEY'].map((name) => [name, process.env[name]] as const);

/** `before()`: one Postgres database, a temp blob folder, local mode, the mocked clock, then the app's own store wiring. */
export async function startWorld(): Promise<void> {
  pg = await startTestPg();
  dir = mkdtempSync(join(tmpdir(), 'ebook-f08-download-'));
  process.env.APP_MODE = 'local';
  process.env.DATABASE_URL = pg.url;
  process.env.LOCAL_BLOB_DIR = dir;
  delete process.env.BLOB_LOCAL_SIGNING_KEY; // optional (plan Risk 4): the suite runs on the per-process key
  mock.timers.enable({ apis: ['Date'], now: T0 });
  db = await import('../../src/modules/db/index.ts');
  blobs = await import('../../src/modules/blob-store/index.ts');
  library = await import('../../src/modules/library/index.ts');
  billing = await import('../../src/modules/billing/index.ts');
  accounts = await import('../../src/modules/accounts/index.ts');
  // The database and the local file folder, connected the way the app's routes connect them (test/library-download-local.test.ts).
  const composition: Mod = await import('../../src/app/composition.ts');
  assert.equal(typeof composition.libraryStore, 'function', 'src/app/composition.ts no longer exports libraryStore(): the suite connects the stores as the routes do through it');
  await composition.libraryStore();
}

/** `beforeEach()`: empty tables (`library`'s and `billing`'s, so a charge would be seen), an empty folder, the clock at T0. */
export async function resetWorld(): Promise<void> {
  setNow(T0);
  await db.query('drop schema public cascade');
  await db.query('create schema public');
  await library.setup();
  await billing.setup();
  rmSync(join(dir, 'library'), { recursive: true, force: true });
}

/** `after()`: the real clock back, the stores closed, the database and the folder gone, the settings as they were. */
export async function stopWorld(): Promise<void> {
  mock.timers.reset();
  blobs?.close();
  await db?.close();
  await pg?.stop();
  pg = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
  for (const [name, value] of kept) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------
// Who asks. Until feature 01's sign-in, `accounts.session` answers the local stand-in: one signed-in user, and a visitor for a
// request with the cookie `local_visitor=1` (f01 plan Risk 3 keeps it in the test runner). The suite makes its sessions with it:
// the owner is that user; "user B" is that same user asking for a version kept for another id (user A), who has no session.
// ---------------------------------------------------------------------------------------------------------------------------

export const AS_SIGNED_IN: Record<string, string> = {};
export const AS_VISITOR: Record<string, string> = { cookie: 'local_visitor=1' };
export const USER_A = 'user-a-f08';
export const ADMIN = 'admin-f08';

/** The signed-in user's id, as `accounts.session` reads a request with no visitor cookie. */
export async function signedInUser(): Promise<string> {
  const s = await accounts.session(new Request('http://localhost/library', { headers: AS_SIGNED_IN }));
  assert.ok(s && typeof s.userId === 'string', 'the suite needs a signed-in session for its owner and user B');
  const v = await accounts.session(new Request('http://localhost/library', { headers: AS_VISITOR }));
  assert.equal(v, null, 'the suite needs a visitor: a request with no session');
  return s.userId;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Fixtures: files kept by `library.addVersion` (p6-f03-02), as generation keeps them.
// ---------------------------------------------------------------------------------------------------------------------------

/** A deterministic book file: a PDF header, then `pages` page-sized runs of xorshift bytes, each opened by a page marker. */
export function bookFile(pages: number, bytesPerPage: number, seed: number): Uint8Array {
  const out = new Uint8Array(9 + pages * bytesPerPage + 6);
  out.set(new TextEncoder().encode('%PDF-1.7\n'), 0);
  let x = seed >>> 0 || 1;
  for (let p = 0; p < pages; p++) {
    const start = 9 + p * bytesPerPage;
    const marker = new TextEncoder().encode(`\n%page ${p + 1}\n`);
    out.set(marker, start);
    for (let i = start + marker.length; i < start + bytesPerPage; i++) {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      out[i] = x & 0xff;
    }
  }
  out.set(new TextEncoder().encode('%%EOF\n'), out.length - 6);
  return out;
}

export const FILES = {
  /** A 0-byte file: a file kept empty must still be served as kept, empty. */
  empty: new Uint8Array(0),
  /** The realistic middle: a 40-page Basic book, about 1.6 MB. */
  middle: bookFile(40, 40_000, 7),
  /** A 300-page book's file (Premium's maximum), about 24 MB at 80 kB a page (ADR 0006 assumes 25 MB, UNVERIFIED). */
  largest: bookFile(300, 80_000, 2026),
} as const;

let books = 0;

/** Keeps a version of a new book for `userId` with `screenPdf` as its stored screen file; answers its id. */
export async function keepVersion(userId: string, screenPdf: Uint8Array, lang: 'en' | 'hi' = 'en'): Promise<string> {
  const n = ++books;
  const bookId = await db.tx(() => library.createBook(userId, profileOf(lang)));
  const content = sampleContent(lang);
  const answer = await library.addVersion(bookId, content, { screenPdf }, 'order', null, 0, {
    originRef: { jobId: `job-f08-${n}`, attempt: 1 },
    createdAt: CREATED_AT,
    checkRecord: { passed: true },
  });
  assert.ok(answer && 'versionId' in answer, `library.addVersion kept no version: ${JSON.stringify(answer)}`);
  return answer.versionId;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The routes (plan §Library interface rows 4, 5), called as Next calls them: a Request and a `params` Promise.
// ---------------------------------------------------------------------------------------------------------------------------

type Handler = (request: Request, ctx: { params: Promise<Record<string, unknown>> }) => Promise<Response>;

async function route(rel: string, method: 'GET' | 'POST', what: string): Promise<Handler> {
  if (!existsSync(join(appRoot, 'src', 'app', ...rel.split('/')))) {
    assert.fail(`${what} is not implemented yet: src/app/${rel} does not exist (${IMPLEMENTER} makes this pass)`);
  }
  let mod: Mod;
  try {
    mod = await import(`../../src/app/${rel}`);
  } catch (e) {
    assert.fail(`${what} cannot be loaded: ${String((e as Error).message).split('\n')[0]}`);
  }
  assert.equal(typeof mod[method], 'function', `${what} is not implemented: src/app/${rel} exports no ${method} (${IMPLEMENTER})`);
  return mod[method] as Handler;
}

const downloadRoute = () => route('api/library/download/route.ts', 'POST', 'POST /api/library/download (the 15-minute link)');
const linkRoute = () => route('d/[token]/route.ts', 'GET', 'GET /d/<token> (opening a download link)');
const blobRoute = () => route('blob/[...path]/route.ts', 'GET', 'GET /blob/<prefix>/<key> (the local signed storage address)');

/** `POST /api/library/download {versionId, format}` as the given requester. */
export async function askLink(versionId: unknown, headers: Record<string, string> = AS_SIGNED_IN, format: unknown = 'screen'): Promise<Response> {
  const POST = await downloadRoute();
  const request = new Request('http://localhost/api/library/download', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ versionId, format }),
  });
  return POST(request, { params: Promise.resolve({}) });
}

/** Reads a `200 {link, expiresAt}` answer; fails naming what came instead. */
export async function linkOf(res: Response): Promise<{ link: string; token: string; expiresAt: string }> {
  const text = await res.text();
  assert.equal(res.status, 200, `asking for a link answered ${res.status} ${text}`);
  const body = JSON.parse(text);
  assert.match(String(body.link), /^\/d\/[^/?#]+$/, `the link is /d/<token>: got ${JSON.stringify(body.link)}`);
  return { link: body.link, token: body.link.slice(3), expiresAt: body.expiresAt };
}

/** The owner asks for a link to `versionId`: the link, its token and its `expiresAt`. */
export async function issueLink(versionId: string, headers: Record<string, string> = AS_SIGNED_IN) {
  return linkOf(await askLink(versionId, headers));
}

/** `GET /d/<token>`; `token` is passed to the handler decoded, as Next decodes a path segment. */
export async function openLink(token: string, headers: Record<string, string> = AS_SIGNED_IN): Promise<Response> {
  const GET = await linkRoute();
  const request = new Request(`http://localhost/d/${encodeURIComponent(token)}`, { headers, redirect: 'manual' });
  return GET(request, { params: Promise.resolve({ token }) });
}

/** A redirect's target, resolved against the app's origin; fails unless the answer is a 302 that stays on the app. */
export function redirectOf(res: Response): URL {
  assert.equal(res.status, 302, `expected a 302 redirect, got ${res.status}`);
  const location = res.headers.get('location');
  assert.ok(location, 'a 302 with no Location header');
  const url = new URL(location, 'http://localhost/');
  assert.equal(url.origin, 'http://localhost', `the redirect leaves the app: ${location}`);
  return url;
}

/** Fetches a storage address the link redirected to, through the app's `/blob/[...path]` route. */
export async function fetchAddress(address: URL, headers: Record<string, string> = AS_SIGNED_IN): Promise<Response> {
  const GET = await blobRoute();
  assert.match(address.pathname, /^\/blob\//, `not a storage address: ${address.pathname}`);
  const path = address.pathname.slice('/blob/'.length).split('/').map(decodeURIComponent);
  return GET(new Request(address.href, { headers }), { params: Promise.resolve({ path }) });
}

/** Opens the link and follows its 302 to the storage address: the address and the answer it gave. */
export async function download(token: string, headers: Record<string, string> = AS_SIGNED_IN): Promise<{ address: URL; res: Response }> {
  const address = redirectOf(await openLink(token, headers));
  assert.match(address.pathname, /^\/blob\/library\//, `the link did not lead to a library file: ${address.pathname}${address.search}`);
  return { address, res: await fetchAddress(address, headers) };
}

export const refusedReason = (res: Response): string | null => {
  const url = redirectOf(res);
  assert.equal(url.pathname, '/link-refused', `expected /link-refused, got ${url.pathname}${url.search}`);
  return url.searchParams.get('reason');
};

/** `library.download(requester, versionId, format)` (plan row 1), from `library`'s public index. */
export async function libraryDownload(requester: unknown, versionId: string, format = 'screen'): Promise<any> {
  assert.equal(typeof library.download, 'function', `library does not export download(requester, versionId, format) (plan §Library interface row 1): not implemented (${IMPLEMENTER})`);
  return library.download(requester, versionId, format);
}

// ---------------------------------------------------------------------------------------------------------------------------
// What the database holds.
// ---------------------------------------------------------------------------------------------------------------------------

/** Every row of `library_links` (plan row 3). */
export const linkRows = (): Promise<Record<string, unknown>[]> => db.query('select * from library_links');

/** The number of rows in every table of the app's schema: what a request wrote, wherever it wrote it. */
export async function tableCounts(): Promise<Record<string, number>> {
  const tables = await db.query(`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
  const out: Record<string, number> = {};
  for (const { table_name } of tables) out[String(table_name)] = Number((await db.query(`select count(*) as n from "${table_name}"`))[0].n);
  return out;
}

/** The tables whose count changed between two `tableCounts()`. */
export function changed(before: Record<string, number>, after: Record<string, number>): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const t of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[t] !== after[t]) out[t] = [before[t] ?? 0, after[t] ?? 0];
  return out;
}

/** SHA-256 of the token in every encoding a column could fairly hold it, of the token's text and of its 32 decoded bytes. */
export function tokenHashForms(token: string): Set<string> {
  const out = new Set<string>();
  for (const input of [Buffer.from(token, 'utf8'), Buffer.from(token, 'base64url')]) {
    const h = createHash('sha256').update(input).digest();
    for (const enc of ['hex', 'base64url', 'base64'] as const) out.add(h.toString(enc));
    out.add(`\\x${h.toString('hex')}`);
  }
  return out;
}

/** A stored value as text: a bytea as hex (`\x…`), a Date as ISO, anything else as itself. */
export const asText = (v: unknown): string => (Buffer.isBuffer(v) ? `\\x${v.toString('hex')}` : v instanceof Date ? v.toISOString() : String(v));

/** A stored time column as ms since the epoch. */
export const msOf = (v: unknown): number => (v instanceof Date ? v.getTime() : Date.parse(String(v)));

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The answer's body, checked byte for byte against the stored file (by length and SHA-256, so a 24 MB miss reads in one line). */
export async function assertServes(res: Response, file: Uint8Array, what: string): Promise<void> {
  assert.equal(res.status, 200, `${what}: the storage address answered ${res.status}`);
  const body = new Uint8Array(await res.arrayBuffer());
  assert.equal(body.length, file.length, `${what}: ${body.length} bytes served, ${file.length} stored`);
  assert.equal(sha256(body), sha256(file), `${what}: the bytes served are not the stored bytes`);
}

/** A refusal that serves nothing: none of the files' bytes, and no storage address. Reads the body. */
export async function assertNoFile(res: Response, files: Uint8Array | Uint8Array[], what: string): Promise<void> {
  const location = res.headers.get('location') ?? '';
  assert.doesNotMatch(location, /\/blob\//, `${what}: a refused request was sent to a storage address`);
  const body = sha256(new Uint8Array(await res.arrayBuffer()));
  for (const file of [files].flat()) if (file.length > 0) assert.notEqual(body, sha256(file), `${what}: a refused request served the file`);
}
