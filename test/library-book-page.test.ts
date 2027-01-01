// p6-f08-05, written first: a book's page (A12, `/library/books/<bookId>`) lists its versions newest first, each with its number, time,
// origin in words, its check and any disclaimer page, and one "Download screen PDF" that asks POST /api/library/download for a link and
// opens it; only the owner sees it (feature-08 AC1, AC2, AC7, AC11, AC12, AC25; feature-04 AC24, AC28).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import pg from 'pg';
import { connect, close, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import * as generationModule from '../src/modules/generation/index.ts';
import { createOrders, setup as setupOrders } from '../src/modules/orders/index.ts';
import { t, type Lang } from '../src/modules/languages/index.ts';
import { bookOf, type BookView } from '../src/app/library/book-page.ts';
import { BookScreen } from '../src/app/library/book-screen.tsx';
import { askForLink } from '../src/app/library/download.ts';
import { formatTime } from '../src/app/library/time.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { latinWords } from './helpers/rendered.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

type Json = Record<string, any>;

const USER = 'user-f08-05';
const OTHER = 'other-f08-05';
const NOW = Date.UTC(2027, 0, 2, 9, 0, 0);
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** A check record in f04's `ValidationRecord` shape (f04 plan §Validator interface), with the disclaimer given. */
const record = (disclaimer: null | { addedBecause: 'tick' | 'ai-judge'; kinds: string[] }) => ({
  passed: true as const,
  attempt: 1,
  at: '2026-12-23T04:30:00.000Z',
  checks: [{ check: 'page-count', result: 'pass' }],
  chapters: [{ partRef: 'chapter:0', scores: { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5 }, kinds: disclaimer?.kinds ?? [] }],
  images: [],
  regenerations: [],
  kinds: disclaimer?.kinds ?? [],
  disclaimer,
  confirmedNotFindings: [],
});

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-book-page-'));
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
});
after(async () => {
  await close();
  await testPg.stop();
  rmSync(blobDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await library.setup();
  await generationModule.setup();
  await setupOrders();
});

const newBook = (userId: string, topic = 'Growing herbs') => tx(() => library.createBook(userId, profileOf('en', { topic }) as never));
/** Version 1's content, the same for every later version: `p6-f08-08`'s rules keep a copy of version 1 with `madeFrom` version 1 valid. */
const contentOf = (topic: string) => {
  const c = sampleContent('en');
  c.profile = profileOf('en', { topic });
  c.cover.title = topic;
  return c as never;
};
async function keep(bookId: string, n: number, origin: library.Origin, madeFrom: string | null, checkRecord: Json, createdAt: string) {
  const kept = await library.addVersion(bookId, contentOf('Growing herbs'), { screenPdf: new TextEncoder().encode(`pdf ${n}`) }, origin, madeFrom, 0, {
    originRef: { jobId: `job-${bookId}-${n}`, attempt: 1 },
    createdAt,
    checkRecord: checkRecord as library.CheckRecord,
  });
  assert.ok('versionId' in kept, JSON.stringify(kept));
  return kept.versionId;
}

/** A book with versions 1 to 4: the order's, then an edit, a rewrite and a fix, each a copy of version 1 made from it. */
async function fourVersions(userId = USER) {
  const bookId = await newBook(userId);
  const v1 = await keep(bookId, 1, 'order', null, record(null), '2026-12-23T10:00:00+05:30');
  const v2 = await keep(bookId, 2, 'edit', v1, record({ addedBecause: 'tick', kinds: ['medical'] }), '2026-12-24T10:00:00+05:30');
  const v3 = await keep(bookId, 3, 'rewrite', v1, record({ addedBecause: 'ai-judge', kinds: ['legal', 'financial'] }), '2026-12-25T20:00:00+05:30');
  const v4 = await keep(bookId, 4, 'fix', v1, record(null), '2026-12-26T10:00:00+05:30');
  return { bookId, v1, v2, v3, v4 };
}

/** `orders` as the web builds it, with a `generation` whose `status` answers what the test set for each job. */
function ordersWith(statuses: Record<string, generationModule.JobStatus> = {}) {
  const generation = {
    start: async (): Promise<string> => {
      throw new Error('no order is started in this test');
    },
    status: async (jobId: string) => statuses[jobId] ?? null,
  };
  return createOrders({ now: () => NOW, catalog: { tier: async () => ({ refused: 'none' }) }, accounts: {}, library, generation });
}
const status = (o: Json): generationModule.JobStatus =>
  ({ state: 'running', attempt: 1, maxAttempts: 1, stage: 'chapters', chapters: { done: 3, total: 8 }, images: { done: 0, total: 5 }, late: false, ...o }) as generationModule.JobStatus;

/** An order as `makeLocally` leaves it: accepted at `acceptedAt`, with its book and its job. */
async function accepted(userId: string, topic: string, acceptedAt: number, ids: { bookId?: string; jobId?: string } = {}) {
  const orderId = randomUUID();
  const bookId = ids.bookId ?? randomUUID();
  const jobId = ids.jobId ?? randomUUID();
  await query(
    `insert into orders_orders (order_id, user_id, state, form, created_at, updated_at, accepted_at, made_locally, book_id, job_id)
     values ($1, $2, 'accepted', $3::jsonb, $4, $4, $4, true, $5, $6)`,
    [orderId, userId, JSON.stringify({ topic, author: 'Maya Rao', type: 'course', language: 'en', tier: 'basic', pages: '30', extras: [] }), acceptedAt, bookId, jobId],
  );
  return { orderId, bookId, jobId };
}

/** The reads `bookOf` is given in the app: `library`'s own, and `orders.listFor` of an `orders` built as the web builds it. */
const readsOf = (orders = ordersWith()) => ({ list: library.list, version: library.version, listFor: orders.listFor });

// ---- bookOf: the owner's book, its versions and what each record tells ----------------------------------------------------------

test('AC2: bookOf answers the owner\'s book with every version newest first, each with its number, origin and time as ISO 8601 UTC', async () => {
  const { bookId, v1, v2, v3, v4 } = await fourVersions();
  const book = await bookOf(USER, bookId, readsOf());
  assert.ok(book);
  assert.equal(book.bookId, bookId);
  assert.equal(book.title, 'Growing herbs');
  assert.deepEqual(
    book.versions.map((v) => [v.versionId, v.number, v.origin]),
    [
      [v4, 4, 'fix'],
      [v3, 3, 'rewrite'],
      [v2, 2, 'edit'],
      [v1, 1, 'order'],
    ],
  );
  for (const v of book.versions) assert.match(v.madeAt, ISO_UTC);
  // The maker's times at +05:30, read back in UTC: 20:00 on the 25th is 14:30 UTC.
  assert.deepEqual(
    book.versions.map((v) => v.madeAt),
    ['2026-12-26T04:30:00.000Z', '2026-12-25T14:30:00.000Z', '2026-12-24T04:30:00.000Z', '2026-12-23T04:30:00.000Z'],
  );
});

test('AC3: bookOf reads each version\'s record: passed, and a disclaimer page with why it was added and the kinds found', async () => {
  const { bookId, v1, v2, v3, v4 } = await fourVersions();
  const book = (await bookOf(USER, bookId, readsOf())) as BookView;
  const by = Object.fromEntries(book.versions.map((v) => [v.versionId, v]));
  for (const id of [v1, v2, v3, v4]) assert.equal(by[id].passed, true);
  assert.equal(by[v1].disclaimer, null);
  assert.deepEqual(by[v2].disclaimer, { addedBecause: 'tick', kinds: ['medical'] });
  assert.deepEqual(by[v3].disclaimer, { addedBecause: 'ai-judge', kinds: ['legal', 'financial'] });
  assert.equal(by[v4].disclaimer, null);
});

test('AC3: a version with no record, or a record that did not pass, is not shown as passed; a disclaimer page the record names is told, one of another shape is not', async () => {
  const bookId = await newBook(USER);
  const v1 = await keep(bookId, 1, 'order', null, record(null), CREATED_AT);
  await query(`update library_versions set check_record = null where version_id = $1`, [v1]);
  let book = (await bookOf(USER, bookId, readsOf())) as BookView;
  assert.deepEqual(book.versions.map((v) => [v.passed, v.disclaimer]), [[false, null]]);
  await query(`update library_versions set check_record = '{"passed": false, "disclaimer": {"addedBecause": "nobody", "kinds": ["medical"]}}'::jsonb where version_id = $1`, [v1]);
  book = (await bookOf(USER, bookId, readsOf())) as BookView;
  assert.deepEqual(book.versions.map((v) => [v.passed, v.disclaimer]), [[false, null]]);
  await query(`update library_versions set check_record = '{"passed": false, "disclaimer": {"addedBecause": "ai-judge", "kinds": ["legal"]}}'::jsonb where version_id = $1`, [v1]);
  book = (await bookOf(USER, bookId, readsOf())) as BookView;
  assert.deepEqual(book.versions.map((v) => [v.passed, v.disclaimer]), [[false, { addedBecause: 'ai-judge', kinds: ['legal'] }]], 'a disclaimer page the record names is told, passed or not');
  await query(`update library_versions set check_record = '{"passed": true, "disclaimer": {"addedBecause": "tick", "kinds": ["medical", "gossip"]}}'::jsonb where version_id = $1`, [v1]);
  book = (await bookOf(USER, bookId, readsOf())) as BookView;
  assert.deepEqual(book.versions.map((v) => [v.passed, v.disclaimer]), [[true, { addedBecause: 'tick', kinds: ['medical'] }]]);
});

test('AC4: bookOf answers null, alike, for another user\'s book and for an id no book has, and reads no version of it', async () => {
  const { bookId } = await fourVersions(OTHER);
  let reads = 0;
  const counted = { ...readsOf(), version: async (id: string) => (reads++, library.version(id)) };
  assert.equal(await bookOf(USER, bookId, counted), null);
  assert.equal(await bookOf(USER, randomUUID(), counted), null);
  assert.equal(await bookOf(USER, '', counted), null);
  assert.equal(reads, 0, 'a version of a book not the user\'s was read');
  assert.ok(await bookOf(OTHER, bookId, counted), 'the owner sees it');
});

test('AC4: a book still being made has no version and is linked to the user\'s order that makes it, never to another user\'s', async () => {
  const bookId = await newBook(USER, 'Weekend sourdough');
  const mine = await accepted(USER, 'Weekend sourdough', NOW - 1000, { bookId });
  await accepted(OTHER, 'Someone else\'s', NOW, { bookId });
  const book = (await bookOf(USER, bookId, readsOf())) as BookView;
  // Round 1 L6: the fields the AC names, so a later card may add one to the book's view (p6-f11-05's refunded mark).
  assert.equal(book.bookId, bookId);
  assert.equal(book.title, 'Weekend sourdough');
  assert.deepEqual(book.versions, []);
  assert.equal(book.orderId, mine.orderId);
  const lonely = await newBook(USER, 'No order');
  assert.equal(((await bookOf(USER, lonely, readsOf())) as BookView).orderId, null);
});

// ---- orders.listFor, built here with row 6's shape and B's states ---------------------------------------------------------------

test('AC4: orders.listFor answers the user\'s accepted orders newest first in each of B\'s states, never another user\'s or an open one', async () => {
  const failed = await accepted(USER, 'Chess', NOW - 3000);
  const delivered = await accepted(USER, 'Herbs', NOW - 2000);
  const running = await accepted(USER, 'Sourdough', NOW - 1000);
  const theirs = await accepted(OTHER, 'Not mine', NOW);
  await query(`insert into orders_orders (order_id, user_id, form, created_at, updated_at) values ('open-f08-05', $1, '{"topic": "Still open"}'::jsonb, $2, $2)`, [USER, NOW + 1000]);
  const orders = ordersWith({
    [failed.jobId]: status({ state: 'ended', endedReason: 'attempts-failed' }),
    [delivered.jobId]: status({ state: 'succeeded', stage: 'ready', versionId: 'v-1' }),
    [running.jobId]: status({}),
    [theirs.jobId]: status({}),
  });
  const listed = await orders.listFor(USER);
  assert.deepEqual(
    listed.map((o) => [o.orderId, o.state, o.topic, o.bookId]),
    [
      [running.orderId, 'accepted', 'Sourdough', running.bookId],
      [delivered.orderId, 'delivered', 'Herbs', delivered.bookId],
      [failed.orderId, 'failed', 'Chess', failed.bookId],
    ],
  );
  assert.deepEqual(listed.map((o) => o.acceptedAt), [NOW - 1000, NOW - 2000, NOW - 3000].map((ms) => new Date(ms).toISOString()));
  assert.equal(listed[0].endedAt, null, 'a running order has not ended');
  assert.deepEqual((await orders.listFor(OTHER)).map((o) => o.orderId), [theirs.orderId]);
});

// ---- The page, drawn here in English and Hindi ----------------------------------------------------------------------------------

const v = (number: number, origin: library.Origin, extra: Partial<BookView['versions'][number]> = {}): BookView['versions'][number] => ({
  versionId: `v-${number}`,
  number,
  origin,
  madeAt: `2026-12-2${number}T04:30:00.000Z`,
  passed: true,
  disclaimer: null,
  ...extra,
});
const sample: BookView = {
  bookId: 'b-1',
  title: 'टमाटर उगाना',
  orderId: null,
  versions: [
    v(4, 'fix'),
    v(3, 'rewrite', { disclaimer: { addedBecause: 'ai-judge', kinds: ['legal', 'financial'] } }),
    v(2, 'edit', { disclaimer: { addedBecause: 'tick', kinds: ['medical'] } }),
    v(1, 'order'),
  ],
};
const screen = (book: BookView, lang: Lang = 'en') => renderToStaticMarkup(createElement(BookScreen, { lang, book }));
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
/** One version's block in the page's HTML: from the element that carries its `data-version` to the next one's, or to the end. */
const blockOf = (html: string, versionId: string) => {
  const at = html.indexOf(`data-version="${versionId}"`);
  if (at < 0) return '';
  const next = html.indexOf('data-version="', at + 1);
  return html.slice(html.lastIndexOf('<', at), next < 0 ? html.length : html.lastIndexOf('<', next));
};
const ORIGIN_KEY = { order: 'library.book.origin.order', edit: 'library.book.origin.edit', rewrite: 'library.book.origin.rewrite', fix: 'library.book.origin.fix' } as const;

for (const lang of ['en', 'hi'] as const) {
  test(`AC2 (${lang}): every version is listed newest first with its number, its time and its origin in words, each with one Download screen PDF`, () => {
    const html = screen(sample, lang);
    assert.ok(textOf(html).includes('टमाटर उगाना'));
    const at = sample.versions.map((x) => html.indexOf(`data-version="${x.versionId}"`));
    assert.ok(at.every((i) => i >= 0), `every version is drawn: ${at}`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, 'newest first');
    for (const x of sample.versions) {
      const block = blockOf(html, x.versionId);
      assert.ok(textOf(block).includes(t('library.book.version', lang, { number: x.number })), block);
      assert.ok(textOf(block).includes(t(ORIGIN_KEY[x.origin], lang)), `${x.origin}: ${block}`);
      for (const other of Object.values(ORIGIN_KEY).filter((k) => k !== ORIGIN_KEY[x.origin])) assert.ok(!textOf(block).includes(` ${t(other, lang)} `), `${x.origin} also says ${other}`);
      assert.match(block, new RegExp(`<time[^>]*dateTime="${x.madeAt}"|<time[^>]*datetime="${x.madeAt}"`, 'i'));
      assert.ok(textOf(block).includes(formatTime(x.madeAt, lang, 'UTC')), `the time in ${lang}: ${block}`);
      assert.equal(block.match(/<button/g)?.length, 1, 'one control a version');
      assert.match(block, /<button[^>]*data-download="v-\d"[^>]*>[\s\S]*?<\/button>/);
      assert.ok(textOf(/<button[\s\S]*?<\/button>/.exec(block)?.[0] ?? '').includes(t('library.book.download', lang)));
      assert.doesNotMatch(block, /<a /, 'a version offers no link of its own');
    }
    assert.ok(textOf(blockOf(html, 'v-4')).includes(t('library.book.latest', lang)), 'the newest is marked latest');
    assert.ok(!textOf(blockOf(html, 'v-3')).includes(t('library.book.latest', lang)));
  });

  test(`AC2 (${lang}): no other format and no delete control is shown`, () => {
    const html = screen(sample, lang);
    assert.equal(html.match(/<button/g)?.length, sample.versions.length);
    assert.doesNotMatch(textOf(html), /EPUB|print|wrap cover|delete/i);
    assert.doesNotMatch(html, /format="(?!screen)|data-delete|<form/);
  });

  test(`AC3 (${lang}): each version shows Passed our quality checks, and a disclaimer page added and why: the user's tick, or the AI judge with the kinds found`, () => {
    const html = screen(sample, lang);
    for (const x of sample.versions) assert.ok(textOf(blockOf(html, x.versionId)).includes(t('library.book.passed', lang)), x.versionId);
    const KIND_KEY = { medical: 'library.book.kind.medical', legal: 'library.book.kind.legal', financial: 'library.book.kind.financial' } as const;
    const kinds = (list: (keyof typeof KIND_KEY)[]) => new Intl.ListFormat(lang === 'hi' ? 'hi-IN' : 'en-GB', { type: 'conjunction' }).format(list.map((k) => t(KIND_KEY[k], lang)));
    assert.ok(textOf(blockOf(html, 'v-2')).includes(t('library.book.disclaimer.tick', lang)), blockOf(html, 'v-2'));
    assert.ok(textOf(blockOf(html, 'v-3')).includes(t('library.book.disclaimer.aiJudge', lang, { kinds: kinds(['legal', 'financial']) })), blockOf(html, 'v-3'));
    assert.match(blockOf(html, 'v-2'), /data-disclaimer="tick"/);
    assert.match(blockOf(html, 'v-3'), /data-disclaimer="ai-judge"/);
    for (const id of ['v-1', 'v-4']) {
      assert.ok(!textOf(blockOf(html, id)).includes(t('library.book.disclaimer.tick', lang)), id);
      assert.doesNotMatch(blockOf(html, id), /data-disclaimer/, `${id} shows a disclaimer page it has not`);
    }
    assert.ok(!textOf(blockOf(html, 'v-2')).includes(t('library.book.disclaimer.aiJudge', lang, { kinds: kinds(['medical']) })), 'a tick is told as the judge\'s finding');
    assert.ok(!textOf(blockOf(html, 'v-3')).includes(t('library.book.disclaimer.tick', lang)), 'the judge\'s finding is told as a tick');
    const failed = screen({ ...sample, versions: [v(1, 'order', { passed: false })] }, lang);
    assert.ok(!textOf(failed).includes(t('library.book.passed', lang)), 'a version with no passing record is shown as passed');
  });

  test(`AC5 (${lang}): the words are the catalogue's; a Hindi page holds no word in Latin letters`, () => {
    const html = screen(sample, lang);
    assert.ok(textOf(html).includes(t('library.book.versions', lang)));
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text: textOf(html) }]), []);
  });

  test(`AC4 (${lang}): a book still being made says so and links to its order's page; it offers no file`, () => {
    const html = screen({ bookId: 'b-2', title: 'मधुमक्खी पालन', versions: [], orderId: 'o-2' }, lang);
    assert.ok(textOf(html).includes(t('library.making.line', lang)));
    assert.match(html, /<a class="btn sec sm" href="\/orders\/o-2"[^>]*>[\s\S]*<\/a>/);
    assert.doesNotMatch(html, /<button|data-download/);
    assert.doesNotMatch(screen({ bookId: 'b-2', title: 'x', versions: [], orderId: null }, lang), /href="\/orders\//);
  });
}

// ---- The time, in the user's language --------------------------------------------------------------------------------------------

test('AC5: a time is shown in the page\'s language, on a 24-hour clock, in the zone given', () => {
  const at = '2026-12-25T14:30:00.000Z';
  const en = formatTime(at, 'en', 'Asia/Kolkata');
  const hi = formatTime(at, 'hi', 'Asia/Kolkata');
  assert.match(en, /25/);
  assert.match(en, /Dec/);
  assert.match(en, /2026/);
  assert.match(en, /20:00/);
  assert.match(hi, /[\u0900-\u097F]/, 'the month in Devanagari');
  assert.match(hi, /20:00/);
  assert.doesNotMatch(hi, /Dec|am|pm/i);
  assert.match(formatTime(at, 'en', 'UTC'), /14:30/);
  assert.notEqual(en, hi);
});

// ---- The download: POST /api/library/download, then the link opened ---------------------------------------------------------------

type Call = { url: string; init: RequestInit };
const fetcher = (status: number, body: unknown, calls: Call[] = []) =>
  (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;

test('AC2: askForLink posts {versionId, format: screen} as JSON to /api/library/download and answers the link it gets', async () => {
  const calls: Call[] = [];
  const answer = await askForLink('v-7', fetcher(200, { link: '/d/abc', expiresAt: '2027-01-02T09:15:00.000Z' }, calls));
  assert.deepEqual(answer, { link: '/d/abc' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/library/download');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(new Headers(calls[0].init.headers).get('content-type'), 'application/json');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), { versionId: 'v-7', format: 'screen' });
});

test('AC2, AC4: askForLink answers sign-in on 401, and failed on 404, 400, a 200 with no link, a body that is not JSON, or a network error', async () => {
  assert.deepEqual(await askForLink('v-7', fetcher(401, { error: 'sign-in' })), { signIn: true });
  assert.deepEqual(await askForLink('v-7', fetcher(404, { error: 'not-found' })), { failed: true });
  assert.deepEqual(await askForLink('v-7', fetcher(400, { error: 'format' })), { failed: true });
  assert.deepEqual(await askForLink('v-7', fetcher(200, { expiresAt: 'x' })), { failed: true });
  assert.deepEqual(await askForLink('v-7', fetcher(200, { link: 'https://elsewhere.example/d/x' })), { failed: true });
  assert.deepEqual(await askForLink('v-7', fetcher(200, 'not json')), { failed: true });
  const broken = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  assert.deepEqual(await askForLink('v-7', broken), { failed: true });
});

// ---- The page, in the app as `npm run dev` runs it -------------------------------------------------------------------------------

const OWNER = 'local-test-user';
type Seeded = { bookId: string; v1: string; v2: string; othersBook: string; pdf: string; fileGone: { bookId: string; versionId: string } };
let app: Server | null = null;
let chrome: Browser | null = null;
let appBlobs: string | null = null;
let seeded: Seeded | null = null;

/**
 * The app, with the local user's book of two versions kept as `library` keeps them (version 1 the order's, with its screen file;
 * version 2 an edit made from it, whose record has the AI judge's disclaimer page), a book of the user's whose one version has no file
 * kept, and another user's made book.
 */
async function theApp(): Promise<{ app: Server; chrome: Browser; seeded: Seeded }> {
  if (!app) {
    appBlobs = mkdtempSync(join(tmpdir(), 'ebook-book-page-app-'));
    app = await startApp({ APP_MODE: 'local', LOCAL_BLOB_DIR: appBlobs });
    const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${app.pgPort}/ebook` });
    await c.connect();
    try {
      const put = async (userId: string, title: string) => {
        const bookId = randomUUID();
        const content = sampleContent('en');
        content.cover.title = title;
        await c.query('insert into library_books (book_id, user_id, profile) values ($1, $2, $3::jsonb)', [bookId, userId, JSON.stringify(content.profile)]);
        return { bookId, content };
      };
      const version = async (bookId: string, content: Json, n: number, origin: string, madeFrom: string | null, rec: Json, pdf: string | null) => {
        const versionId = randomUUID();
        await c.query(
          `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)`,
          [versionId, bookId, n, JSON.stringify(content), JSON.stringify(rec), origin, madeFrom, CREATED_AT],
        );
        if (pdf !== null) {
          const key = `${bookId}/${randomUUID()}.pdf`;
          mkdirSync(join(appBlobs!, 'library', bookId), { recursive: true });
          writeFileSync(join(appBlobs!, 'library', ...key.split('/')), pdf);
          await c.query(`insert into library_files (file_id, version_id, format, blob_key) values ($1, $2, 'screen', $3)`, [randomUUID(), versionId, key]);
        }
        return versionId;
      };
      const mine = await put(OWNER, 'टमाटर उगाना');
      const pdf = `%PDF-1.7 book page ${mine.bookId}`;
      const v1 = await version(mine.bookId, mine.content, 1, 'order', null, record(null), pdf);
      const v2 = await version(mine.bookId, mine.content, 2, 'edit', v1, record({ addedBecause: 'ai-judge', kinds: ['medical'] }), `${pdf} v2`);
      const theirs = await put('someone-else-f08-05', 'दूसरे का गुप्त विषय');
      await version(theirs.bookId, theirs.content, 1, 'order', null, record(null), '%PDF-1.7 not yours');
      const gone = await put(OWNER, 'घर का बजट');
      const goneVersion = await version(gone.bookId, gone.content, 1, 'order', null, record(null), null);
      seeded = { bookId: mine.bookId, v1, v2, othersBook: theirs.bookId, pdf, fileGone: { bookId: gone.bookId, versionId: goneVersion } };
    } finally {
      await c.end();
    }
  }
  chrome ??= await launchChrome();
  return { app, chrome, seeded: seeded! };
}
after(async () => {
  await chrome?.close();
  await app?.stop();
  if (appBlobs) rmSync(appBlobs, { recursive: true, force: true });
});

async function open(path: string, o: { acceptLanguage?: string; width?: number; visitor?: boolean } = {}): Promise<Page> {
  const { app, chrome } = await theApp();
  const page = await chrome.page({
    width: o.width ?? 1280,
    acceptLanguage: o.acceptLanguage ?? 'en',
    cookies: [{ name: 'local_visitor', value: o.visitor ? '1' : '0', url: app.url }],
  });
  await page.open(`${app.url}${path}`);
  await page.waitFor(`document.readyState === 'complete'`);
  return page;
}
const signInFor = (location: string) => {
  const url = new URL(location, 'http://app.invalid');
  return { path: url.pathname, returnTo: url.searchParams.get('returnTo') };
};

test('AC2: signed in, the book page lists both versions; Download screen PDF gets a link from POST /api/library/download and opens it', { timeout: 240_000 }, async () => {
  const { app, seeded } = await theApp();
  const page = await open(`/library/books/${seeded.bookId}`);
  await page.waitFor(`document.querySelectorAll('[data-version]').length === 2 && Object.keys(document.querySelector('[data-download]')).some((k) => k.startsWith('__reactFiber'))`, 60_000);
  assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('[data-version]')].map((e) => e.dataset.version)`), [seeded.v2, seeded.v1]);
  const text = await page.eval<string>('document.body.innerText');
  assert.ok(text.includes('टमाटर उगाना'), text);
  assert.ok(text.includes(t('library.book.passed', 'en')), text);
  assert.ok(text.includes(t('library.book.disclaimer.aiJudge', 'en', { kinds: t('library.book.kind.medical', 'en') })), text);
  assert.ok(!text.includes('दूसरे का गुप्त विषय'), 'another user\'s book is shown');
  // The page's own requests and where it goes, recorded in the page: the answer of each fetch, and each navigation (Chrome's Navigation
  // API), which is stopped, so the page stays to be read.
  await page.eval(`(() => {
    window.__asked = [];
    window.__went = [];
    const original = window.fetch;
    window.fetch = async (...args) => {
      const res = await original(...args);
      window.__asked.push({ url: String(args[0]), body: args[1] && args[1].body, status: res.status, json: await res.clone().json().catch(() => null) });
      return res;
    };
    navigation.addEventListener('navigate', (e) => { window.__went.push(e.destination.url); e.preventDefault(); });
  })()`);
  await page.eval(`document.querySelector('[data-download="${seeded.v1}"]').click()`);
  await page.waitFor('window.__went.length > 0', 30_000);
  const asked = await page.eval<{ url: string; body: string; status: number; json: Json }[]>('window.__asked');
  assert.equal(asked.length, 1);
  assert.equal(asked[0].url, '/api/library/download');
  assert.deepEqual(JSON.parse(asked[0].body), { versionId: seeded.v1, format: 'screen' });
  assert.equal(asked[0].status, 200);
  const went = await page.eval<string[]>('window.__went');
  assert.deepEqual(went, [new URL(asked[0].json.link, app.url).href], 'the page opens the link it was given');
  // The link opens to the version's own file.
  const redirect = await fetch(`${app.url}${asked[0].json.link}`, { redirect: 'manual', headers: { cookie: 'local_visitor=1' } });
  assert.equal(redirect.status, 302);
  const file = await fetch(new URL(redirect.headers.get('location')!, app.url));
  assert.equal(await file.text(), seeded.pdf);
});

test('AC2: a version whose file is gone gets no link: the page says the file could not be got, opens nothing, and the button asks again', { timeout: 240_000 }, async () => {
  const { seeded } = await theApp();
  const { bookId, versionId } = seeded.fileGone;
  const page = await open(`/library/books/${bookId}`);
  await page.waitFor(`Object.keys(document.querySelector('[data-download]') ?? {}).some((k) => k.startsWith('__reactFiber'))`, 60_000);
  await page.eval(`(() => { window.__went = []; navigation.addEventListener('navigate', (e) => { window.__went.push(e.destination.url); e.preventDefault(); }); })()`);
  assert.equal(await page.eval<number>('document.querySelectorAll("[data-download-failed]").length'), 0, 'the failure is shown before any press');
  await page.eval(`document.querySelector('[data-download="${versionId}"]').click()`);
  await page.waitFor(`document.querySelector('[data-download-failed="${versionId}"]')`, 30_000);
  assert.equal(await page.eval<string>(`document.querySelector('[data-download-failed="${versionId}"]').textContent`), t('library.book.downloadFailed', 'en'));
  assert.deepEqual(await page.eval<string[]>('window.__went'), [], 'a refused download opens a page');
  assert.equal(await page.eval<boolean>(`document.querySelector('[data-download="${versionId}"]').disabled`), false, 'the button can ask again');
});

/** Records each navigation the page starts (Chrome's Navigation API) and stops it, so the page stays to be read. */
const RECORD_NAVIGATION = `(() => { window.__went = []; navigation.addEventListener('navigate', (e) => { window.__went.push(e.destination.url); e.preventDefault(); }); })()`;

test('AC2 (round 1 M2): after a link comes back the button is free again, and a second press gets and opens a second link', { timeout: 240_000 }, async () => {
  const { app, seeded } = await theApp();
  const page = await open(`/library/books/${seeded.bookId}`);
  await page.waitFor(`Object.keys(document.querySelector('[data-download="${seeded.v1}"]') ?? {}).some((k) => k.startsWith('__reactFiber'))`, 60_000);
  await page.eval(RECORD_NAVIGATION);
  const button = `document.querySelector('[data-download="${seeded.v1}"]')`;
  await page.eval(`${button}.click()`);
  await page.waitFor('window.__went.length === 1', 30_000);
  await page.waitFor(`${button}.disabled === false`, 10_000);
  await page.eval(`${button}.click()`);
  await page.waitFor('window.__went.length === 2', 30_000);
  const went = await page.eval<string[]>('window.__went');
  for (const url of went) assert.match(new URL(url).pathname, /^\/d\/[A-Za-z0-9_-]{43}$/);
  assert.notEqual(went[0], went[1], 'each press gets a link of its own');
  assert.equal(new URL(went[0]).origin, new URL(app.url).origin);
});

test('AC4 (round 1 M1): a session that ended while the page was open is sent to sign in on a press, returning to this page', { timeout: 240_000 }, async () => {
  const { seeded } = await theApp();
  const path = `/library/books/${seeded.bookId}`;
  const page = await open(path);
  await page.waitFor(`Object.keys(document.querySelector('[data-download="${seeded.v1}"]') ?? {}).some((k) => k.startsWith('__reactFiber'))`, 60_000);
  await page.eval(RECORD_NAVIGATION);
  // The stand-in session ends: the page's next request goes as a visitor, which POST /api/library/download answers 401.
  await page.eval(`document.cookie = 'local_visitor=1; path=/'`);
  await page.eval(`document.querySelector('[data-download="${seeded.v1}"]').click()`);
  await page.waitFor('window.__went.length > 0', 30_000);
  const [went] = await page.eval<string[]>('window.__went');
  assert.deepEqual(signInFor(went), { path: '/sign-in', returnTo: path });
  assert.equal(await page.eval<number>('document.querySelectorAll("[data-download-failed]").length'), 0, 'a session gone is told as a file not got');
});

test('AC4: another user\'s book id shows the same not-found page as an unknown one, and none of the book', { timeout: 240_000 }, async () => {
  const { app, seeded } = await theApp();
  const theirs = await fetch(`${app.url}/library/books/${seeded.othersBook}`, { headers: { cookie: 'local_visitor=0' } });
  const unknown = await fetch(`${app.url}/library/books/${randomUUID()}`, { headers: { cookie: 'local_visitor=0' } });
  assert.equal(theirs.status, 404);
  assert.equal(unknown.status, 404);
  assert.doesNotMatch(await theirs.text(), /दूसरे का गुप्त विषय/);
  const shown = async (path: string) => {
    const page = await open(path);
    await page.waitFor(`document.querySelector('[data-notice]') || document.body.innerText.includes(${JSON.stringify(t('notfound.title', 'en'))})`, 60_000);
    return page.eval<string>('document.body.innerText');
  };
  const a = await shown(`/library/books/${seeded.othersBook}`);
  const b = await shown(`/library/books/${randomUUID()}`);
  assert.equal(a, b);
  assert.ok(a.includes(t('notfound.title', 'en')), a);
  assert.ok(!a.includes('दूसरे का गुप्त विषय'), a);
});

test('AC4: a visitor opening a book\'s page is sent to sign in, returning to that page, and is shown nothing of it', { timeout: 240_000 }, async () => {
  const { app, seeded } = await theApp();
  const path = `/library/books/${seeded.bookId}`;
  const out = await fetch(`${app.url}${path}`, { headers: { cookie: 'local_visitor=1' }, redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(out.status), `a visitor got ${out.status}`);
  assert.deepEqual(signInFor(out.headers.get('location') ?? ''), { path: '/sign-in', returnTo: path });
  assert.doesNotMatch(await out.text(), /टमाटर उगाना/);
});

for (const lang of ['en', 'hi'] as const) {
  test(`AC5 (${lang}): at 360 px the book page has no sideways scroll; its words are the catalogue's and its times the browser's, in ${lang}`, { timeout: 240_000 }, async () => {
    const { seeded } = await theApp();
    const page = await open(`/library/books/${seeded.bookId}`, { width: 360, acceptLanguage: lang });
    await page.waitFor(`document.querySelectorAll('[data-version]').length === 2 && document.querySelector('time[data-zone="local"]')`, 60_000);
    const m = await page.eval<{ scroll: number; width: number }>(`({ scroll: document.documentElement.scrollWidth, width: window.innerWidth })`);
    assert.equal(m.width, 360);
    assert.ok(m.scroll <= m.width, `the page is ${m.scroll} wide`);
    assert.equal(await page.eval<string>('document.documentElement.lang'), lang);
    assert.ok((await page.eval<string>('document.title')).startsWith(t('library.book.meta', lang)));
    const text = await page.eval<string>('document.body.innerText');
    assert.ok(text.includes(t('library.book.download', lang)), text);
    assert.ok(text.includes(t('library.book.version', lang, { number: 2 })), text);
    // The time as the browser's own clock and zone write it in the page's language.
    const shownTime = await page.eval<string>(`document.querySelector('[data-version="${seeded.v1}"] time').textContent`);
    const expected = await page.eval<string>(
      `new Intl.DateTimeFormat(${JSON.stringify(lang === 'hi' ? 'hi-IN' : 'en-GB')}, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(${JSON.stringify(new Date(CREATED_AT).toISOString())}))`,
    );
    assert.equal(shownTime, expected);
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text }]), []);
  });
}
