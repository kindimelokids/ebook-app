// Shared by the f03 generation suite (p6-f03-08). Test-first: `generation` does not exist when this is written, so it is loaded by its
// public index and every test fails with a message that names the behaviour it asks for, never a bare import error.
//
// Real: `db`, `jobs` (pg-boss on a throwaway Postgres 17), `library` and `blob-store` (a temp folder), and `validator.freeChecks`.
// Fake: the writer, the images, the layout, the renderer and the judge, which `generation` is handed (module map §Allowed calls,
// row `generation`). No network, no key, no `.env.local`. What the map leaves open is in VERIFY.md §Settled interfaces, and each such
// choice sits in ONE place below: `createGeneration` (loadGeneration), `startJob`, `onEvent` and the `Script` hooks.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import * as db from '../../src/modules/db/index.ts';
import * as blobs from '../../src/modules/blob-store/index.ts';
import * as library from '../../src/modules/library/index.ts';
import * as validator from '../../src/modules/validator/index.ts';
import { WriterError } from '../../src/modules/writer/index.ts';
import { createJobs, type Jobs } from '../../src/modules/jobs/index.ts';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from '../../test/helpers/course-book.ts';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls until `fn` is truthy; the failure says what was awaited. */
export async function eventually<T>(what: string, fn: () => Promise<T> | T, timeoutMs = 20_000, everyMs = 50): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`timed out after ${timeoutMs} ms waiting for: ${what}`);
    await sleep(everyMs);
  }
}

export type Deferred = { promise: Promise<void>; release: () => void };
export function deferred(): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}

/** A seeded generator (mulberry32), so a failing random run can be replayed from its seed. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let counter = 0;
/** The render fake gets no cost reference, so each book's order carries its own topic and the fake finds the book by it. */
const bookOfTopic = new Map<string, string>();
const lastAttempt = new Map<string, { jobId: string; attempt: number }>();
const uniqueProfile = (lang: 'en' | 'hi'): any => {
  const p = profileOf(lang) as any;
  return { ...p, topic: `${p.topic} (${Date.now().toString(36)}${(counter++).toString(36)})` };
};
export const uid = (p = 'x') => `${p}-${Date.now().toString(36)}-${(counter++).toString(36)}`;

// ---------------------------------------------------------------------------------------------------------------
// The injected clock: the time `generation` stamps on its events (`at`). It follows real time and a test moves it forward by
// whole steps (a fake that "takes 10 minutes" calls `advance`). The two timers are not on it: they are delayed entries on the
// database's clock (ADR 0002 §Queues), so a case that needs a timer to fire sets its deadline a few seconds from the database's clock.
export type Clock = { now: () => number; advance: (ms: number) => void; reset: () => void };
export function makeClock(): Clock {
  let offset = 0;
  return { now: () => Date.now() + offset, advance: (ms) => void (offset += ms), reset: () => void (offset = 0) };
}

/** The timers' scale in this suite: the card's "30 minutes" mark is `LATE_MS` and its "24 hours" mark is `END_MS`, from the database's clock. */
export const LATE_MS = 2500;
export const END_MS = 7000;
export const MINUTE = 60_000;

// ---------------------------------------------------------------------------------------------------------------
// Loading `generation`, naming what is missing

const GENERATION = 'generation/index.ts';
async function loadGeneration(behaviour: string): Promise<Record<string, any>> {
  if (!existsSync(new URL(`../../src/modules/${GENERATION}`, import.meta.url))) {
    assert.fail(`${behaviour}: the module generation is not built (src/modules/${GENERATION} does not exist); p6-f03-11 and p6-f03-12 make this pass`);
  }
  const mod = (await import(`../../src/modules/${GENERATION}`)) as Record<string, any>;
  for (const name of ['setup', 'createGeneration']) {
    assert.equal(typeof mod[name], 'function', `${behaviour}: generation does not export ${name}(...) (p6-f03-11, p6-f03-12)`);
  }
  return mod;
}

// ---------------------------------------------------------------------------------------------------------------
// The fakes and the script a test writes for them

export type Step = 'outline' | 'part' | 'image' | 'render' | 'free' | 'judge';
export type Call = { step: Step; bookId: string; jobId: string; attempt: number; n: number; openTx: number; partRef?: any; placeRef?: string; feedback?: unknown; marks?: Record<string, { standIn: boolean }>; report?: { passed: boolean; failures: { partRef: any; check: string }[] } };
export type Hook = (c: Call) => void | Promise<void>;
export type Verdict = { fail?: number[]; unavailable?: boolean } | undefined;

export type Script = {
  hooks: Hook[];
  /** pages the render fake reports, given the order's N; default N */
  pages?: (c: { bookId: string; jobId: string; attempt: number; n: number; ordered: number }) => number;
  /** the judge's verdict on call n of an attempt; default: every chapter passes */
  judge?: (c: { bookId: string; jobId: string; attempt: number; n: number }) => Verdict;
  /** the fixed boxes the render reports as overflowing, on its call n of an attempt; default none */
  overflows?: (c: { bookId: string; jobId: string; attempt: number; n: number }) => { partRef: unknown; neededPt: number; boxPt: number }[];
  /** what `images.make` answers for a place (call n of that place in the attempt): `fail` is `{ok: false, failure}`, `no-asset` an answer whose asset id is empty; default a made stand-in */
  image?: (c: { bookId: string; jobId: string; attempt: number; placeRef: string; n: number }) => 'fail' | 'no-asset' | undefined;
  /** held while the screen PDF is being put in the library (the save's file step) */
  beforePut?: () => Promise<void>;
};

/** A typed failure of the writer: the attempt fails (`generation` retries by the caller's policy). */
export const typedFailure = () => new WriterError('failed', 'test: the writer failed');

export type Ev = { name: 'JobLate' | 'JobSucceeded' | 'JobEnded'; e: any; seenAt: number };
const SHAPES: Record<Ev['name'], string[]> = {
  JobLate: ['attempt', 'jobId', 'lateAt', 'owner', 'ownerRef'],
  JobSucceeded: ['at', 'attempt', 'bookId', 'jobId', 'owner', 'ownerRef', 'versionId'],
  JobEnded: ['at', 'attempts', 'jobId', 'owner', 'ownerRef', 'reason'],
};

/** The caller's policy (D2, coordinator 2026-12-30): `Date` objects, as `orders` computes them from its injected clock. */
export type Policy = { maxAttempts: number; lateAt: Date; endAt: Date };
export type Job = { jobId: string; bookId: string; orderId: string; userId: string; policy: Policy; spec: Record<string, any> };

export type World = {
  gen: any;
  jobs: Jobs;
  url: string;
  clock: Clock;
  script: Script;
  calls: Call[];
  events: Ev[];
  shapeProblems: string[];
  puts: { openTx: number }[];
  blobDir: string;
  retryDelaySeconds: number | undefined;
  /** Forgets the previous test's script, calls and events; waits until no attempt or event is in flight. */
  reset: () => Promise<void>;
  stop: () => Promise<void>;
};

const CHAPTERS = 3;
export const IMAGES = 5; // the tier's count T; with 3 chapters m = max(5, 1 + 3) = 5 pictures
export const CHAPTER_CAP = 7;
/** The order's author name every job carries (`jobSpec.author`, plan §Generation interface; `p6-f03-17` AC1); `startJob`'s `author` overrides it. */
export const AUTHOR = 'Meera Iyer';

/** A connection of its own, outside `db`: `application_name` lets the open-transaction count leave the test's own lock holders out. */
export async function openProbe(url: string, applicationName = 'f03-probe'): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: url, application_name: applicationName });
  await c.connect();
  return c;
}

export type WorldOptions = { retryDelaySecondsForTests?: number };

/**
 * Builds the world; a build that fails part-way (a `generation` that exists but lacks a call) lets go of what it had opened, the
 * test Postgres and the connections, so the file's tests fail on that message instead of the file never ending.
 */
async function build(behaviour: string, o: WorldOptions): Promise<World> {
  const undo: (() => unknown)[] = [];
  try {
    return await buildWorld(behaviour, o, undo);
  } catch (e) {
    for (const step of undo.reverse()) await Promise.resolve().then(step).catch(() => {});
    throw e;
  }
}

async function buildWorld(behaviour: string, o: WorldOptions, undo: (() => unknown)[]): Promise<World> {
  const mod = await loadGeneration(behaviour);
  const testPg = await startTestPg();
  undo.push(() => testPg.stop());
  db.connect(testPg.url);
  undo.push(() => db.close());
  const probe = await openProbe(testPg.url);
  undo.push(() => probe.end());
  const blobDir = mkdtempSync(join(tmpdir(), 'ebook-f03gen-'));
  undo.push(() => rmSync(blobDir, { recursive: true, force: true }));
  const inner = blobs.localFolder(blobDir);
  const puts: World['puts'] = [];
  blobs.close();
  undo.push(() => blobs.close());
  blobs.connect({ ...inner, async put(prefix, key, bytes, options) { puts.push({ openTx: await openTxCount(probe) }); await w.script.beforePut?.(); return inner.put(prefix, key, bytes, options); } });
  await library.setup();
  await validator.setup();
  await mod.setup();

  const clock = makeClock();
  const w = { script: { hooks: [] } as Script, calls: [] as Call[], events: [] as Ev[], shapeProblems: [] as string[], puts } as unknown as World;
  const seen = new Map<string, number>();
  const last: { ref: { bookId: string; jobId: string; attempt: number } } = { ref: { bookId: '', jobId: '', attempt: 0 } };

  const enter = async (step: Step, ref: any, extra: Partial<Call> = {}): Promise<Call> => {
    const key = `${ref.jobId}:${ref.attempt}:${step}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    last.ref = { bookId: ref.bookId, jobId: ref.jobId, attempt: ref.attempt };
    lastAttempt.set(ref.bookId, { jobId: ref.jobId, attempt: ref.attempt });
    const call: Call = { step, bookId: ref.bookId, jobId: ref.jobId, attempt: ref.attempt, n, openTx: await openTxCount(probe), ...extra };
    w.calls.push(call);
    for (const hook of w.script.hooks) await hook(call);
    return call;
  };

  const writer = {
    async outline(spec: any) {
      await enter('outline', spec.costRef);
      return outlineAnswer(spec.profile.language.code, CHAPTERS);
    },
    async writePart(spec: any, ref: any, feedback?: unknown) {
      await enter('part', spec.costRef, { partRef: ref, feedback });
      const lang = spec.profile.language.code;
      const part = ref.kind === 'back-cover' ? backCoverAnswer(lang) : chapterAnswer(lang, ref.chapter);
      return { part, words: 500 };
    },
  };
  const images = {
    // As master's `images` answers (src/modules/images/types.ts): `{ok: true, assetId, bytes, standIn}` or `{ok: false, failure}`; it never throws for a picture it cannot make.
    async styleGuide(bookId: string, presetId?: string | null) { return { guideId: `guide-${bookId}`, bookId, presetId: presetId ?? 'preset-test', model: 'placeholder' }; },
    async make(_guide: unknown, request: any, costRef: any) {
      const key = `${costRef.jobId}:${costRef.attempt}:${request.placeRef}`;
      const placeN = (seen.get(key) ?? 0) + 1;
      seen.set(key, placeN);
      await enter('image', costRef, { placeRef: request.placeRef });
      const what = w.script.image?.({ bookId: costRef.bookId, jobId: costRef.jobId, attempt: costRef.attempt, placeRef: request.placeRef, n: placeN });
      if (what === 'fail') return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: 'test: the picture could not be made' } };
      return { ok: true, assetId: what === 'no-asset' ? '' : `asset-${costRef.bookId}-${request.placeRef}-${costRef.attempt}`, bytes: Uint8Array.of(1, 2, 3, 4), standIn: true };
    },
  };
  const layout = {
    imagePlaces: (_type: string, _format: string) => [
      { placeRef: 'cover', widthPx: 1800, heightPx: 2400 },
      { placeRef: 'chapter-opener', widthPx: 1800, heightPx: 900 },
      { placeRef: 'section-figure', widthPx: 1200, heightPx: 900 },
    ],
    compose: (content: unknown, format: string) => ({ content, format }),
  };
  // The renderer's bytes are not a PDF, so `template` is `not-checked` (plans/feature-04-validator.md Risk 12), never failed.
  const render = async (content: any, _format: string) => {
    const bookId = bookOfTopic.get(content?.profile?.topic) ?? last.ref.bookId;
    const ref = { bookId, ...(lastAttempt.get(bookId) ?? last.ref) };
    const c = await enter('render', ref);
    const ordered = content?.profile?.pagesOrdered ?? 24;
    const pages = w.script.pages ? w.script.pages({ bookId: ref.bookId, jobId: ref.jobId, attempt: ref.attempt, n: c.n, ordered }) : ordered;
    return { bytes: new TextEncoder().encode(`not a pdf: ${ref.jobId}/${ref.attempt}/${c.n}`), pages, overflows: w.script.overflows?.({ bookId: ref.bookId, jobId: ref.jobId, attempt: ref.attempt, n: c.n }) ?? [] };
  };
  // `validator` is what master's `createValidator` returns, `{judge}`; `freeChecks` is the plain function, a dependency of its own (A16, D4).
  const freeChecks = async (content: any, pageCounts: any, overflows: any, ctx: any) => {
    const c = await enter('free', ctx?.costRef ?? last.ref);
    const report = await validator.freeChecks(content, pageCounts, overflows, ctx);
    c.report = report;
    return report;
  };
  const judged = {
    judge: async (content: any, parts: any, costRef: any, marks?: Record<string, { standIn: boolean }>) => {
      const c = await enter('judge', costRef, { marks });
      const verdict = w.script.judge?.({ bookId: costRef.bookId, jobId: costRef.jobId, attempt: costRef.attempt, n: c.n });
      if (verdict?.unavailable) return { passed: false, unavailable: true, reason: 'the judge is not available (test)', chapters: [], images: [] };
      const chapters = (content?.body?.chapters ?? []).map((_: unknown, i: number) => i);
      const wanted = (parts ?? []).filter((p: any) => p?.kind === 'chapter').map((p: any) => p.chapter);
      const list = wanted.length ? wanted : chapters;
      const fail = new Set(verdict?.fail ?? []);
      return {
        passed: fail.size === 0,
        chapters: list.map((i: number) => ({
          partRef: { kind: 'chapter', chapter: i },
          scores: fail.has(i) ? { simplicity: 3, accuracy: 5, repetition: 5, topicFit: 5 } : { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5 },
          kinds: [],
          passed: !fail.has(i),
          reason: fail.has(i) ? `REASON-${costRef.attempt}-${i}-${c.n}` : '',
        })),
        images: [],
      };
    },
  };

  const jobs = createJobs({ now: clock.now, role: 'worker', pollingIntervalSeconds: 0.5, ...(o.retryDelaySecondsForTests ? { retryDelaySecondsForTests: o.retryDelaySecondsForTests } : {}) });
  undo.push(() => jobs.stop());
  // The one call this suite assumes that the map does not give (VERIFY.md §Settled interfaces, 1): `createGeneration` takes `now`, the
  // `jobs` instance, the instances `generation` calls that are not plain functions and `freeChecks`, the plain function (D4). `db`, `library`, `blob-store`, `metering` and `book-model` are
  // the modules' own functions, joined to the caller's `db.tx` as A12 says.
  const gen = await mod.createGeneration({ now: clock.now, jobs, writer, images, layout, render, validator: judged, freeChecks });
  for (const fn of ['start', 'stop', 'status', 'on']) assert.equal(typeof gen[fn], 'function', `generation does not export ${fn}(...) (p6-f03-11, p6-f03-12; module map row generation, A19)`);
  const onEvent = (name: Ev['name']) =>
    gen.on(name, async (e: any) => {
      const want = SHAPES[name];
      const got = Object.keys(e ?? {}).sort();
      if (JSON.stringify(got) !== JSON.stringify(want)) w.shapeProblems.push(`${name} carries [${got.join(', ')}], plan §Generation interface says [${want.join(', ')}]`);
      w.events.push({ name, e, seenAt: Date.now() });
    });
  for (const name of Object.keys(SHAPES) as Ev['name'][]) onEvent(name);
  await jobs.start(); // after every handler is registered (A19)

  Object.assign(w, {
    gen, jobs, url: testPg.url, clock, blobDir, retryDelaySeconds: o.retryDelaySecondsForTests,
    reset: async () => {
      await quiesce(w);
      w.script = { hooks: [] };
      w.calls.length = 0;
      w.events.length = 0;
      w.shapeProblems.length = 0;
      w.puts.length = 0;
      seen.clear();
      clock.reset();
    },
    stop: async () => {
      await jobs.stop();
      await probe.end().catch(() => {});
      await db.close();
      blobs.close();
      await testPg.stop();
      rmSync(blobDir, { recursive: true, force: true });
    },
  });
  return w;
}

/** Memoises a world per file; each test names the behaviour it asks for, so a missing module fails with that name. */
export function lazyWorld(o: WorldOptions = {}): { get: (behaviour: string) => Promise<World>; close: () => Promise<void> } {
  let p: Promise<World> | null = null;
  return {
    get: async (behaviour) => {
      await loadGeneration(behaviour);
      p ??= build(behaviour, o);
      const w = await p;
      await w.reset();
      return w;
    },
    close: async () => {
      if (p) await (await p.catch(() => null))?.stop();
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Observing the database

const query = db.query;
export const dbNow = async (): Promise<number> => Number((await query(`select (extract(epoch from clock_timestamp()) * 1000)::float8 as ms`))[0].ms);
const openTxCount = async (probe: pg.Client): Promise<number> =>
  Number((await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%' and application_name <> 'f03-probe-lock'`)).rows[0].n);

/** Waits until nothing is running, retrying or due on the generation queues and the events have been handled. */
export async function quiesce(w: Pick<World, 'jobs'>, quietMs = 800, timeoutMs = 40_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let quietSince = 0;
  for (;;) {
    const open = Number((await query(
      `select count(*)::int as n from pgboss.job where name like 'generation.%' and (state = 'active' or (state in ('created','retry') and start_after <= now() + interval '3 seconds'))`,
    ))[0].n);
    const giveups = Number((await query(`select count(*)::int as n from pgboss.job where name = 'jobs.giveup' and state <> 'completed'`))[0].n);
    if (open === 0 && giveups === 0) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= quietMs) return;
    } else quietSince = 0;
    if (Date.now() > end) assert.fail(`the generation queues did not go quiet within ${timeoutMs} ms`);
    await sleep(100);
  }
}

export async function versionsOf(bookId: string): Promise<{ version_id: string; number: number; origin_job: string; origin_attempt: number }[]> {
  return (await query('select version_id, number, origin_job, origin_attempt from library_versions where book_id = $1 order by number', [bookId])) as never;
}

export const filesIn = (dir: string): number => {
  let n = 0;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    n += statSync(p).isDirectory() ? filesIn(p) : 1;
  }
  return n;
};

/** Every event key `generation` published for a job (the three public ones), from `jobs`' key table (never deleted), in the order of their times. Its own queue keys are its own. */
export async function keysOf(jobId: string): Promise<{ key: string; at: number }[]> {
  const rows = await query(`select key, at from jobs_keys where key = any($1::text[]) order by at, key`, [['late', 'succeeded', 'ended'].map((k) => `generation:${jobId}:${k}`)]);
  return rows.map((r) => ({ key: String(r.key), at: Number(r.at) }));
}

// ---------------------------------------------------------------------------------------------------------------
// Policies and jobs

export async function nearPolicy(o: { lateMs?: number; endMs?: number; maxAttempts?: number } = {}): Promise<Policy> {
  const now = await dbNow();
  const lateMs = o.lateMs ?? LATE_MS;
  const endMs = o.endMs ?? END_MS;
  assert.ok(lateMs < endMs, `the suite's own policy has lateAt (+${lateMs} ms) at or after endAt (+${endMs} ms): start refuses that`);
  return { maxAttempts: o.maxAttempts ?? 4, lateAt: new Date(now + lateMs), endAt: new Date(now + endMs) };
}
/** The product's policy: 4 attempts, late at +30 minutes, ended at +24 hours, so no timer fires during a test. */
export async function farPolicy(maxAttempts = 4): Promise<Policy> {
  const now = await dbNow();
  return { maxAttempts, lateAt: new Date(now + 30 * MINUTE), endAt: new Date(now + 24 * 60 * MINUTE) };
}

export const makeBook = async (lang: 'en' | 'hi' = 'en', userId = uid('user')): Promise<{ bookId: string; userId: string; profile: any }> => {
  const profile = uniqueProfile(lang);
  const bookId = await db.tx(() => library.createBook(userId, profile as never));
  bookOfTopic.set(profile.topic, bookId);
  return { bookId, userId, profile };
};

/**
 * What `orders` does on accepting an order (f02-14 AC2): one `db.tx` makes the book and calls `start(jobSpec, policy)`; a caller that already
 * made the book (so a hook can name it) passes it. `rollback` throws after `start`, so the transaction does not commit.
 */
export async function startJob(
  w: Pick<World, 'gen'>,
  o: { policy?: Policy; lang?: 'en' | 'hi'; book?: { bookId: string; userId: string; profile: any }; rollback?: boolean; imageCount?: number; chapterCap?: number; author?: string } = {},
): Promise<Job> {
  const policy = o.policy ?? (await farPolicy());
  const orderId = uid('order');
  const userId = o.book?.userId ?? uid('user');
  const profile = o.book?.profile ?? uniqueProfile(o.lang ?? 'en');
  let bookId = o.book?.bookId ?? '';
  let spec: Record<string, any> = {};
  const jobId = await db.tx(async () => {
    if (!bookId) bookId = await library.createBook(userId, profile as never);
    bookOfTopic.set(profile.topic, bookId);
    spec = { owner: 'orders', ownerRef: orderId, userId, bookId, profile, imageCount: o.imageCount ?? IMAGES, chapterCap: o.chapterCap ?? CHAPTER_CAP, presetId: 'preset-test', author: o.author ?? AUTHOR };
    const id = await w.gen.start(spec, policy);
    if (o.rollback) throw new Error('the caller rolls back');
    return id as string;
  });
  assert.equal(typeof jobId, 'string', 'generation.start must answer the job id');
  return { jobId, bookId, orderId, userId, policy, spec };
}

export const eventsOf = (w: Pick<World, 'events'>, jobId: string, name?: Ev['name']): Ev[] => w.events.filter((x) => x.e?.jobId === jobId && (!name || x.name === name));
export const callsOf = (w: Pick<World, 'calls'>, j: { jobId: string }, step?: Step, attempt?: number): Call[] =>
  w.calls.filter((c) => c.jobId === j.jobId && (!step || c.step === step) && (attempt === undefined || c.attempt === attempt));
export const attemptsSeen = (w: Pick<World, 'calls'>, j: { jobId: string }): number[] => [...new Set(callsOf(w, j).map((c) => c.attempt))].sort((a, b) => a - b);

/** Waits for the job's event of that name; fails naming it. */
export const waitEvent = (w: World, jobId: string, name: Ev['name'], timeoutMs = 30_000): Promise<Ev> =>
  eventually(`${name} for job ${jobId}`, () => eventsOf(w, jobId, name)[0], timeoutMs);

/** A call that matches `where`, when it first happens. */
export const waitCall = (w: World, what: string, where: (c: Call) => boolean, timeoutMs = 30_000): Promise<Call> =>
  eventually(what, () => w.calls.find(where), timeoutMs);

/** A hook that holds every call of `step` for this book until the returned gate opens. `when` narrows it further. */
export function holdAt(w: World, step: Step, bookId: string, when: (c: Call) => boolean = () => true): Deferred {
  const gate = deferred();
  w.script.hooks.push(async (c) => {
    if (c.step === step && c.bookId === bookId && when(c)) await gate.promise;
  });
  return gate;
}

// ---------------------------------------------------------------------------------------------------------------
// The invariants every scenario ends with (VERIFY.md §Invariants)

/**
 * Waits for the job to go quiet, then asserts what holds for every job: exactly one of `JobSucceeded` and `JobEnded` (as events and as
 * published keys); `JobLate` at most once and never after either; at most `maxAttempts` attempts; every event of exactly the plan's
 * fields; a version only for a succeeded job, and its file only with it; `status` agreeing with the event. Returns the outcome.
 */
export async function assertInvariants(w: World, j: Job, expected?: 'succeeded' | 'ended', label = ''): Promise<'succeeded' | 'ended'> {
  await quiesce(w);
  const at = `${label} job ${j.jobId}`;
  assert.deepEqual(w.shapeProblems, [], `${at}: an event does not carry exactly the fields of plan §Generation interface`);
  const succ = eventsOf(w, j.jobId, 'JobSucceeded');
  const ended = eventsOf(w, j.jobId, 'JobEnded');
  const late = eventsOf(w, j.jobId, 'JobLate');
  const keys = (await keysOf(j.jobId)).map((k) => k.key);
  assert.equal(succ.length + ended.length, 1, `${at}: exactly one of JobSucceeded and JobEnded is expected, got ${succ.length} and ${ended.length}`);
  assert.equal(keys.filter((k) => /:(succeeded|ended)$/.test(k)).length, 1, `${at}: exactly one of the keys generation:<jobId>:succeeded and :ended is published, got ${keys.join(', ')}`);
  assert.ok(late.length <= 1, `${at}: JobLate was delivered ${late.length} times`);
  assert.ok(keys.filter((k) => k.endsWith(':late')).length <= 1, `${at}: JobLate was published more than once`);
  if (late.length) {
    const all = await keysOf(j.jobId);
    const lateAt = all.find((k) => k.key.endsWith(':late'))!.at;
    const outcomeAt = all.find((k) => /:(succeeded|ended)$/.test(k.key))!.at;
    assert.ok(lateAt <= outcomeAt, `${at}: JobLate was published after the job's outcome`);
  }
  const attempts = attemptsSeen(w, j);
  assert.ok(attempts.length === 0 || attempts[attempts.length - 1] <= j.policy.maxAttempts, `${at}: an attempt past maxAttempts ${j.policy.maxAttempts} ran (${attempts.join(', ')})`);
  const versions = await versionsOf(j.bookId);
  const st = await w.gen.status(j.jobId);
  assertStatusShape(st, `${at}: status`);
  const outcome = succ.length ? 'succeeded' : 'ended';
  assert.equal(st.state, outcome, `${at}: status says ${st.state}, the event says ${outcome}`);
  if (outcome === 'succeeded') {
    assert.equal(versions.length, 1, `${at}: a succeeded job keeps exactly one version, found ${versions.length}`);
    assert.equal(succ[0].e.versionId, versions[0].version_id, `${at}: JobSucceeded names another version than the one kept`);
    assert.equal(succ[0].e.bookId, j.bookId);
    assert.equal(st.versionId, versions[0].version_id);
    assert.equal(versions[0].origin_job, j.jobId);
    assert.equal(versions[0].origin_attempt, succ[0].e.attempt, `${at}: the version's originRef attempt is not the event's`);
  } else {
    assert.equal(versions.length, 0, `${at}: an ended job keeps no version, found ${versions.length}`);
    assert.equal(st.endedReason, ended[0].e.reason);
    assert.ok(!('versionId' in st) || st.versionId === undefined, `${at}: an ended job has no versionId`);
  }
  assert.equal(filesIn(w.blobDir), await totalVersions(), `${at}: a stored file belongs to no version, or a version has none`);
  if (expected) assert.equal(outcome, expected, `${at}: expected ${expected}, got ${outcome}`);
  return outcome;
}

const totalVersions = async (): Promise<number> => Number((await query('select count(*)::int as n from library_versions'))[0].n);

const STAGES = ['contents', 'chapters', 'images', 'checking', 'files', 'ready'];
/** The output contract of `status(jobId)`: exactly the plan's keys (the optional two only when they apply). */
export function assertStatusShape(st: any, label: string): void {
  assert.ok(st && typeof st === 'object', `${label} must be an object, got ${JSON.stringify(st)}`);
  const allowed = new Set(['state', 'attempt', 'maxAttempts', 'stage', 'chapters', 'images', 'late', 'endedReason', 'versionId']);
  const required = ['state', 'attempt', 'maxAttempts', 'stage', 'chapters', 'images', 'late'];
  for (const k of required) assert.ok(k in st, `${label} has no ${k}: ${JSON.stringify(st)}`);
  for (const k of Object.keys(st)) assert.ok(allowed.has(k), `${label} carries ${k}, which the plan does not list`);
  assert.ok(['running', 'succeeded', 'ended'].includes(st.state), `${label}.state is ${st.state}`);
  assert.ok(STAGES.includes(st.stage), `${label}.stage is ${st.stage}`);
  assert.ok(Number.isInteger(st.attempt) && st.attempt >= 1, `${label}.attempt`);
  assert.ok(Number.isInteger(st.maxAttempts) && st.maxAttempts >= 1);
  for (const c of ['chapters', 'images']) {
    assert.deepEqual(Object.keys(st[c]).sort(), ['done', 'total'], `${label}.${c} is {done, total}`);
    assert.ok(Number.isInteger(st[c].done) && Number.isInteger(st[c].total) && st[c].done >= 0 && st[c].done <= st[c].total, `${label}.${c} counts: ${JSON.stringify(st[c])}`);
  }
  assert.equal(typeof st.late, 'boolean');
  if (st.state === 'succeeded') assert.equal(typeof st.versionId, 'string', `${label}: a succeeded job names its version`);
  if (st.state !== 'succeeded') assert.ok(!('versionId' in st) || st.versionId === undefined, `${label}: only a succeeded job has a versionId`);
  if (st.state === 'ended') assert.ok(['attempts-failed', 'deadline', 'stopped'].includes(st.endedReason), `${label}.endedReason is ${st.endedReason}`);
  if (st.state !== 'ended') assert.ok(!('endedReason' in st) || st.endedReason === undefined, `${label}: only an ended job has an endedReason`);
}

/** The shape of each event, for a test that reads one: asserted for every event the world sees by `assertInvariants`. */
export const SHAPE_OF = SHAPES;

// ---------------------------------------------------------------------------------------------------------------
// Locks, faults and the monitor's retry

/** Holds the book's row lock (the one `addVersion`'s locked step and `seal` take, map rule 6) until released. */
export async function holdBookLock(w: Pick<World, 'url'>, bookId: string): Promise<{ release: () => Promise<void> }> {
  const c = await openProbe(w.url, 'f03-probe-lock');
  await c.query('begin');
  await c.query('select 1 from library_books where book_id = $1 for update', [bookId]);
  return { release: async () => { await c.query('commit'); await c.end(); } };
}

/** Holds the row lock of every job (`generation_jobs`, the map's table) until released: an outcome waits behind it. */
export async function holdJobLocks(w: Pick<World, 'url'>): Promise<{ release: () => Promise<void> }> {
  const c = await openProbe(w.url, 'f03-probe-lock');
  await c.query('begin');
  await c.query('select * from generation_jobs for update');
  return { release: async () => { await c.query('commit'); await c.end(); } };
}

/** How many lock requests are waiting right now. */
export const lockWaiters = async (): Promise<number> => Number((await query(`select count(*)::int as n from pg_locks where not granted and locktype <> 'advisory'`))[0].n);
export const waitForLockWaiters = (n: number, what: string, timeoutMs = 20_000) => eventually(`${n} lock requests waiting: ${what}`, async () => (await lockWaiters()) >= n, timeoutMs, 25);

/** The same transition pg-boss makes when a heartbeat lapses (the Mac slept): the active row becomes a `retry` row with the same id. */
export async function forceRetry(jobRowId: string, delaySeconds = 0): Promise<void> {
  await query(
    `with d as (delete from pgboss.job where id = $1 and state = 'active' returning *)
     insert into pgboss.job
     select (jsonb_populate_record(null::pgboss.job, to_jsonb(d) || jsonb_build_object(
       'state', 'retry', 'retry_count', d.retry_count + 1,
       'start_after', now() + make_interval(secs => $2::int), 'started_on', null, 'heartbeat_on', null))).* from d`,
    [jobRowId, delaySeconds],
  );
}
export const activeAttemptRow = async (): Promise<string | undefined> => (await query(`select id from pgboss.job where name = 'generation.attempts' and state = 'active' order by created_on limit 1`))[0]?.id as string | undefined;

/** A fault: every insert into `pgboss.job` for the events queue is refused until the returned function removes it. Publishing then fails. */
export async function refuseEvents(): Promise<() => Promise<void>> {
  const id = `f03fault_${Date.now().toString(36)}_${(counter++).toString(36)}`;
  await query(`create function ${id}() returns trigger language plpgsql as $$ begin if new.name = 'generation.events' then raise exception 'test fault: an event cannot be published'; end if; return new; end $$`);
  await query(`create trigger ${id} before insert on pgboss.job for each row execute function ${id}()`);
  return async () => {
    await query(`drop trigger ${id} on pgboss.job`);
    await query(`drop function ${id}()`);
  };
}

// ---------------------------------------------------------------------------------------------------------------
// ADR 0002 §Queues, the two rows of `generation`, as pg-boss reads them back
const TEN_YEARS = 315_360_000;
export const ADR_GENERATION_QUEUES: Record<string, { limit: number; delay: number; backoff: boolean; cap?: number; retention: number; expire: number; deadLetter: string }> = {
  'generation.attempts': { limit: 2, delay: 0, backoff: false, retention: TEN_YEARS, expire: 3600, deadLetter: 'jobs.giveup' },
  'generation.events': { limit: 5000, delay: 60, backoff: true, cap: 540, retention: TEN_YEARS, expire: 900, deadLetter: 'jobs.giveup' },
};
export async function assertGenerationQueues(): Promise<void> {
  const rows = await query('select * from pgboss.queue');
  const byName = new Map(rows.map((r) => [String(r.name), r]));
  const bad: string[] = [];
  for (const [name, want] of Object.entries(ADR_GENERATION_QUEUES)) {
    const got = byName.get(name);
    if (!got) { bad.push(`queue ${name} was not created`); continue; }
    const eq = (field: string, a: unknown, b: unknown) => { if (a !== b) bad.push(`${name}.${field}: ${String(a)}, ADR 0002 says ${String(b)}`); };
    eq('retry_limit', got.retry_limit, want.limit);
    eq('retry_delay', got.retry_delay, want.delay);
    eq('retry_backoff', got.retry_backoff, want.backoff);
    if (want.cap !== undefined) eq('retry_delay_max', got.retry_delay_max, want.cap);
    eq('retention_seconds', got.retention_seconds, want.retention);
    eq('expire_seconds', got.expire_seconds, want.expire);
    eq('heartbeat_seconds', got.heartbeat_seconds, 10);
    eq('deletion_seconds', got.deletion_seconds, 0);
    eq('dead_letter', got.dead_letter ?? null, want.deadLetter);
  }
  assert.deepEqual(bad, []);
}

export { db, library, blobs };
export type { TestPg };
