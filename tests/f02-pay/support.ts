// Shared by the f02 pay suite (p6-f02-04). It loads each module under test by its public index and fails with a
// message that names the missing behaviour (never a bare import error) while the module does not exist.
// The contract it assumes is module-map.md (rows jobs, billing, catalog, orders; A16-A21) and VERIFY.md §Output
// contract. Only the fake payment provider is used: no key, no network, no real money.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appRoot = fileURLToPath(new URL('../..', import.meta.url));

export type Money = { minor: number; currency: 'INR' | 'USD' };
export type Clock = { now: () => number; advance: (ms: number) => void };
export const fakeClock = (start = Date.UTC(2026, 11, 29, 9, 0, 0)): Clock => {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls until `fn` returns a truthy value; the failure message says what was awaited. */
export async function eventually<T>(what: string, fn: () => Promise<T> | T, timeoutMs = 20_000, everyMs = 100): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`timed out after ${timeoutMs} ms waiting for: ${what}`);
    await sleep(everyMs);
  }
}

/** A seeded generator (mulberry32), so a failing random sequence can be replayed from its seed. */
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

/**
 * The arguments a spawned worker must carry so it loads what this process loads: the `--import` loader of
 * `p6-f02-01-order-form.m1-gathered` AC20 (a `.tsx` screen reached from `orders/index.ts`). `node --test` does not
 * hand its flags to a child started with `spawn`, so every spawn here passes them on.
 */
export const childExecArgv = (): string[] => process.execArgv.filter((a) => !/^--test/.test(a));

// ---------------------------------------------------------------------------------------------------------------
// Loading modules by their public index, naming what is missing

type Mod = 'db' | 'jobs' | 'billing' | 'catalog' | 'orders' | 'accounts';
const WHERE: Record<Mod, { file: string; card: string; what: string; factory?: string; members?: string[] }> = {
  db: { file: 'db/index.ts', card: 'p6-f02-02-topic-check', what: 'db (tx, query, migrate)', members: ['connect', 'close', 'tx', 'query', 'migrate'] },
  jobs: { file: 'jobs/index.ts', card: 'p6-f02-07', what: 'jobs (durable queues, enqueue in the caller\'s transaction)', factory: 'createJobs' },
  billing: { file: 'billing/index.ts', card: 'p6-f02-07', what: 'billing (per-book payment on the fake provider)', factory: 'createBilling', members: ['createFakeProvider', 'setup'] },
  catalog: { file: 'catalog/index.ts', card: 'p6-f02-06', what: 'catalog (quote)', factory: 'createCatalog' },
  orders: { file: 'orders/index.ts', card: 'p6-f02-11', what: 'orders (payment accepts the order)', factory: 'createOrders', members: ['setup'] },
  accounts: { file: 'accounts/index.ts', card: 'p6-f02-01', what: 'accounts', members: ['session'] },
};

async function loadMod(m: Mod): Promise<Record<string, any>> {
  const w = WHERE[m];
  if (!existsSync(new URL(`../../src/modules/${w.file}`, import.meta.url))) {
    assert.fail(`${w.what} is not implemented yet: src/modules/${w.file} does not exist (${w.card} makes this pass)`);
  }
  let mod: Record<string, any>;
  try {
    mod = (await import(`../../src/modules/${w.file}`)) as Record<string, any>;
  } catch (e: any) {
    if (e?.code === 'ERR_UNKNOWN_FILE_EXTENSION') {
      assert.fail(`${m} cannot be loaded by this run: src/modules/${w.file} reaches a ${String(e.message).match(/"(\.\w+)"/)?.[1] ?? 'non-Node'} file. Run the suite as ADR 0010 Decision 4 says: node --import ./test/helpers/tsx-register.ts --test <file> (or npm test)`);
    }
    throw e;
  }
  if (w.factory) {
    assert.equal(typeof mod[w.factory], 'function', `${m} does not export ${w.factory}(...): ${w.what} is not implemented (${w.card})`);
  }
  for (const k of w.members ?? []) {
    assert.equal(typeof mod[k], 'function', `${m} does not export ${k}: ${w.what} is not implemented (${w.card})`);
  }
  return mod;
}

// ---------------------------------------------------------------------------------------------------------------
// A throwaway real Postgres 17, as ADR 0002 Decision 6 has it (embedded-postgres), one per test file

export type TestPg = { url: string; stop: () => Promise<void> };

export async function startTestPg(): Promise<TestPg> {
  if (process.env.F02_PAY_DATABASE_URL) {
    return { url: process.env.F02_PAY_DATABASE_URL, stop: async () => {} };
  }
  let EmbeddedPostgres: any;
  try {
    const pkg = 'embedded-postgres';
    EmbeddedPostgres = (await import(pkg)).default;
  } catch {
    assert.fail('the local Postgres is not available: the embedded-postgres package is not installed, and F02_PAY_DATABASE_URL is not set');
  }
  const dir = mkdtempSync(join(tmpdir(), 'ebook-f02pay-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const pg = new EmbeddedPostgres({ databaseDir: join(dir, 'data'), port, user: 'postgres', password: 'postgres', persistent: false, onLog: () => {}, onError: () => {} });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('test');
  return {
    url: `postgres://postgres:postgres@localhost:${port}/test`,
    stop: async () => {
      await pg.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A connection of its own, outside `db`: what `db` reports about itself cannot be trusted to see a transaction `db` holds. */
export async function openProbe(url: string): Promise<{ query: (sql: string, args?: unknown[]) => Promise<any[]>; close: () => Promise<void> }> {
  const pkg = 'pg';
  const pg: any = await import(pkg);
  const Client = pg.Client ?? pg.default.Client;
  const c = new Client({ connectionString: url });
  await c.connect();
  return { query: async (sql, args) => (await c.query(sql, args)).rows, close: () => c.end() };
}

// ---------------------------------------------------------------------------------------------------------------
// The world: the modules wired the way the app wires them, on the fake provider and a real database

/** Faults a test arms on the subscriber every stack carries after `orders`: a handler that fails the first n times. */
export type Faults = {
  failConfirmed: (paymentId: string, times?: number) => void;
  /** how many times the confirmation for this payment reached the late subscriber, failed tries included */
  calls: (paymentId: string) => number;
};

export type Stack = {
  db: any;
  jobs: any;
  billing?: any;
  fake?: any;
  catalog?: any;
  orders?: any;
  /** What `PaymentConfirmed` and `PaymentFailed` subscribers saw: payment id -> number of deliveries. */
  seen: { confirmed: Map<string, number>; failed: Map<string, number>; events: any[] };
  faults: Faults;
  /** `messaging.send` calls billing made (the owner alert), each the argument list `[contact, lang, kind, params, opts]` */
  alerts: any[][];
  stop: () => Promise<void>;
};
export type World = Stack & { clock: Clock; pgUrl: string; stack: (o?: StackOptions) => Promise<Stack> };
export type StackOptions = {
  role?: 'web' | 'worker';
  jobs?: Record<string, unknown>;
  /** only `jobs`: no catalog, billing or orders (the jobs tests do not need them) */
  jobsOnly?: boolean;
  orders?: boolean;
  catalog?: any;
  onProviderCall?: (what: string) => void | Promise<void>;
  /** the catalog is already seeded in this database (a second process on the same data) */
  seeded?: boolean;
  /** subscribers registered on billing before orders is built, so they run first if events dispatch in order */
  before?: (billing: any) => void;
};

// Where this suite touches the two things A19 settles: event registration is `billing.on(eventName, handler)` (not
// `subscribe`, which starts the monthly plan), and `app` wires orders' handlers, which `makeOrders` does as the app's
// worker entry will (known-issues-architecture §p6-f02-map-sync, rows 5, 6, 19). Each stays in one function.
export const onBillingEvent = (billing: any, name: 'PaymentConfirmed' | 'PaymentFailed', handler: (e: any) => Promise<void>): void => billing.on(name, handler);
export async function makeOrders(ordersMod: Record<string, any>, deps: { now: () => number; catalog: any; billing: any; accounts: any; contentPolicy: any }): Promise<any> {
  await ordersMod.setup();
  // `contentPolicy` is the one name this suite assumes that the map does not give: the map's `createOrders({now, catalog,
  // accounts, billing?, ...})` leaves the instances later cards add to `...`, and `orders` calls `content-policy`
  // (map §Allowed calls). It is the topic check an order passes at `draft` (p6-f02-05), whose outcome `accept` reads
  // (p6-f02-10 AC5: no route reaches pay unchecked). See VERIFY.md §Settled interfaces.
  const orders = await ordersMod.createOrders({ now: deps.now, catalog: deps.catalog, accounts: deps.accounts, billing: deps.billing, contentPolicy: deps.contentPolicy });
  assert.equal(typeof orders.onPaymentConfirmed, 'function', 'orders does not export onPaymentConfirmed(event) (p6-f02-11)');
  assert.equal(typeof orders.onPaymentFailed, 'function', 'orders does not export onPaymentFailed(event) (p6-f02-11)');
  onBillingEvent(deps.billing, 'PaymentConfirmed', orders.onPaymentConfirmed);
  onBillingEvent(deps.billing, 'PaymentFailed', orders.onPaymentFailed);
  return orders;
}

let pgOnce: Promise<{ pg: TestPg; db: any }> | null = null;
let clockOnce: Clock | null = null;

async function database(): Promise<{ pg: TestPg; db: any }> {
  pgOnce ??= (async () => {
    const db = await loadMod('db');
    const pg = await startTestPg();
    db.connect(pg.url);
    return { pg, db };
  })();
  return pgOnce;
}

export const clock = (): Clock => (clockOnce ??= fakeClock());

/**
 * Builds the world. `check` names the modules in the order their absence should be reported: the module a test is
 * about first, so the failure names the behaviour under test and not a neighbour.
 */
export async function buildWorld(check: Mod[], o: StackOptions = {}): Promise<World> {
  for (const m of check) await loadMod(m);
  const { pg, db } = await database();
  const stack = await makeStack(db, o);
  const w = stack as World;
  w.clock = clock();
  w.pgUrl = pg.url;
  w.stack = (more = {}) => makeStack(db, { catalog: stack.catalog, ...more });
  return w;
}

async function makeStack(db: any, o: StackOptions): Promise<Stack> {
  const jobsMod = await loadMod('jobs');
  const c = clock();
  const seen: Stack['seen'] = { confirmed: new Map(), failed: new Map(), events: [] };
  const failing = new Map<string, number>();
  const lateCalls = new Map<string, number>();
  const faults: Faults = {
    failConfirmed: (id, times = 1) => void failing.set(id, times),
    calls: (id) => lateCalls.get(id) ?? 0,
  };
  const alerts: any[][] = [];
  const jobs = await jobsMod.createJobs({ now: c.now, role: o.role ?? 'worker', pollingIntervalSeconds: 0.5, ...(o.jobs ?? {}) });
  if (o.jobsOnly) {
    await jobs.start();
    return { db, jobs, seen, faults, alerts, stop: async () => { await jobs.stop(); } };
  }

  const billingMod = await loadMod('billing');
  const catalogMod = await loadMod('catalog');
  const catalog = o.catalog ?? (await catalogMod.createCatalog({ now: c.now }));
  if (!o.catalog && !o.seeded) await catalog.seedLocal(); // runs catalog's setup() first (map)
  await billingMod.setup();
  const fake = await billingMod.createFakeProvider({ now: c.now, onCall: o.onProviderCall });
  const messaging = { send: async (...args: any[]) => { alerts.push(args); return 'sent'; } };
  const billing = await billingMod.createBilling({ now: c.now, jobs, catalog, provider: fake, messaging, config: { OWNER_ALERT_EMAIL: 'owner@example.test' } });
  o.before?.(billing);
  let orders: any;
  if (o.orders) {
    const ordersMod = await loadMod('orders');
    const accountsMod = await loadMod('accounts');
    orders = await makeOrders(ordersMod, { now: c.now, catalog, billing, accounts: accountsMod, contentPolicy: await clearTopicCheck(c.now) });
  }
  onBillingEvent(billing, 'PaymentConfirmed', async (e: any) => {
    lateCalls.set(e.paymentId, (lateCalls.get(e.paymentId) ?? 0) + 1);
    const left = failing.get(e.paymentId) ?? 0;
    if (left > 0) {
      failing.set(e.paymentId, left - 1);
      throw new Error('a later subscriber fails (armed by the test)');
    }
  });
  onBillingEvent(billing, 'PaymentConfirmed', async (e: any) => {
    seen.events.push({ name: 'PaymentConfirmed', ...e });
    seen.confirmed.set(e.paymentId, (seen.confirmed.get(e.paymentId) ?? 0) + 1);
  });
  onBillingEvent(billing, 'PaymentFailed', async (e: any) => {
    seen.events.push({ name: 'PaymentFailed', ...e });
    seen.failed.set(e.paymentId, (seen.failed.get(e.paymentId) ?? 0) + 1);
  });
  await jobs.start(); // after the handlers are registered (A19): installs pg-boss's schema, then jobs' migration, then the worker starts
  return { db, jobs, billing, fake, catalog, orders, seen, faults, alerts, stop: async () => { await jobs.stop(); } };
}

/**
 * The order-time topic check as `content-policy` builds it (module `p6-f02-02-topic-check`, on master), over `ai-text`'s own
 * fake adapter: every topic is clear, with no sensitive kind, so an order passes the check and asks for no tick (f02
 * AC13). No network, no key (the settings carry a placeholder, never read from the environment), no metering row.
 */
async function clearTopicCheck(now: () => number): Promise<any> {
  const [ai, policy] = await Promise.all([import('../../src/modules/ai-text/index.ts'), import('../../src/modules/content-policy/index.ts')]);
  await policy.setup();
  const adapter = ai.fakeAdapter(() => ({ category: 'none', kind: 'none' }));
  const settings = ai.settingsFromEnv({ DEEPSEEK_API_KEY: 'placeholder-never-sent' });
  return policy.createContentPolicy({ ai: ai.createAiText({ settings, adapter, record: async () => {} }), now });
}

/** For a second process on an existing database (the worker the kill test starts): connects and builds a stack. */
let attachedTo: string | null = null;
export async function attach(url: string, o: StackOptions = {}): Promise<{ db: any; stack: Stack }> {
  const db = await loadMod('db');
  if (attachedTo !== url) {
    db.connect(url);
    attachedTo = url;
  }
  return { db, stack: await makeStack(db, o) };
}

/** Closes what every world of this file shares. Call from `after`. */
export async function shutdown(worlds: Promise<World | null>[]): Promise<void> {
  for (const p of worlds) {
    try { await (await p)?.stop(); } catch { /* the world never started: nothing to stop */ }
  }
  if (pgOnce) {
    try {
      const { pg, db } = await pgOnce;
      await db.close();
      await pg.stop();
    } catch { /* never connected */ }
  }
}

/** Memoises a world so every test in a file builds it once, and each fails on its own when it cannot be built. */
export function lazyWorld(check: Mod[], o: StackOptions = {}): { get: () => Promise<World>; peek: () => Promise<World | null> } {
  let p: Promise<World> | null = null;
  const get = () => (p ??= buildWorld(check, o));
  return { get, peek: async () => (p ? await p.catch(() => null) : null) };
}

// ---------------------------------------------------------------------------------------------------------------
// Fixtures and helpers

let n = 0;
export const uid = (p = 'u') => `${p}${Date.now().toString(36)}${(n++).toString(36)}`;

export type Spec = { type: string; tier: string; pages: number; language: 'en' | 'hi'; extras: string[]; topic: string };
export const spec = (o: Partial<Spec> = {}): Spec => ({ type: 'course', tier: 'basic', pages: 30, language: 'en', extras: [], topic: 'Beekeeping for beginners', ...o });

/** A real quote from catalog (seed prices: Basic Rs 23 / $0.96, Premium Rs 122 / $2.14). `catalog` is async: awaited. */
export async function quoteFor(w: Pick<Stack, 'catalog'>, o: { userId?: string; spec?: Partial<Spec>; currency?: 'INR' | 'USD' } = {}): Promise<any> {
  const q = await w.catalog.quote(o.userId ?? uid(), spec(o.spec), o.currency ?? 'INR');
  assert.ok(q && !q.refused, `catalog.quote refused a valid order: ${JSON.stringify(q)} (p6-f02-06)`);
  return q;
}

/**
 * The admin sets a tier's prices. The fake clock moves a minute first, so a price set again is a later dated row and
 * no catalog needs a tie-break between two rows with one timestamp (map `catalog`: dated rows, never overwritten).
 */
export async function setPrices(w: Pick<World, 'catalog' | 'clock'>, tier: 'basic' | 'premium', prices: { INR: number; USD: number }): Promise<void> {
  w.clock.advance(60_000);
  const terms = tier === 'basic' ? { maxPages: 50, imageCount: 5, chapterCap: 7 } : { maxPages: 300, imageCount: 10, chapterCap: 45 };
  const r = await w.catalog.setTier(tier, { ...terms, prices }, { by: 'owner' });
  assert.ok(r && !r.refused, `catalog.setTier refused ${JSON.stringify(prices)}: ${JSON.stringify(r)}`);
}
export const SEED_PRICES = { basic: { INR: 2300, USD: 96 }, premium: { INR: 12200, USD: 214 } } as const;

export const isRefusal = (r: unknown): boolean => !!r && typeof r === 'object' && 'refused' in (r as object);

export async function pay(w: Pick<Stack, 'billing' | 'fake'>, quote: any, ref = uid('order')): Promise<{ paymentId: string; providerOrderId: string; ref: string }> {
  const r = await w.billing.pay('book', ref, quote, { item: { topic: 'Beekeeping for beginners', tierId: quote.tierId } });
  assert.ok(r && !isRefusal(r) && typeof r.paymentId === 'string', `billing.pay did not return { paymentId }: ${JSON.stringify(r)}`);
  const po = w.fake.orders().find((x: any) => x.paymentId === r.paymentId);
  assert.ok(po, `billing.pay created no order at the fake provider for ${r.paymentId}`);
  return { paymentId: r.paymentId, providerOrderId: po.providerOrderId, ref };
}

export type Outcome = 'completed' | 'failed' | 'cancelled';
let ev = 0;
export const eventId = (p = 'evt') => `${p}_${Date.now().toString(36)}_${(ev++).toString(36)}`;

/** One webhook delivery from the fake provider to the app's own route; a new `Request` each time. */
export async function deliver(w: Pick<Stack, 'billing' | 'fake'>, providerOrderId: string, outcome: Outcome, id: string = eventId(), more: { amount?: number; currency?: string } = {}): Promise<Response> {
  const res = await w.billing.handleProviderEvent(w.fake.webhook(providerOrderId, outcome, { eventId: id, ...more }));
  assert.ok(res instanceof Response, 'billing.handleProviderEvent(request) must resolve with a Response');
  return res;
}

/** Waits until no `billing.events` (or other named) job is waiting, running or waiting to retry: every committed event has been handled. */
export async function drain(w: Pick<Stack, 'db'>, queues = ['billing.events'], quietMs = 1500, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let quietSince = 0;
  for (;;) {
    const rows = await w.db.query(`select count(*)::int as n from pgboss.job where name = any($1::text[]) and state in ('created','active','retry')`, [queues]);
    if (rows[0].n === 0) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= quietMs) return;
    } else quietSince = 0;
    if (Date.now() > end) assert.fail(`jobs did not drain ${queues.join(', ')} within ${timeoutMs} ms`);
    await sleep(100);
  }
}

export async function paymentState(w: Pick<Stack, 'billing'>, paymentId: string): Promise<string> {
  const p = await w.billing.payment(paymentId);
  assert.ok(p, `billing.payment(${paymentId}) returned nothing`);
  return p.state;
}

/** The same transition pg-boss makes when a heartbeat lapses: the active row becomes a `retry` row with the same id. */
export async function forceRetry(db: any, jobId: string, delaySeconds = 0): Promise<void> {
  await db.query(
    `with d as (delete from pgboss.job where id = $1 and state = 'active' returning *)
     insert into pgboss.job
     select (jsonb_populate_record(null::pgboss.job, to_jsonb(d) || jsonb_build_object(
       'state', 'retry', 'retry_count', d.retry_count + 1,
       'start_after', now() + make_interval(secs => $2::int), 'started_on', null, 'heartbeat_on', null))).* from d`,
    [jobId, delaySeconds],
  );
}

/**
 * A fault: every write to `table` of the given kinds that matches the SQL condition `when` (on `new`) raises, until the
 * returned function removes it. Verified on pg-boss 12.43.0: a before-insert trigger on `pgboss.job` makes
 * `boss.send` fail, also inside a caller's transaction.
 */
export async function failWrites(db: any, table: string, when = 'true', events = 'insert or update or delete'): Promise<() => Promise<void>> {
  const id = `f02fault_${Date.now().toString(36)}_${(n++).toString(36)}`;
  await db.query(`create function ${id}() returns trigger language plpgsql as $$ begin if ${when} then raise exception 'test fault: write refused'; end if; return coalesce(new, old); end $$`);
  await db.query(`create trigger ${id} before ${events} on ${table} for each row execute function ${id}()`);
  return async () => {
    await db.query(`drop trigger ${id} on ${table}`);
    await db.query(`drop function ${id}()`);
  };
}

export type Deferred = { promise: Promise<void>; release: () => void };
export function deferred(): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  return { promise, release };
}

// ---- ADR 0002 §Queues: every queue's settings, as pg-boss reads them back ----
const TEN_YEARS = 315_360_000;
type Settings = { limit: number; delay: number; backoff: boolean; cap?: number; retention: number; expire: number; deadLetter: string | null; policy?: string };
const EVENTS: Settings = { limit: 5000, delay: 60, backoff: true, cap: 540, retention: TEN_YEARS, expire: 900, deadLetter: 'jobs.giveup' };
export const ADR_QUEUES: Record<string, Settings> = {
  'messaging.signin': { limit: 240, delay: 15, backoff: false, retention: TEN_YEARS, expire: 60, deadLetter: 'jobs.giveup' },
  'messaging.send': { limit: 1000, delay: 60, backoff: true, cap: 540, retention: TEN_YEARS, expire: 300, deadLetter: 'jobs.giveup' },
  'billing.events': EVENTS, 'generation.events': EVENTS, 'messaging.events': EVENTS, 'accounts.events': EVENTS,
  'library.remake': EVENTS, 'billing.renewals': EVENTS, 'closure.steps': EVENTS, 'billing.mandates': EVENTS,
  'billing.refunds': { ...EVENTS, limit: 20 },
  'generation.attempts': { limit: 2, delay: 0, backoff: false, retention: TEN_YEARS, expire: 3600, deadLetter: 'jobs.giveup' },
  'jobs.giveup': { ...EVENTS, deadLetter: null, policy: 'standard' },
};

/**
 * Every ADR 0002 queue that exists reads back the ADR's settings; each name in `mustExist` exists. Columns of
 * `pgboss.queue` as pg-boss 12.43.0 creates them (dist/plans.js).
 */
export async function assertQueueSettings(db: any, mustExist: string[]): Promise<void> {
  const rows: any[] = await db.query('select * from pgboss.queue');
  const byName = new Map(rows.map((r) => [r.name, r]));
  for (const must of mustExist) assert.ok(byName.has(must), `queue ${must} was not created`);
  const bad: string[] = [];
  for (const [name, want] of Object.entries(ADR_QUEUES)) {
    const got = byName.get(name);
    if (!got) continue;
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
    eq('partition', got.partition, false);
    if (want.policy) eq('policy', got.policy, want.policy);
  }
  assert.deepEqual(bad, []);
}
