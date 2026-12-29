// Loads the modules under test by their public index and fails with a message naming the
// missing behaviour (not an import error) while they do not exist. Public interface only.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const appRoot = fileURLToPath(new URL('../..', import.meta.url));

export type Money = { minor: number; currency: 'INR' | 'USD' };
export type Spec = {
  type: string;
  tier: string;
  pages: number;
  language: 'en' | 'hi';
  extras: string[];
  topic: string;
};
export type Clock = { now: () => number; advance: (ms: number) => void };

export function fakeClock(start = Date.UTC(2026, 11, 29, 9, 0, 0)): Clock {
  let t = start;
  return { now: () => t, advance: (ms) => (t += ms) };
}

async function load(rel: string, card: string, what: string): Promise<Record<string, unknown>> {
  if (!existsSync(new URL(`../../src/modules/${rel}`, import.meta.url))) {
    assert.fail(`${what} is not implemented yet: src/modules/${rel} does not exist (${card} makes this pass)`);
  }
  try {
    return (await import(`../../src/modules/${rel}`)) as Record<string, unknown>;
  } catch (e) {
    assert.fail(`${what} cannot be loaded (${(e as Error).message.split('\n')[0]}). Run the suite with ADR 0010's command, which carries the .tsx hook: node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 tests/f02-quote/*.test.ts`);
  }
}

import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';

// Public interfaces are the module map's rows (A16, A18, ADR 0010): catalog `setup`, `createCatalog({now})`, `seedLocal()`,
// `tier`, `tierTerms`, `quote`, `quoteById`, `setTier`; orders `setup`, `createOrders({now, catalog, accounts})` (no billing),
// `draft`, `summary`, `held`, `reopen`. Every call is awaited: both go through the async `db`, on a real embedded Postgres.
export type Catalog = {
  setup(): Promise<void>;
  seedLocal(): Promise<void>;
  tier(id: string): Promise<any>;
  tierTerms(id: string): Promise<any>;
  quote(userId: string, spec: Spec, currency: 'INR' | 'USD'): Promise<any>;
  quoteById(quoteId: string): Promise<any>;
  setTier(id: string, terms: any, by: { by: string }): Promise<any>;
};

let pg: TestPg | null = null;
let db: any = null;

async function ensureDb(): Promise<void> {
  if (pg) {
    // a clean database for every test: every module's tables and its migration record go together
    await db.query('DROP SCHEMA public CASCADE');
    await db.query('CREATE SCHEMA public');
    return;
  }
  pg = await startTestPg();
  db = await import('../../src/modules/db/index.ts');
  db.connect(pg.url);
}

/** Every row of one of the module's tables, as plain objects, read through `db` (a real Postgres). */
export async function rows(table: string): Promise<Record<string, unknown>[]> {
  assert.ok(db, 'no database started: build the catalog first');
  return db.query(`SELECT * FROM ${table}`);
}

/** Call from `after()`: closes the pool and stops the throwaway Postgres. */
export async function stopDb(): Promise<void> {
  if (!pg) return;
  await db.close();
  await pg.stop();
  pg = null;
}

export async function newCatalog(clock: Clock): Promise<Catalog> {
  const mod = await load('catalog/index.ts', 'p6-f02-06', 'catalog (tiers, prices, quote)');
  assert.equal(typeof mod.createCatalog, 'function', 'catalog does not export createCatalog({ now }): not implemented (p6-f02-06)');
  await ensureDb();
  const cat = (mod.createCatalog as (o: unknown) => Catalog)({ now: clock.now });
  assert.equal(typeof cat.quote, 'function', 'catalog.quote(userId, orderSpec, currency) is not implemented (p6-f02-06)');
  assert.equal(typeof cat.setTier, 'function', 'catalog.setTier(...) is not implemented (p6-f02-06)');
  assert.equal(typeof cat.quoteById, 'function', 'catalog.quoteById(quoteId) is not implemented (p6-f02-06)');
  await cat.seedLocal(); // runs catalog.setup(), then the owner's planning prices as dated rows
  return cat;
}

export type Form = { topic: string; sensitive: boolean; type: string; language: string; tier: string; pages: string; level: string; extras: string[] };
export const formOf = (s: Spec): Form => ({ topic: s.topic, sensitive: false, type: s.type, language: s.language, tier: s.tier, pages: String(s.pages), level: 'adult', extras: s.extras });

export type Orders = {
  draft(form: Form, o: { userId: string; orderId?: string }): Promise<any>;
  summary(orderId: string): Promise<any>;
  held(orderId: string): Promise<any>;
  reopen(orderId: string): Promise<void>;
};

/** orders built as `app` builds it, but with no `billing`: `draft`, `reopen`, `summary` and `held` need none (map row `orders`). */
export async function newOrders(catalog: Catalog, clock: Clock): Promise<Orders> {
  const mod = await load('orders/index.ts', 'p6-f02-09', 'orders (summary and the held price)');
  assert.equal(typeof mod.createOrders, 'function', 'orders does not export createOrders({ now, catalog, accounts }): the summary and the held price are not implemented (p6-f02-09)');
  assert.equal(typeof mod.setup, 'function', 'orders does not export setup(), the module-level setup beside createOrders (map row `orders`, A17): not implemented (p6-f02-09)');
  await (mod.setup as () => Promise<void>)(); // orders.setup(), then createOrders(...): map row `orders`, A17
  const accounts = { isClosing: async () => false }; // not under test: a user whose account is open
  const o = (mod.createOrders as (x: unknown) => Orders)({ now: clock.now, catalog, accounts });
  for (const fn of ['draft', 'summary', 'held', 'reopen'] as const)
    assert.equal(typeof o[fn], 'function', `orders.${fn} is not implemented (p6-f02-09)`);
  return o;
}

export const spec = (o: Partial<Spec> = {}): Spec => ({
  type: 'course', tier: 'basic', pages: 30, language: 'en', extras: [], topic: 'Beekeeping for beginners', ...o,
});
