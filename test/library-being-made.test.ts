// p6-f03-15 AC1, AC2, AC5, written first: My Library (A11) lists a book being made, linking to its order's page, and a made one by its title, ready.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement, use } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { connect, close, migrate, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import * as generationModule from '../src/modules/generation/index.ts';
import { createOrders, setup as setupOrders } from '../src/modules/orders/index.ts';
import { t, type Lang } from '../src/modules/languages/index.ts';
import { LibraryLoading, LibraryPageView, LibraryShelf } from '../src/app/library/library-screen.tsx';
import { shelfOf, type ShelfEntry } from '../src/app/library/shelf.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { latinWords, seedLibrary, seedOrders, type SeededLibrary, type SeededOrders } from './helpers/rendered.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

type Json = Record<string, any>;

const USER = 'user-1';
const OTHER = 'user-2';
const NOW = Date.UTC(2026, 11, 31, 9, 0, 0);

/**
 * The f08 plan's §Library interface: "Times are ISO 8601 UTC strings". A time of rows 6 and 7 is one, to the second or to the
 * millisecond, ending in `Z` (p6-f03-15.f1: the format is asserted, not one producer's exact text).
 */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isIsoUtc = (value: unknown): value is string => typeof value === 'string' && ISO_UTC.test(value) && !Number.isNaN(Date.parse(value));

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-library-list-'));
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

// ---- library.list: the user's books, a book being made by its topic, a made one by its title ---------------------------------------

const newBook = (userId: string, topic: string) => tx(() => library.createBook(userId, profileOf('en', { topic }) as never));
/** A version's content: the book's own profile (`addVersion` keeps one profile for every version), under a cover title. */
const content = (topic: string, title: string) => {
  const c = sampleContent('en');
  c.profile = profileOf('en', { topic });
  c.cover.title = title;
  return c as never;
};
const keep = (bookId: string, topic: string, title: string, attempt = 1, origin: library.Origin = 'order', createdAt = CREATED_AT) =>
  library.addVersion(bookId, content(topic, title), { screenPdf: new TextEncoder().encode('pdf') }, origin, null, 0, {
    originRef: { jobId: `job-${bookId}`, attempt },
    createdAt,
    checkRecord: { passed: true },
  });

/** `addVersion` puts the file in `blob-store`: a local folder here, removed when the run ends. */
function folderStore() {
  blobs.close();
  blobs.connect(blobs.localFolder(blobDir));
}

test('AC1: library.list answers a book being made by its topic, not made and with no version; a made one by its title, made, versions newest first', async () => {
  folderStore();
  const making = await newBook(USER, 'Weekend sourdough');
  const made = await newBook(USER, 'Growing herbs');
  assert.ok('versionId' in (await keep(made, 'Growing herbs', 'Growing herbs on a windowsill')));
  const second = await keep(made, 'Growing herbs', 'Growing herbs on a windowsill, again', 2);
  assert.ok('versionId' in second);

  const listed = await library.list(USER);
  assert.deepEqual(listed.map((b) => b.bookId), [made, making], 'newest book first');
  const [ready, beingMade] = listed;
  assert.deepEqual(beingMade, { bookId: making, title: 'Weekend sourdough', made: false, versions: [] });
  assert.equal(ready.made, true);
  assert.equal(ready.title, 'Growing herbs on a windowsill, again', 'a made book shows the title of its newest version');
  assert.deepEqual(
    ready.versions.map((v) => [v.number, v.origin]),
    [
      [2, 'order'],
      [1, 'order'],
    ],
  );
  // `madeAt` is the version's time (the maker's `createdAt`, at +05:30) as an ISO 8601 UTC string (f08 plan §Library interface row 7).
  for (const v of ready.versions) {
    assert.ok(isIsoUtc(v.madeAt), `madeAt is ${v.madeAt}`);
    assert.equal(Date.parse(v.madeAt), Date.parse(CREATED_AT));
  }
  assert.equal(ready.versions[0].versionId, second.versionId);
});

test('p6-f03-15.f1 round 1 Medium 1: a version made in the afternoon UTC is listed at its 24-hour UTC time, not 12 hours off', async () => {
  folderStore();
  const book = await newBook(USER, 'Evening bread');
  // 20:00 at +05:30 is 14:30 UTC: a 12-hour clock would write it as 02:30.
  assert.ok('versionId' in (await keep(book, 'Evening bread', 'Evening bread', 1, 'order', '2026-12-23T20:00:00+05:30')));
  const [listed] = await library.list(USER);
  assert.deepEqual(listed.versions.map((v) => v.madeAt), ['2026-12-23T14:30:00.000Z']);
});

test('AC1: library.list answers only that user\'s books; a user with none gets an empty list', async () => {
  await newBook(USER, 'Mine');
  await newBook(OTHER, 'Not mine');
  assert.deepEqual((await library.list(USER)).map((b) => b.title), ['Mine']);
  assert.deepEqual((await library.list(OTHER)).map((b) => b.title), ['Not mine']);
  assert.deepEqual(await library.list('nobody'), []);
});

test('AC1: library.list keeps newest first however the ids sort: the order books were made in, read with no clock', async () => {
  const ids: string[] = [];
  for (const topic of ['One', 'Two', 'Three', 'Four', 'Five']) ids.push(await newBook(USER, topic));
  assert.deepEqual((await library.list(USER)).map((b) => b.title), ['Five', 'Four', 'Three', 'Two', 'One']);
});

test('AC1 (round 1): books kept before made_order existed are numbered in the order they were kept, and a book made after them is listed first', async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  const before = mkdtempSync(join(tmpdir(), 'ebook-library-001-003-'));
  try {
    const migrations = join(import.meta.dirname, '../src/modules/library/migrations');
    for (const file of ['001-library.sql', '002-stray-files.sql', '003-stray-files-user.sql']) copyFileSync(join(migrations, file), join(before, file));
    await migrate('library', before);
  } finally {
    rmSync(before, { recursive: true, force: true });
  }
  for (const [bookId, topic] of [['c-old', 'Old one'], ['a-old', 'Old two'], ['b-old', 'Old three']]) {
    await query('insert into library_books (book_id, user_id, profile) values ($1, $2, $3::jsonb)', [bookId, USER, JSON.stringify({ topic })]);
  }
  await library.setup();
  assert.deepEqual(
    (await query('select book_id, made_order::int as n from library_books order by made_order')).map((r) => [r.book_id, r.n]),
    [['c-old', 1], ['a-old', 2], ['b-old', 3]],
  );
  await newBook(USER, 'New one');
  assert.deepEqual((await library.list(USER)).map((b) => b.title), ['New one', 'Old three', 'Old two', 'Old one']);
});

// ---- orders.listFor: the user's accepted orders, each with its book --------------------------------------------------------------

const status = (o: Json): generationModule.JobStatus =>
  ({ state: 'running', attempt: 1, maxAttempts: 1, stage: 'chapters', chapters: { done: 3, total: 8 }, images: { done: 0, total: 5 }, late: false, ...o }) as generationModule.JobStatus;

/** `orders` as the web builds it, with a `generation` whose `status` answers what the test set for each job. */
function ordersWith(statuses: Record<string, generationModule.JobStatus>) {
  const generation = {
    start: async (): Promise<string> => {
      throw new Error('no order is started in this test');
    },
    status: async (jobId: string) => statuses[jobId] ?? null,
  };
  return createOrders({ now: () => NOW, catalog: { tier: async () => ({ refused: 'none' }) }, accounts: {}, library, generation });
}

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

test('p6-f03-15.f1 AC1, AC5: a time of the library interface is an ISO 8601 UTC string: a number, a local offset or a date alone is not', () => {
  for (const ok of ['2026-12-31T08:59:58.000Z', '2026-12-31T08:59:58Z', new Date(NOW).toISOString()]) assert.ok(isIsoUtc(ok), ok);
  for (const bad of [NOW, String(NOW), '2026-12-23T10:00:00+05:30', '2026-12-31', '2026-12-31 08:59:58Z', 'not a time', null]) assert.ok(!isIsoUtc(bad), String(bad));
});

test('AC1: orders.listFor answers the user\'s accepted orders, newest first, each with its book, topic and state; an open one and another user\'s are not listed', async () => {
  const first = await accepted(USER, 'Chess', NOW - 2000);
  const second = await accepted(USER, 'Sourdough', NOW - 1000);
  const third = await accepted(USER, 'Herbs', NOW);
  await accepted(OTHER, 'Someone else\'s', NOW + 1000);
  await query(`insert into orders_orders (order_id, user_id, form, created_at, updated_at) values ('open-1', $1, '{"topic": "Still open"}'::jsonb, $2, $2)`, [USER, NOW]);
  const orders = ordersWith({
    [first.jobId]: status({ state: 'ended', endedReason: 'attempts-failed' }),
    [second.jobId]: status({}),
    [third.jobId]: status({ state: 'succeeded', stage: 'ready', versionId: 'v-1' }),
  });

  // The map's row-6 shape (f08 plan §Library interface row 6), its times ISO 8601 UTC strings: `endedAt` is null until the order ends.
  // Only the running order's is fixed here; an ended order's end time is `p6-f08-05`'s to fill (nothing records one yet), so it is
  // held to the field's type alone: null or an ISO 8601 UTC string.
  const listed = await orders.listFor(USER);
  for (const o of listed) assert.deepEqual(Object.keys(o).sort(), ['acceptedAt', 'bookId', 'endedAt', 'orderId', 'state', 'topic']);
  for (const o of listed) assert.ok(isIsoUtc(o.acceptedAt), `acceptedAt is ${o.acceptedAt}`);
  for (const o of listed) assert.ok(o.endedAt === null || isIsoUtc(o.endedAt), `endedAt is ${o.endedAt}`);
  assert.deepEqual(
    listed.map(({ endedAt, acceptedAt, ...o }) => ({ ...o, acceptedAt: Date.parse(acceptedAt) })),
    [
      { orderId: third.orderId, bookId: third.bookId, topic: 'Herbs', state: 'delivered', acceptedAt: NOW },
      { orderId: second.orderId, bookId: second.bookId, topic: 'Sourdough', state: 'accepted', acceptedAt: NOW - 1000 },
      { orderId: first.orderId, bookId: first.bookId, topic: 'Chess', state: 'failed', acceptedAt: NOW - 2000 },
    ],
  );
  assert.equal(listed[1].endedAt, null, 'a running order has not ended');
  assert.deepEqual(await orders.listFor('nobody'), []);
});

// ---- The shelf: what the page lists, from library.list and orders.listFor -----------------------------------------------------

test('AC1: the shelf lists every book in library.list\'s order: one being made with its order and stage, a made one with its newest version', () => {
  const entries = shelfOf(
    [
      { bookId: 'b-made', title: 'Growing herbs', made: true, versions: [{ versionId: 'v-2', number: 2, origin: 'edit', madeAt: '2026-12-23T04:30:00.000Z' }, { versionId: 'v-1', number: 1, origin: 'order', madeAt: '2026-12-23T04:30:00.000Z' }] },
      { bookId: 'b-making', title: 'Weekend sourdough', made: false, versions: [] },
    ],
    [
      { orderId: 'o-making', bookId: 'b-making', topic: 'Weekend sourdough', state: 'accepted', acceptedAt: new Date(NOW).toISOString(), endedAt: null },
      { orderId: 'o-made', bookId: 'b-made', topic: 'Growing herbs', state: 'delivered', acceptedAt: new Date(NOW - 1).toISOString(), endedAt: null },
    ],
    { 'o-making': 'images' },
  );
  assert.deepEqual(entries, [
    { made: true, bookId: 'b-made', title: 'Growing herbs', versionId: 'v-2' },
    { made: false, bookId: 'b-making', title: 'Weekend sourdough', orderId: 'o-making', stage: 'images' },
  ]);
});

test('AC1: a book being made that no order of the user names is still listed, with no link; one with no stage read yet is at the start', () => {
  assert.deepEqual(shelfOf([{ bookId: 'b-1', title: 'Lost', made: false, versions: [] }], [], {}), [{ made: false, bookId: 'b-1', title: 'Lost', orderId: null, stage: null }]);
});

// ---- The screen, drawn here in English and Hindi ---------------------------------------------------------------------------------

const making: ShelfEntry = { made: false, bookId: 'b-making', title: 'मधुमक्खी पालन', orderId: 'o-making', stage: 'chapters' };
const ready: ShelfEntry = { made: true, bookId: 'b-made', title: 'टमाटर उगाना', versionId: 'v-ready' };
const shelf = (entries: ShelfEntry[], lang: Lang = 'en') => renderToStaticMarkup(createElement(LibraryShelf, { lang, entries }));
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
/**
 * One book's card in the shelf's HTML: from the element that carries its `data-book` to the next card's, or to the end. It reads no
 * closing tag, so a card whose controls are links or buttons, in any order, is found whole (p6-f03-15.f1, round 2 Medium 3).
 */
const entryOf = (html: string, bookId: string) => {
  const at = html.indexOf(`data-book="${bookId}"`);
  if (at < 0) return '';
  const next = html.indexOf('data-book="', at + 1);
  return html.slice(html.lastIndexOf('<', at), next < 0 ? html.length : html.lastIndexOf('<', next));
};

test('p6-f03-15.f1 AC4: a card is found whole by its data-book, whatever its last control', () => {
  const card = (id: string, controls: string) => `<div class="card" data-book="${id}" data-made="true"><div class="book"><div class="grow"><h3>T ${id}</h3>${controls}</div></div></div>`;
  const html = `<div class="stack">${card('b-1', '<a href="/x">Open</a><button type="button">Download</button>')}${card('b-2', '<button>Get</button>')}</div>`;
  assert.match(entryOf(html, 'b-1'), /^<div class="card" data-book="b-1"[\s\S]*T b-1[\s\S]*<button type="button">Download<\/button>/);
  assert.doesNotMatch(entryOf(html, 'b-1'), /b-2/);
  assert.match(entryOf(html, 'b-2'), /T b-2[\s\S]*<button>Get<\/button>/);
  assert.equal(entryOf(html, 'b-3'), '');
});

for (const lang of ['en', 'hi'] as const) {
  test(`AC1, AC5 (${lang}): a book being made says so, with a link to its order's page; a made one shows its title, ready, with its file`, () => {
    const html = shelf([making, ready], lang);
    const first = entryOf(html, 'b-making');
    assert.match(first, /data-made="false"/);
    assert.ok(textOf(first).includes(t('library.making.cover', lang)), first);
    assert.ok(textOf(first).includes(t('library.making.line', lang)), first);
    assert.ok(textOf(first).includes('मधुमक्खी पालन'), first);
    assert.match(first, /<a class="btn sec sm" href="\/orders\/o-making"[^>]*>[\s\S]*<\/a>/);
    assert.ok(textOf(/<a[\s\S]*<\/a>/.exec(first)?.[0] ?? '').includes(t('library.making.watch', lang)));
    assert.doesNotMatch(first, /screen\.pdf/, 'a book being made offers a file');

    const second = entryOf(html, 'b-made');
    assert.match(second, /data-made="true"/);
    assert.ok(textOf(second).includes('टमाटर उगाना'), second);
    assert.ok(textOf(second).includes(t('library.ready.line', lang)), second);
    assert.ok(textOf(second).includes(t('library.ready.cover', lang)), second);
    // p6-f08-04.m1: the Download control asks for the 15-minute link of the newest version; milestone A's local route is gone.
    assert.match(second, /<button[^>]*data-download="v-ready"[^>]*>/);
    assert.doesNotMatch(second, /screen\.pdf/, 'a made book links to the retired local route');
    assert.ok(textOf(second).includes(t('order.ready.download', lang)));
    assert.doesNotMatch(second, /\/orders\//, 'a made book links to its order rather than its file');
    assert.ok(html.indexOf('data-book="b-making"') < html.indexOf('data-book="b-made"'), 'the shelf keeps the order it is given');
  });

  test(`AC5 (${lang}): the shelf's words are the catalogue's: the title, the button to a new book, and none in English on a Hindi page`, () => {
    const html = shelf([making, ready], lang);
    assert.ok(textOf(html).includes(t('library.title', lang)));
    assert.match(html, new RegExp(`<a class="btn" href="/new">[\\s\\S]*${t('nav.newBook', lang)}</a>`));
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text: textOf(html) }]), []);
  });

  test(`AC5 (${lang}): with no book, the shelf says it is empty and offers to start one`, () => {
    const html = shelf([], lang);
    assert.ok(textOf(html).includes(t('library.empty.title', lang)));
    assert.ok(textOf(html).includes(t('library.empty.body', lang)));
    assert.match(html, new RegExp(`<a class="btn" href="/new">[\\s\\S]*${t('library.empty.start', lang)}</a>`));
    assert.doesNotMatch(html, /data-book=/);
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text: textOf(html) }]), []);
  });

  test(`AC5 (${lang}): while the list loads, the title and three cards drawn empty, and no book or file`, () => {
    const html = renderToStaticMarkup(createElement(LibraryLoading, { lang }));
    assert.ok(textOf(html).includes(t('library.title', lang)));
    assert.equal(html.match(/class="skel tall"/g)?.length, 3);
    assert.doesNotMatch(html, /data-book=|href=/);
  });
}

test('AC5 (round 1): the page draws the loading cards while the shelf is still read, inside its frame', () => {
  const never = new Promise<never>(() => {});
  function Waiting(): never {
    return use(never);
  }
  const html = renderToStaticMarkup(createElement(LibraryPageView, { lang: 'en', shelf: createElement(Waiting) }));
  assert.equal(html.match(/class="skel tall"/g)?.length, 3, html);
  assert.match(html, /aria-current="page"[^>]*>[\s\S]*?My Library/);
  assert.doesNotMatch(html, /data-book=/);
});

test('AC1: the bar of a book being made fills with the stage it is at; a book with no link draws no link', () => {
  const at = (stage: Extract<ShelfEntry, { made: false }>['stage']) => /--p:\s*(\d+)/.exec(shelf([{ ...making, stage }]))?.[1];
  assert.equal(at(null), '0');
  assert.equal(at('contents'), '0');
  assert.ok(Number(at('chapters')) > 0 && Number(at('chapters')) < Number(at('files')));
  assert.equal(at('ready'), '100');
  const lost = shelf([{ ...making, orderId: null }]);
  assert.doesNotMatch(lost, /href="\/orders\//);
  assert.ok(textOf(lost).includes(t('library.making.line', 'en')));
});

// ---- The page, in the app as `npm run dev` runs it -------------------------------------------------------------------------------

let app: Server | null = null;
let chrome: Browser | null = null;
let seeded: SeededOrders;
let books: SeededLibrary;
/** The app's `LOCAL_BLOB_DIR`, where `seedLibrary` keeps the made book's file. */
let appBlobs: string | null = null;
async function theApp(): Promise<{ app: Server; chrome: Browser }> {
  if (!app) {
    appBlobs = mkdtempSync(join(tmpdir(), 'ebook-library-app-blobs-'));
    app = await startApp({ APP_MODE: 'local', LOCAL_BLOB_DIR: appBlobs });
    seeded = await seedOrders(app.pgPort);
    books = await seedLibrary(app.pgPort, seeded, appBlobs);
  }
  chrome ??= await launchChrome();
  return { app, chrome };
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
const entryText = (page: Page, bookId: string) => page.eval<string>(`document.querySelector('[data-book="${bookId}"]')?.innerText ?? ''`);
const linkOf = (page: Page, bookId: string) => page.eval<string | null>(`document.querySelector('[data-book="${bookId}"] a')?.getAttribute('href') ?? null`);

test('AC1: signed in, My Library shows the book being made with a link to its order\'s page, and the made one by its title, ready', { timeout: 240_000 }, async () => {
  const page = await open('/library');
  await page.waitFor(`document.querySelector('[data-book]')`, 30_000);
  const makingText = await entryText(page, books.running);
  assert.ok(makingText.includes(t('library.making.line', 'en')), makingText);
  assert.ok(makingText.includes('मधुमक्खी पालन'), makingText);
  assert.equal(await linkOf(page, books.running), `/orders/${seeded.running}`);
  const readyText = await entryText(page, books.ready);
  assert.ok(readyText.includes('टमाटर उगाना') && readyText.includes(t('library.ready.line', 'en')), readyText);
  // p6-f08-04.m1: the Download control names the newest version, whose 15-minute link (`POST /api/library/download`) is opened here.
  const download = await page.eval<string | null>(`document.querySelector('[data-book="${books.ready}"] button[data-download]')?.getAttribute('data-download') ?? null`);
  assert.equal(download, seeded.readyVersion);
  const { app } = await theApp();
  const asked = await fetch(`${app.url}/api/library/download`, {
    method: 'POST',
    headers: { cookie: 'local_visitor=0', 'content-type': 'application/json' },
    body: JSON.stringify({ versionId: download, format: 'screen' }),
  });
  assert.equal(asked.status, 200);
  const { link } = (await asked.json()) as { link: string };
  assert.match(link, /^\/d\/[A-Za-z0-9_-]{43}$/);
  const file = await fetch(`${app.url}${link}`, { headers: { cookie: 'local_visitor=0' } });
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.equal(new TextDecoder().decode(await file.arrayBuffer()), books.readyPdf);
  // The bar of each book being made is at its order's stage: the running order writes chapters (1 of 5 stages done), the failed one checks.
  const barOf = (bookId: string) => page.eval<string>(`document.querySelector('[data-book="${bookId}"] .bar i').style.getPropertyValue('--p')`);
  assert.equal(await barOf(books.running), '20');
  assert.equal(await barOf(books.failed), '60');
  assert.equal(await page.eval<boolean>(`document.body.innerText.includes(${JSON.stringify(seeded.othersTopic)})`), false, 'another user\'s book is listed');
  assert.equal(await page.eval<string>(`document.querySelector('nav [aria-current=page]')?.getAttribute('href') ?? ''`), '/library');
});

/** Where a redirect to sign in goes, read decoded: `/sign-in?returnTo=/library` and `/sign-in?returnTo=%2Flibrary` are the same answer. */
const signInFor = (location: string) => {
  const url = new URL(location, 'http://app.invalid');
  return { path: url.pathname, returnTo: url.searchParams.get('returnTo') };
};

test('p6-f03-15.f1 AC3: the sign-in redirect is read decoded: the literal and the encoded returnTo both pass, another path or name does not', () => {
  for (const ok of ['/sign-in?returnTo=/library', '/sign-in?returnTo=%2Flibrary', 'http://127.0.0.1:3000/sign-in?returnTo=%2Flibrary']) {
    assert.deepEqual(signInFor(ok), { path: '/sign-in', returnTo: '/library' }, ok);
  }
  for (const bad of ['/sign-in?next=%2Flibrary', '/sign-in?returnTo=%2Fnew', '/login?returnTo=/library']) {
    assert.notDeepEqual(signInFor(bad), { path: '/sign-in', returnTo: '/library' }, bad);
  }
});

test('AC2: signed out and in again, My Library still lists the running order as being made, and its link shows the stage reached', { timeout: 240_000 }, async () => {
  const { app } = await theApp();
  const out = await fetch(`${app.url}/library`, { headers: { cookie: 'local_visitor=1' }, redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(out.status), `a visitor got ${out.status}`);
  assert.deepEqual(signInFor(out.headers.get('location') ?? ''), { path: '/sign-in', returnTo: '/library' });
  assert.doesNotMatch(await out.text(), /मधुमक्खी पालन/, 'the signed-out page shows the book');

  const page = await open('/library');
  await page.waitFor(`document.querySelector('[data-book]')`, 30_000);
  assert.ok((await entryText(page, books.running)).includes(t('library.making.line', 'en')));
  const href = (await linkOf(page, books.running)) as string;
  assert.equal(href, `/orders/${seeded.running}`);
  await page.eval(`document.querySelector('[data-book="${books.running}"] a').click()`);
  await page.waitFor(`location.pathname === ${JSON.stringify(href)} && document.querySelector('[data-stages]')`, 30_000);
  assert.equal(await page.eval<string>(`document.querySelector('[data-stage=chapters]').dataset.mark`), 'now');
  assert.ok((await page.eval<string>(`document.querySelector('[data-stage=chapters]').innerText`)).includes(t('order.count', 'en', { done: 3, total: 8 })));
});

for (const lang of ['en', 'hi'] as const) {
  test(`AC5 (${lang}): at 360 px My Library has no sideways scroll, and its words are the catalogue's`, { timeout: 240_000 }, async () => {
    const page = await open('/library', { width: 360, acceptLanguage: lang });
    await page.waitFor(`document.querySelector('[data-book]')`, 30_000);
    const m = await page.eval<{ scroll: number; width: number }>(`({ scroll: document.documentElement.scrollWidth, width: window.innerWidth })`);
    assert.equal(m.width, 360);
    assert.ok(m.scroll <= m.width, `the page is ${m.scroll} wide`);
    assert.equal(await page.eval<string>('document.documentElement.lang'), lang);
    assert.ok((await page.eval<string>('document.title')).startsWith(t('library.title', lang)));
    assert.ok((await entryText(page, books.running)).includes(t('library.making.watch', lang)));
  });
}
