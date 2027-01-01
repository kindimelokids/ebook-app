import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Words in Latin letters that may appear on a non-English page. Small and explicit: each entry says why.
 * Digits, ₹ and punctuation are not words and need no entry.
 */
export const LATIN_ALLOWED: ReadonlyMap<string, string> = new Map([
  ['English', 'a language is named in its own words (A07 language list, the language shown): the app language itself'],
  ['QnA', 'the spec names open questions with model answers "QnA" (feature-02 AC6); the Hindi entry keeps the name in brackets'],
]);

/**
 * A name to type as it is, one run with no space: a setting with its value (`AI_LIVE=on`: a name of letters, digits or `_`, then `=`),
 * a setting's name in capitals with a `_` in it (`DATABASE_URL`), a path that starts at `/`, `./`, `../` or `~/` (`/sign-in`), or a
 * dotfile (a dot, then letters, digits or `_`, `.env.local`). A `/` or `_` inside a word (`and/or`, `either_or`), a hyphenated or
 * dotted word (`e-book`, `e.book`) and a phrase are words, and are read.
 */
export const TYPED_NAME =
  /^(?:[\p{L}_][\p{L}\p{N}_]*=\S*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+|(?:\.{1,2}|~)?\/\S*|\.[\p{L}\p{N}_]+(?:\.[\p{L}\p{N}_]+)*)$/u;

/** Whether `text` is a name to type (`TYPED_NAME`), which the "no English" check does not read as words. */
export const isTypedName = (text: string): boolean => TYPED_NAME.test(text);

/** What a visitor sees on the page, as strings: where each came from, and the text. */
export type Seen = { where: string; text: string };

/**
 * Evaluated in the page. Title, description, the text on the screen, the text in the page that no state shows yet (a hidden
 * step, a closed `<details>`, a rule of CSS that hides it at this width), the attributes a browser shows or reads out, the
 * text an `aria-describedby`, `aria-labelledby` or `aria-errormessage` points at, what an input or option holds, text inside
 * drawn pictures, the text of a `<noscript>`, and the text CSS adds with `::before` and `::after`.
 *
 * One thing is left out: a name the reader types as it is, a setting or a file (`AI_LIVE=on`, `.env.local`), which no language
 * translates. It is an element marked `translate="no"` (HTML's own mark for text not to be translated) that holds one text and
 * nothing else, shaped as `TYPED_NAME` says.
 * Its text is emptied while the page is read and put back in the same turn, before the page can draw again.
 */
export const COLLECT_SEEN = `(() => {
  const names = [...document.querySelectorAll('[translate=no]')]
    .filter((el) => el.childNodes.length === 1 && el.firstChild.nodeType === Node.TEXT_NODE && ${TYPED_NAME}.test(el.firstChild.data))
    .map((el) => [el.firstChild, el.firstChild.data]);
  for (const [node] of names) node.data = '';
  try {
    return read();
  } finally {
    for (const [node, data] of names) node.data = data;
  }
  function read() {
  const out = [];
  const add = (where, text) => { if (text && String(text).trim()) out.push({ where, text: String(text) }); };
  add('title', document.title);
  add('description', document.querySelector('meta[name=description]')?.content);
  add('text', document.body.innerText);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest('script, style, template, noscript, svg')) continue;
    const closed = el.closest('details:not([open])') && !el.closest('summary');
    if (closed || !el.checkVisibility()) add('not shown', n.textContent);
  }
  for (const el of document.querySelectorAll('noscript')) add('noscript', el.textContent.replace(/<[^>]*>/g, ' '));
  const attrs = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext', 'aria-braillelabel', 'title', 'alt', 'placeholder', 'label'];
  for (const el of document.querySelectorAll('*')) {
    for (const a of attrs) if (el.hasAttribute(a)) add(a, el.getAttribute(a));
    for (const a of ['aria-describedby', 'aria-labelledby', 'aria-errormessage']) {
      for (const id of (el.getAttribute(a) ?? '').split(/\s+/).filter(Boolean)) add(a, document.getElementById(id)?.textContent);
    }
    for (const pseudo of ['::before', '::after']) {
      const c = getComputedStyle(el, pseudo).content;
      if (c && c !== 'none' && c !== 'normal') add(pseudo, c);
    }
    if (el.tagName === 'INPUT' && !['radio', 'checkbox', 'hidden'].includes(el.type)) add('value', el.value);
    if (el.tagName === 'TEXTAREA') add('value', el.value);
    if (el.tagName === 'OPTION') add('option', el.textContent);
  }
  for (const el of document.querySelectorAll('svg text, svg title, svg desc')) add('svg', el.textContent);
  return out;
  }
})()`;

/** The words in Latin letters that the page shows, bar the allow-list: `where: word` for each, once. */
export function latinWords(seen: Seen[]): string[] {
  const found = new Set<string>();
  for (const { where, text } of seen) {
    for (const [word] of text.matchAll(/\p{Script=Latin}+/gu)) {
      if (!LATIN_ALLOWED.has(word)) found.add(`${where}: ${word}`);
    }
  }
  return [...found];
}

/** The text of each `<noscript>` in served HTML, which a browser that runs scripts does not keep in the page. */
export function noscriptText(html: string): string[] {
  return [...html.matchAll(/<noscript[^>]*>([\s\S]*?)<\/noscript>/g)].map((m) =>
    m[1]
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&quot;|&#x27;|&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&'),
  );
}

/** The widths the check reads at: a desktop window, and the phone view (parent card AC5). */
export const WIDTHS = [1280, 360] as const;

/** The files Next shows in place of a page, by name. `not-found` is reached by an unknown address, the rest by rendering. */
export const SPECIAL_NAMES = ['not-found', 'error', 'global-error', 'loading'] as const;

/** Every `not-found`, `error`, `global-error` and `loading` file under `src/app`, as a path from the root of the app. */
export function specialFiles(): { name: (typeof SPECIAL_NAMES)[number]; path: string }[] {
  const base = join(root, 'src/app');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return walk(base).flatMap((p) => {
    const name = SPECIAL_NAMES.find((n) => p.endsWith(`${sep}${n}.tsx`) || p.endsWith(`${sep}${n}.ts`));
    return name ? [{ name, path: p }] : [];
  });
}

/** Addresses no page answers: the app root when it has no page of its own, and a made-up path. */
export function unknownAddresses(): string[] {
  return [...(routes().includes('/') ? [] : ['/']), '/no-such-page'];
}

/** The pages of the app, from the filesystem: a route is a directory of `src/app` holding a `page.tsx`. */
export function routes(): string[] {
  const base = join(root, 'src/app');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return walk(p);
      return name === 'page.tsx' || name === 'page.ts' ? [dir] : [];
    });
  return walk(base)
    .map((d) => '/' + relative(base, d).split(sep).filter((seg) => !/^\(.*\)$/.test(seg)).join('/'))
    .map((r) => (r === '/.' || r === '/' ? '/' : r.replace(/\/$/, '')))
    .sort();
}

/** The orders `seedOrders` made: the ids of the signed-in local user's orders in each state, and another user's. */
export type SeededOrders = {
  running: string;
  ready: string;
  readyVersion: string;
  failed: string;
  failedCover: string;
  open: string;
  openTopic: string;
  others: string;
  othersTopic: string;
};

/** The stand-in sign-in's one user (`accounts`' local stand-in): every page a test opens signed in is this user's. */
const LOCAL_USER = 'local-test-user';

/**
 * Orders an app's database holds in each state its order page shows, written as `orders` and `generation` keep them, so a test can open
 * `/orders/<id>` (a route with a dynamic segment has no address of its own): the local user's order being made (chapters 3 of 8, pictures
 * 0 of 5), one made (its version `readyVersion`), one whose attempt failed a check of the AI judge on chapter 3, one that failed the
 * page-count check on the back cover (p6-f02-01 m2: the failure's other part), one still open (its form as entered), and another user's. Topics are Hindi, as a Hindi page shows them. `pgPort` is the app's `LOCAL_PG_PORT`.
 */
export async function seedOrders(pgPort: number): Promise<SeededOrders> {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${pgPort}/ebook` });
  await c.connect();
  const now = Date.now();
  const form = (topic: string) => ({ topic, author: 'माया राव', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: null, extras: [] });
  const accepted = async (userId: string, topic: string, job: { state: string; stage: string; chapters: [number, number]; images: [number, number]; versionId?: string; failure?: object }) => {
    const orderId = randomUUID();
    const jobId = randomUUID();
    const bookId = randomUUID();
    await c.query(
      `insert into orders_orders (order_id, user_id, state, form, topic_check, checked_topic, checked_language, checked_by, created_at, updated_at, accepted_at, made_locally, book_id, job_id)
       values ($1, $2, 'accepted', $3::jsonb, '{"refused": false}'::jsonb, $4, 'en', 'live', $5, $5, $5, true, $6, $7)`,
      [orderId, userId, JSON.stringify(form(topic)), topic, now, bookId, jobId],
    );
    await c.query(
      `insert into generation_jobs (job_id, owner, owner_ref, user_id, book_id, spec, max_attempts, late_at, end_at, started_at, state, ended_reason, version_id, finished_at)
       values ($1, 'orders', $2, $3, $4, '{}'::jsonb, 1, now() + interval '30 minutes', now() + interval '1 day', now(), $5, $6, $7, $8)`,
      [jobId, orderId, userId, bookId, job.state, job.state === 'ended' ? 'attempts-failed' : null, job.versionId ?? null, job.state === 'running' ? null : new Date(now)],
    );
    await c.query(
      `insert into generation_attempts (job_id, attempt, stage, chapters_done, chapters_total, images_done, images_total, failure) values ($1, 1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [jobId, job.stage, job.chapters[0], job.chapters[1], job.images[0], job.images[1], job.failure ? JSON.stringify(job.failure) : null],
    );
    return orderId;
  };
  try {
    const readyVersion = randomUUID();
    const seeded: SeededOrders = {
      running: await accepted(LOCAL_USER, 'मधुमक्खी पालन', { state: 'running', stage: 'chapters', chapters: [3, 8], images: [0, 5] }),
      ready: await accepted(LOCAL_USER, 'टमाटर उगाना', { state: 'succeeded', stage: 'ready', chapters: [8, 8], images: [5, 5], versionId: readyVersion }),
      readyVersion,
      failed: await accepted(LOCAL_USER, 'घर का बजट', {
        state: 'ended',
        stage: 'checking',
        chapters: [8, 8],
        images: [5, 5],
        failure: { stage: 'checking', kind: 'check', check: 'judge', partRef: { kind: 'chapter', chapter: 2 }, reason: 'the AI judge failed chapter 3: too hard' },
      }),
      failedCover: await accepted(LOCAL_USER, 'घर की सफ़ाई', {
        state: 'ended',
        stage: 'checking',
        chapters: [8, 8],
        images: [5, 5],
        failure: { stage: 'checking', kind: 'check', check: 'page-count', partRef: { kind: 'back-cover' }, reason: 'the back cover is too long' },
      }),
      open: randomUUID(),
      openTopic: 'बागवानी की शुरुआत',
      others: '',
      othersTopic: 'दूसरे का गुप्त विषय',
    };
    seeded.others = await accepted('someone-else', seeded.othersTopic, { state: 'running', stage: 'contents', chapters: [0, 0], images: [0, 0] });
    await c.query(`insert into orders_orders (order_id, user_id, form, created_at, updated_at) values ($1, $2, $3::jsonb, $4, $4)`, [
      seeded.open,
      LOCAL_USER,
      JSON.stringify(form(seeded.openTopic)),
      now,
    ]);
    return seeded;
  } finally {
    await c.end();
  }
}

/** The books `seedLibrary` made, by the order each was made for: being made (`running`, `failed`, `failedCover`), made (`ready`), another user's. */
export type SeededLibrary = { running: string; ready: string; failed: string; failedCover: string; others: string; readyPdf: string };

/**
 * The library's book of each accepted order `seedOrders` made, written as `library` keeps them, so My Library (`/library`) lists them
 * (p6-f03-15): the book of the order made holds one version, `readyVersion`, titled with its topic; every other book has none and is
 * being made (a failed order's book too, until C's `p6-f02-15` drops it). Kept apart from `seedOrders`, whose tests count no book.
 * With `blobDir`, the app's `LOCAL_BLOB_DIR`, the made version's screen PDF (`readyPdf`) is kept there too, as `library` keeps it, so its
 * local download answers the file.
 */
export async function seedLibrary(pgPort: number, orders: SeededOrders, blobDir?: string): Promise<SeededLibrary> {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${pgPort}/ebook` });
  await c.connect();
  try {
    const bookOf = async (orderId: string) => {
      const [row] = (await c.query(`select user_id, book_id, form ->> 'topic' as topic from orders_orders where order_id = $1`, [orderId])).rows;
      const profile = { type: 'course-workbook', language: { code: 'hi', script: 'Deva', direction: 'ltr' }, topic: row.topic };
      await c.query('insert into library_books (book_id, user_id, profile) values ($1, $2, $3::jsonb)', [row.book_id, row.user_id, JSON.stringify(profile)]);
      return { bookId: String(row.book_id), topic: String(row.topic), profile };
    };
    const ready = await bookOf(orders.ready);
    await c.query(
      `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at) values ($1, $2, 1, $3::jsonb, '{"passed": true}'::jsonb, 'order', null, $4)`,
      [orders.readyVersion, ready.bookId, JSON.stringify({ profile: ready.profile, cover: { title: ready.topic } }), '2026-12-23T10:00:00+05:30'],
    );
    const readyPdf = `%PDF-1.4 seeded ${orders.readyVersion}`;
    if (blobDir !== undefined) {
      const key = `${ready.bookId}/${randomUUID()}.pdf`;
      mkdirSync(join(blobDir, 'library', ready.bookId), { recursive: true });
      writeFileSync(join(blobDir, 'library', ...key.split('/')), readyPdf);
      await c.query(`insert into library_files (file_id, version_id, format, blob_key) values ($1, $2, 'screen', $3)`, [randomUUID(), orders.readyVersion, key]);
    }
    return {
      running: (await bookOf(orders.running)).bookId,
      ready: ready.bookId,
      failed: (await bookOf(orders.failed)).bookId,
      failedCover: (await bookOf(orders.failedCover)).bookId,
      others: (await bookOf(orders.others)).bookId,
      readyPdf,
    };
  } finally {
    await c.end();
  }
}
