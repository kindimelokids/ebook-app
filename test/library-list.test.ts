// p6-f08-06, written first: My Library (A11) lists every book with every version (number, time, origin in words), each linking to its
// book's page; a failed order as the order, marked refunded, with no book and no file; the empty state; and links to /terms, which says
// the books are the user's (feature-08 AC1, AC3, AC4, AC11, AC12, AC21; A7).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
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
import { LibraryShelf } from '../src/app/library/library-screen.tsx';
import { libraryOf, type RefundedOrder, type ShelfEntry } from '../src/app/library/shelf.ts';
import { formatTime } from '../src/app/library/time.ts';
import { TermsScreen } from '../src/app/terms/terms-screen.tsx';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { latinWords, seedLibrary, seedOrders, type SeededLibrary, type SeededOrders } from './helpers/rendered.ts';
import { profileOf, sampleContent } from './helpers/course-book.ts';

type Json = Record<string, any>;

const USER = 'user-f08-06';
const OTHER = 'other-f08-06';
const NOW = Date.UTC(2027, 0, 2, 9, 0, 0);

let testPg: TestPg;
let blobDir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  blobDir = mkdtempSync(join(tmpdir(), 'ebook-library-list-06-'));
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

const newBook = (userId: string, topic: string) => tx(() => library.createBook(userId, profileOf('en', { topic }) as never));
/** Version 1's content, the same for every later version, as `p6-f08-05` AC2 makes later versions (a copy of version 1, made from it). */
const contentOf = (topic: string) => {
  const c = sampleContent('en');
  c.profile = profileOf('en', { topic });
  c.cover.title = topic;
  return c as never;
};
async function keep(bookId: string, topic: string, n: number, origin: library.Origin, madeFrom: string | null, createdAt: string) {
  const kept = await library.addVersion(bookId, contentOf(topic), { screenPdf: new TextEncoder().encode(`pdf ${n}`) }, origin, madeFrom, 0, {
    originRef: { jobId: `job-${bookId}-${n}`, attempt: 1 },
    createdAt,
    checkRecord: { passed: true } as library.CheckRecord,
  });
  assert.ok('versionId' in kept, JSON.stringify(kept));
  return kept.versionId;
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
const ended = status({ state: 'ended', endedReason: 'attempts-failed' });

/** An order as `makeLocally` leaves it: accepted at `acceptedAt`, with its book and its job. */
async function accepted(userId: string, topic: string, acceptedAt: number, bookId: string) {
  const orderId = randomUUID();
  const jobId = randomUUID();
  await query(
    `insert into orders_orders (order_id, user_id, state, form, created_at, updated_at, accepted_at, made_locally, book_id, job_id)
     values ($1, $2, 'accepted', $3::jsonb, $4, $4, $4, true, $5, $6)`,
    [orderId, userId, JSON.stringify({ topic, author: 'Maya Rao', type: 'course', language: 'en', tier: 'basic', pages: '30', extras: [] }), acceptedAt, bookId, jobId],
  );
  return { orderId, bookId, jobId };
}

/** What the page reads for `userId`, as `src/app/library/page.tsx` reads it: `library.list` and `orders.listFor`, into the shelf. */
async function shelfFor(userId: string, orders: ReturnType<typeof ordersWith>) {
  return libraryOf(await library.list(userId), await orders.listFor(userId), {});
}

// ---- What the shelf holds: every version, a failed order as refunded, only the user's own --------------------------------------

test('AC2: a made book is on the shelf with every version newest first, each with its number, origin and time (ISO 8601 UTC)', async () => {
  const bookId = await newBook(USER, 'Growing herbs');
  const v1 = await keep(bookId, 'Growing herbs', 1, 'order', null, '2026-12-23T10:00:00+05:30');
  const v2 = await keep(bookId, 'Growing herbs', 2, 'edit', v1, '2026-12-24T10:00:00+05:30');
  const v3 = await keep(bookId, 'Growing herbs', 3, 'rewrite', v1, '2026-12-25T20:00:00+05:30');
  const v4 = await keep(bookId, 'Growing herbs', 4, 'fix', v1, '2026-12-26T10:00:00+05:30');
  const { entries, refunded } = await shelfFor(USER, ordersWith());
  assert.equal(entries.length, 1);
  const [entry] = entries;
  assert.ok(entry.made);
  assert.equal(entry.bookId, bookId);
  assert.equal(entry.versionId, v4, 'the newest version is still the one whose file the card offers');
  assert.deepEqual(
    entry.versions,
    [
      { versionId: v4, number: 4, origin: 'fix', madeAt: '2026-12-26T04:30:00.000Z' },
      { versionId: v3, number: 3, origin: 'rewrite', madeAt: '2026-12-25T14:30:00.000Z' },
      { versionId: v2, number: 2, origin: 'edit', madeAt: '2026-12-24T04:30:00.000Z' },
      { versionId: v1, number: 1, origin: 'order', madeAt: '2026-12-23T04:30:00.000Z' },
    ],
  );
  assert.deepEqual(refunded, []);
});

test('AC2: a book being made keeps p6-f03-15\'s entry: its order and the stage read, and no versions', () => {
  const { entries } = libraryOf(
    [{ bookId: 'b-making', title: 'Weekend sourdough', made: false, versions: [] }],
    [{ orderId: 'o-making', bookId: 'b-making', topic: 'Weekend sourdough', state: 'accepted', acceptedAt: new Date(NOW).toISOString(), endedAt: null }],
    { 'o-making': 'images' },
  );
  assert.deepEqual(entries, [{ made: false, bookId: 'b-making', title: 'Weekend sourdough', orderId: 'o-making', stage: 'images' }]);
});

test('AC3: a failed order whose unmade book was dropped is listed by its topic as refunded, with no book on the shelf', async () => {
  const kept = await newBook(USER, 'Growing herbs');
  await keep(kept, 'Growing herbs', 1, 'order', null, '2026-12-23T10:00:00+05:30');
  const delivered = await accepted(USER, 'Growing herbs', NOW - 3000, kept);
  const failedBook = await newBook(USER, 'Chess for beginners');
  const failed = await accepted(USER, 'Chess for beginners', NOW - 2000, failedBook);
  const runningBook = await newBook(USER, 'Weekend sourdough');
  const running = await accepted(USER, 'Weekend sourdough', NOW - 1000, runningBook);
  const otherFailed = await accepted(USER, 'Home budget', NOW, await newBook(USER, 'Home budget'));
  // As `p6-f02-15` AC2 (C) will: the failed order's book, never made, is dropped.
  assert.equal(await tx(() => library.dropUnmade(failedBook)), 'dropped');
  assert.equal(await tx(() => library.dropUnmade(otherFailed.bookId)), 'dropped');
  const orders = ordersWith({
    [delivered.jobId]: status({ state: 'succeeded', stage: 'ready', versionId: 'v' }),
    [failed.jobId]: ended,
    [running.jobId]: status({}),
    [otherFailed.jobId]: ended,
  });
  const { entries, refunded } = await shelfFor(USER, orders);
  // Newest first, as `orders.listFor` answers; an accepted or a delivered order is not listed as refunded.
  assert.deepEqual(refunded, [
    { orderId: otherFailed.orderId, topic: 'Home budget' },
    { orderId: failed.orderId, topic: 'Chess for beginners' },
  ] satisfies RefundedOrder[]);
  assert.deepEqual(entries.map((e) => e.bookId).sort(), [kept, runningBook].sort(), 'a dropped book is on the shelf');
});

test('AC4: user B never sees A\'s books or orders; a user with no book and no order has an empty shelf', async () => {
  const mine = await newBook(USER, 'Growing herbs');
  await keep(mine, 'Growing herbs', 1, 'order', null, '2026-12-23T10:00:00+05:30');
  await newBook(USER, 'Weekend sourdough');
  const failed = await accepted(USER, 'Chess for beginners', NOW, await newBook(USER, 'Chess for beginners'));
  const orders = ordersWith({ [failed.jobId]: ended });
  const a = await shelfFor(USER, orders);
  assert.equal(a.entries.length, 3);
  assert.equal(a.refunded.length, 1);
  assert.deepEqual(await shelfFor(OTHER, orders), { entries: [], refunded: [] });
});

// ---- The screen, drawn here in English and Hindi ---------------------------------------------------------------------------------

const MADE_AT = ['2026-12-26T04:30:00.000Z', '2026-12-24T14:30:00.000Z', '2026-12-23T04:30:00.000Z'];
const ready: ShelfEntry = {
  made: true,
  bookId: 'b-made',
  title: 'टमाटर उगाना',
  versionId: 'v-3',
  versions: [
    { versionId: 'v-3', number: 3, origin: 'fix', madeAt: MADE_AT[0] },
    { versionId: 'v-2', number: 2, origin: 'rewrite', madeAt: MADE_AT[1] },
    { versionId: 'v-1', number: 1, origin: 'order', madeAt: MADE_AT[2] },
  ],
};
const making: ShelfEntry = { made: false, bookId: 'b-making', title: 'मधुमक्खी पालन', orderId: 'o-making', stage: 'chapters' };
const chess: RefundedOrder = { orderId: 'o-failed', topic: 'शतरंज सीखें' };
const shelf = (entries: ShelfEntry[], refunded: RefundedOrder[], lang: Lang = 'en') => renderToStaticMarkup(createElement(LibraryShelf, { lang, entries, refunded }));
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
/** The element that carries `attr` (e.g. `data-version="v-1"`), whole: from its tag to its matching close, counting nested tags of its name. */
function elementOf(html: string, attr: string): string {
  const at = html.indexOf(attr);
  if (at < 0) return '';
  const start = html.lastIndexOf('<', at);
  const name = /^<([a-z0-9]+)/.exec(html.slice(start))![1];
  const re = new RegExp(`<${name}[\\s>]|</${name}>`, 'g');
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index + m[0].length);
  }
  return html.slice(start);
}

for (const lang of ['en', 'hi'] as const) {
  test(`AC2 (${lang}): each version of a made book shows its number, its origin in words and its time, newest first, each linking to the book's page`, () => {
    const html = shelf([ready], [], lang);
    const card = elementOf(html, 'data-book="b-made"');
    const rows = [...card.matchAll(/data-listed-version="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(rows, ['v-3', 'v-2', 'v-1'], 'versions newest first');
    const words = { 'v-3': 'library.book.origin.fix', 'v-2': 'library.book.origin.rewrite', 'v-1': 'library.book.origin.order' } as const;
    (ready as Extract<ShelfEntry, { made: true }>).versions!.forEach((v, i) => {
      const row = elementOf(card, `data-listed-version="${v.versionId}"`);
      assert.match(row, /^<a [^>]*href="\/library\/books\/b-made"/, `version ${v.number} links to its book's page: ${row}`);
      const text = textOf(row);
      assert.ok(text.includes(t('library.book.version', lang, { number: v.number })), text);
      assert.ok(text.includes(t(words[v.versionId as keyof typeof words], lang)), text);
      assert.ok(text.includes(formatTime(MADE_AT[i], lang, 'UTC')), `${text} has no ${formatTime(MADE_AT[i], lang, 'UTC')}`);
      assert.match(row, new RegExp(`<time[^>]*datetime="${MADE_AT[i]}"`, 'i'));
    });
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text: textOf(card) }]), []);
  });

  test(`AC3 (${lang}): a refunded order is listed by its topic, marked refunded, linking to its order's page, with no file and no book`, () => {
    const html = shelf([making, ready], [chess], lang);
    const card = elementOf(html, 'data-order="o-failed"');
    assert.ok(card, html);
    const text = textOf(card);
    assert.ok(text.includes('शतरंज सीखें'), text);
    assert.ok(text.includes(t('library.refunded.mark', lang)), text);
    assert.ok(text.includes(t('library.refunded.line', lang)), text);
    assert.ok(text.includes(t('library.refunded.nothing', lang)), text);
    assert.deepEqual([...card.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), ['/orders/o-failed']);
    assert.ok(textOf(elementOf(card, 'href="/orders/o-failed"')).includes(t('library.refunded.see', lang)));
    assert.doesNotMatch(card, /data-book=|screen\.pdf|\/library\/books\/|data-download/);
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text }]), []);
  });

  test(`AC4 (${lang}): with no book and no order, the empty state offers to start a book and shows no balance; a refunded order alone is not empty`, () => {
    const html = shelf([], [], lang);
    assert.match(html, /data-library="empty"/);
    assert.match(html, new RegExp(`<a class="btn" href="/new">[\\s\\S]*${t('library.empty.start', lang)}</a>`));
    assert.doesNotMatch(textOf(html), /\d/, 'the empty state shows a number: a balance');
    const onlyRefunded = shelf([], [chess], lang);
    assert.doesNotMatch(onlyRefunded, /data-library="empty"/);
    assert.match(onlyRefunded, /data-order="o-failed"/);
  });

  test(`AC5 (${lang}): My Library links to the terms, full or empty`, () => {
    for (const html of [shelf([making, ready], [chess], lang), shelf([], [], lang)]) {
      const link = /<a [^>]*href="\/terms"[^>]*>([\s\S]*?)<\/a>/.exec(html);
      assert.ok(link, html);
      assert.equal(textOf(link[1]).trim(), t('library.terms.link', lang));
    }
  });

  test(`AC5 (${lang}): /terms says the books are the user's, to sell, print and publish anywhere, in the catalogue's words`, () => {
    const html = renderToStaticMarkup(createElement(TermsScreen, { lang }));
    const text = textOf(html);
    assert.ok(text.includes(t('terms.title', lang)), text);
    assert.ok(text.includes(t('terms.own', lang)), text);
    assert.match(html, /href="\/library"/);
    if (lang === 'hi') assert.deepEqual(latinWords([{ where: 'text', text }]), []);
  });
}

test('AC5: the terms\' words say the user owns the books and may sell, print and publish them anywhere (R21)', () => {
  const own = t('terms.own', 'en');
  for (const word of ['yours', 'sell', 'print', 'publish', 'anywhere']) assert.ok(own.includes(word), `${word}: ${own}`);
  const hi = t('terms.own', 'hi');
  for (const word of ['आपकी', 'बेच', 'छाप', 'प्रकाशित', 'कहीं भी']) assert.ok(hi.includes(word), `${word}: ${hi}`);
});

test('AC3: refunded orders come before the books, in the order given', () => {
  const html = shelf([making, ready], [chess, { orderId: 'o-2', topic: 'Home budget' }]);
  const at = (s: string) => html.indexOf(s);
  assert.ok(at('data-order="o-failed"') >= 0 && at('data-order="o-failed"') < at('data-order="o-2"'));
  assert.ok(at('data-order="o-2"') < at('data-book="b-making"'));
});

// ---- The page, in the app as `npm run dev` runs it -------------------------------------------------------------------------------

let app: Server | null = null;
let chrome: Browser | null = null;
let seeded: SeededOrders;
let books: SeededLibrary;
let laterVersions: string[] = [];
let appBlobs: string | null = null;
/**
 * The app with `seedOrders`' and `seedLibrary`'s orders and books; the made book gets versions 2 (an edit) and 3 (a rewrite), copies of
 * version 1, and the failed order's unmade book is dropped, as C's refund will.
 */
async function theApp(): Promise<{ app: Server; chrome: Browser }> {
  if (!app) {
    appBlobs = mkdtempSync(join(tmpdir(), 'ebook-library-list-app-'));
    app = await startApp({ APP_MODE: 'local', LOCAL_BLOB_DIR: appBlobs });
    seeded = await seedOrders(app.pgPort);
    books = await seedLibrary(app.pgPort, seeded, appBlobs);
    const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${app.pgPort}/ebook` });
    await c.connect();
    try {
      for (const [n, origin, at] of [[2, 'edit', '2026-12-24T10:00:00+05:30'], [3, 'rewrite', '2026-12-25T10:00:00+05:30']] as const) {
        const versionId = randomUUID();
        await c.query(
          `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at)
           select $1, book_id, $2, content, check_record, $3, version_id, $4 from library_versions where version_id = $5`,
          [versionId, n, origin, at, seeded.readyVersion],
        );
        laterVersions.unshift(versionId);
      }
      await c.query('delete from library_books where book_id = $1', [books.failed]);
    } finally {
      await c.end();
    }
  }
  chrome ??= await launchChrome();
  return { app, chrome };
}
after(async () => {
  await chrome?.close();
  await app?.stop();
  if (appBlobs) rmSync(appBlobs, { recursive: true, force: true });
});

async function open(path: string, o: { acceptLanguage?: string; width?: number } = {}): Promise<Page> {
  const { app, chrome } = await theApp();
  const page = await chrome.page({ width: o.width ?? 1280, acceptLanguage: o.acceptLanguage ?? 'en', cookies: [{ name: 'local_visitor', value: '0', url: app.url }] });
  await page.open(`${app.url}${path}`);
  await page.waitFor(`document.readyState === 'complete'`);
  return page;
}
const signInFor = (location: string) => {
  const url = new URL(location, 'http://app.invalid');
  return { path: url.pathname, returnTo: url.searchParams.get('returnTo') };
};

test('AC2, AC3: signed in, My Library lists the made book\'s three versions linking to its page, and each failed order as refunded', { timeout: 240_000 }, async () => {
  const page = await open('/library');
  await page.waitFor(`document.querySelector('[data-book]')`, 30_000);
  const rows = await page.eval<{ id: string; href: string }[]>(
    `[...document.querySelectorAll('[data-book="${books.ready}"] [data-listed-version]')].map((e) => ({ id: e.dataset.listedVersion, href: e.getAttribute('href') }))`,
  );
  assert.deepEqual(rows, [...laterVersions, seeded.readyVersion].map((id) => ({ id, href: `/library/books/${books.ready}` })));
  for (const orderId of [seeded.failed, seeded.failedCover]) {
    const text = await page.eval<string>(`document.querySelector('[data-order="${orderId}"]')?.innerText ?? ''`);
    assert.ok(text.includes(t('library.refunded.mark', 'en')), text);
    assert.equal(await page.eval<string | null>(`document.querySelector('[data-order="${orderId}"] a')?.getAttribute('href') ?? null`), `/orders/${orderId}`);
  }
  assert.equal(await page.eval<boolean>(`!!document.querySelector('[data-book="${books.failed}"]')`), false, 'the dropped book is listed');
  const body = await page.eval<string>('document.body.innerText');
  assert.equal(body.includes(seeded.othersTopic), false, 'another user\'s order is listed');
  assert.equal(body.includes(seeded.openTopic), false, 'an open order is listed');
  await page.eval(`document.querySelector('[data-listed-version="${laterVersions[0]}"]').click()`);
  await page.waitFor(`location.pathname === ${JSON.stringify(`/library/books/${books.ready}`)} && document.querySelectorAll('[data-version]').length === 3`, 60_000);
});

test('AC4: a visitor opening /library or /terms is sent to sign in, returning there, and is shown nothing of them', { timeout: 240_000 }, async () => {
  const { app } = await theApp();
  for (const path of ['/library', '/terms']) {
    const out = await fetch(`${app.url}${path}`, { headers: { cookie: 'local_visitor=1' }, redirect: 'manual' });
    // Next's `redirect()` answers 307, the same temporary redirect the surface map writes as 302 (as `p6-f03-15`'s and `p6-f08-05`'s tests read it).
    assert.ok([302, 303, 307, 308].includes(out.status), `${path}: a visitor got ${out.status}`);
    assert.deepEqual(signInFor(out.headers.get('location') ?? ''), { path: '/sign-in', returnTo: path });
    const body = await out.text();
    assert.doesNotMatch(body, /टमाटर उगाना|शतरंज/);
    assert.equal(body.includes(t('terms.own', 'en')), false);
  }
});

for (const lang of ['en', 'hi'] as const) {
  test(`AC5 (${lang}): at 360 px My Library and /terms have no sideways scroll; the terms are reached from My Library, in ${lang}`, { timeout: 240_000 }, async () => {
    const page = await open('/library', { width: 360, acceptLanguage: lang });
    await page.waitFor(`document.querySelector('[data-order]') && document.querySelector('[data-listed-version]')`, 30_000);
    const m = await page.eval<{ scroll: number; width: number }>(`({ scroll: document.documentElement.scrollWidth, width: window.innerWidth })`);
    assert.equal(m.width, 360);
    assert.ok(m.scroll <= m.width, `My Library is ${m.scroll} wide`);
    assert.equal(await page.eval<string>('document.documentElement.lang'), lang);
    await page.eval(`document.querySelector('a[href="/terms"]').click()`);
    await page.waitFor(`location.pathname === '/terms' && document.querySelector('[data-terms]')`, 60_000);
    const terms = await page.eval<{ scroll: number; width: number; text: string; title: string }>(
      `({ scroll: document.documentElement.scrollWidth, width: window.innerWidth, text: document.body.innerText, title: document.title })`,
    );
    assert.ok(terms.scroll <= terms.width, `/terms is ${terms.scroll} wide`);
    assert.ok(terms.text.includes(t('terms.own', lang)), terms.text);
    assert.ok(terms.title.startsWith(t('terms.meta', lang)), terms.title);
  });
}
