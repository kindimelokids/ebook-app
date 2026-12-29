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
    assert.fail(`${what} cannot be loaded by node --test (${(e as Error).message.split('\n')[0]}): the module index must load without a TSX screen in the way (p6-f02-01-order-form.m1-gathered AC(b))`);
  }
}

// Seams the map lacks are listed under "Map additions needed" on the card: catalog.createCatalog({now}),
// seedLocal(), quoteById(id). Every call is awaited: catalog goes through the async `db` (p6-f02-02).
export type Catalog = {
  seedLocal(): Promise<void>;
  tier(id: string): Promise<any>;
  tierTerms(id: string): Promise<any>;
  quote(userId: string, spec: Spec, currency: 'INR' | 'USD'): Promise<any>;
  quoteById(quoteId: string): Promise<any>;
  setTier(id: string, terms: any, by: { by: string }): Promise<any>;
};

export async function newCatalog(clock: Clock): Promise<Catalog> {
  const mod = await load('catalog/index.ts', 'p6-f02-06', 'catalog (tiers, prices, quote)');
  assert.equal(typeof mod.createCatalog, 'function', 'catalog does not export createCatalog({ now }): not implemented (p6-f02-06)');
  const cat = (mod.createCatalog as (o: unknown) => Catalog)({ now: clock.now });
  assert.equal(typeof cat.quote, 'function', 'catalog.quote(userId, orderSpec, currency) is not implemented (p6-f02-06)');
  assert.equal(typeof cat.setTier, 'function', 'catalog.setTier(...) is not implemented (p6-f02-06)');
  await cat.seedLocal();
  return cat;
}

// Seam the map lacks (card: Map additions needed): orders.priceHold({ catalog, userId, currency, now }).
export type PriceHold = {
  show(spec: Spec): Promise<any>; // the quote shown on the summary
  forPayment(spec: Spec): Promise<{ quote: any; reshow: boolean }>; // the quote to charge; reshow true = show it first
  leave(): void; // the form is left
};

export async function newPriceHold(catalog: Catalog, clock: Clock, userId = 'u1', currency: 'INR' | 'USD' = 'INR'): Promise<PriceHold> {
  const mod = await load('orders/index.ts', 'p6-f02-09', 'orders price hold');
  assert.equal(typeof mod.priceHold, 'function', 'orders does not export priceHold({ catalog, userId, currency, now }): the price held while an order is unchanged is not implemented (p6-f02-09)');
  return (mod.priceHold as (o: unknown) => PriceHold)({ catalog, userId, currency, now: clock.now });
}

export const spec = (o: Partial<Spec> = {}): Spec => ({
  type: 'course', tier: 'basic', pages: 30, language: 'en', extras: [], topic: 'Beekeeping for beginners', ...o,
});
