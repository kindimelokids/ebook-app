import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { migrate, query, tx } from '../db/index.ts';

export type Currency = 'INR' | 'USD';
/** Money in minor units (paise, cents), whole numbers, never rounded (module map rule 5). */
export type Money = { minor: number; currency: Currency };
export type TierId = 'basic' | 'standard' | 'premium';
export type OrderSpec = { tier: string; pages: number };

export type Quote = { quoteId: string; userId: string; tierId: string; pageRange: [number, number]; price: Money; at: number };
export type TierTerms = {
  tierId: string;
  forSale: boolean;
  maxPages: number | null;
  prices: { INR: number; USD: number } | null;
  imageCount: number | null;
  chapterCap: number | null;
  since: number | null;
};
export type TierInput = { maxPages: number; prices: { INR: number; USD: number }; imageCount: number; chapterCap: number };
export type SetTierRefusal = { field: string; reason: 'missing' | 'not-a-number' | 'not-positive' | 'not-whole' | 'out-of-range' };

const TIER_IDS: readonly string[] = ['basic', 'standard', 'premium'];
const CURRENCIES: readonly Currency[] = ['INR', 'USD'];
const INT_MAX = 2_147_483_647;

const migrations = fileURLToPath(new URL('./migrations', import.meta.url));
const seedFile = fileURLToPath(new URL('./seed.json', import.meta.url));

type Terms = { id: number; minPages: number; maxPages: number; imageCount: number; chapterCap: number; since: number; prices: { INR: number; USD: number } };

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('catalog', migrations);

/** The current terms of a tier: its latest row and the prices that came with it, read in one statement. */
async function current(tierId: string): Promise<Terms | null> {
  const rows = await query(
    `select t.id, t.min_pages, t.max_pages, t.image_count, t.chapter_cap, t.since, p.currency, p.minor
       from catalog_tiers t join catalog_prices p on p.terms_id = t.id
      where t.id = (select max(id) from catalog_tiers where tier_id = $1)`,
    [tierId],
  );
  if (!rows.length) return null;
  const first = rows[0];
  const prices = { INR: 0, USD: 0 };
  for (const r of rows) prices[r.currency as Currency] = Number(r.minor);
  return {
    id: Number(first.id),
    minPages: Number(first.min_pages),
    maxPages: Number(first.max_pages),
    imageCount: Number(first.image_count),
    chapterCap: Number(first.chapter_cap),
    since: Number(first.since),
    prices,
  };
}

async function addTerms(tierId: string, minPages: number, t: TierInput, since: number, by: string): Promise<{ since: number }> {
  const [row] = await query(
    'insert into catalog_tiers (tier_id, min_pages, max_pages, image_count, chapter_cap, since, changed_by) values ($1, $2, $3, $4, $5, $6, $7) returning id',
    [tierId, minPages, t.maxPages, t.imageCount, t.chapterCap, since, by],
  );
  for (const currency of CURRENCIES) {
    await query('insert into catalog_prices (terms_id, currency, minor, since) values ($1, $2, $3, $4)', [row.id, currency, t.prices[currency], since]);
  }
  return { since };
}

function checkNumber(value: unknown, max: number): SetTierRefusal['reason'] | null {
  if (value === undefined || value === null) return 'missing';
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'not-a-number';
  if (value <= 0) return 'not-positive';
  if (!Number.isInteger(value)) return 'not-whole';
  return value > max ? 'out-of-range' : null;
}

function refusals(terms: Partial<TierInput> | null | undefined, minPages: number): SetTierRefusal[] {
  const fields: [string, unknown, number][] = [
    ['maxPages', terms?.maxPages, INT_MAX],
    ['prices.INR', terms?.prices?.INR, Number.MAX_SAFE_INTEGER],
    ['prices.USD', terms?.prices?.USD, Number.MAX_SAFE_INTEGER],
    ['imageCount', terms?.imageCount, INT_MAX],
    ['chapterCap', terms?.chapterCap, INT_MAX],
  ];
  const out: SetTierRefusal[] = [];
  for (const [field, value, max] of fields) {
    const reason = checkNumber(value, max);
    if (reason) out.push({ field, reason });
  }
  if (!out.some((r) => r.field === 'maxPages') && (terms!.maxPages as number) < minPages) out.push({ field: 'maxPages', reason: 'out-of-range' });
  return out;
}

/** Where a tier's lowest page count comes from: its own latest row, else the lowest of the other tiers'. */
async function minPagesFor(tierId: string): Promise<number | null> {
  const own = await current(tierId);
  if (own) return own.minPages;
  const rows = await query('select min(min_pages) as m from catalog_tiers');
  return rows[0]?.m == null ? null : Number(rows[0].m);
}

export function createCatalog({ now }: { now: () => number }) {
  async function tierTerms(tierId: string): Promise<TierTerms> {
    const t = await current(tierId);
    if (!t) return { tierId, forSale: false, maxPages: null, prices: null, imageCount: null, chapterCap: null, since: null };
    return { tierId, forSale: true, maxPages: t.maxPages, prices: t.prices, imageCount: t.imageCount, chapterCap: t.chapterCap, since: t.since };
  }

  async function tier(tierId: string): Promise<{ maxPages: number; imageCount: number; chapterCap: number } | { refused: 'not-for-sale' }> {
    const t = await current(tierId);
    return t ? { maxPages: t.maxPages, imageCount: t.imageCount, chapterCap: t.chapterCap } : { refused: 'not-for-sale' };
  }

  async function quote(userId: string, orderSpec: OrderSpec, currency: Currency): Promise<Quote | { refused: 'not-for-sale' | 'pages' }> {
    if (!CURRENCIES.includes(currency)) throw new Error(`catalog.quote: currency must be INR or USD, got ${String(currency)}`);
    const t = await current(String(orderSpec.tier));
    if (!t) return { refused: 'not-for-sale' };
    const pages = orderSpec.pages;
    if (typeof pages !== 'number' || !Number.isInteger(pages) || pages < t.minPages || pages > t.maxPages) return { refused: 'pages' };
    const given: Quote = {
      quoteId: randomUUID(),
      userId,
      tierId: orderSpec.tier,
      pageRange: [t.minPages, t.maxPages],
      price: { minor: t.prices[currency], currency },
      at: now(),
    };
    await query('insert into catalog_quotes (quote_id, user_id, tier_id, page_min, page_max, minor, currency, at) values ($1, $2, $3, $4, $5, $6, $7, $8)', [
      given.quoteId,
      userId,
      given.tierId,
      t.minPages,
      t.maxPages,
      given.price.minor,
      currency,
      given.at,
    ]);
    return given;
  }

  async function quoteById(quoteId: string): Promise<Quote | null> {
    const [r] = await query('select * from catalog_quotes where quote_id = $1', [quoteId]);
    if (!r) return null;
    return {
      quoteId: String(r.quote_id),
      userId: String(r.user_id),
      tierId: String(r.tier_id),
      pageRange: [Number(r.page_min), Number(r.page_max)],
      price: { minor: Number(r.minor), currency: r.currency as Currency },
      at: Number(r.at),
    };
  }

  /** All five terms together, as new dated rows inside the caller's `db.tx`; none already given is changed. */
  function setTier(tierId: string, terms: TierInput, { by }: { by: string }): Promise<{ ok: { since: number } } | { refused: SetTierRefusal[] }> {
    return tx(async () => {
      if (!TIER_IDS.includes(tierId)) return { refused: [{ field: 'tierId', reason: 'out-of-range' as const }] };
      const min = await minPagesFor(tierId);
      if (min === null) return { refused: [{ field: 'minPages', reason: 'missing' as const }] };
      const bad = refusals(terms, min);
      if (bad.length) return { refused: bad };
      return { ok: await addTerms(tierId, min, terms, now(), by) };
    });
  }

  /** Local development and tests only: runs `setup()`, then adds the owner's planning prices from the seed file to each tier that has none. */
  async function seedLocal(): Promise<void> {
    await setup();
    const seed = JSON.parse(readFileSync(seedFile, 'utf8')) as { minPages: number; tiers: Record<string, TierInput> };
    await tx(async () => {
      for (const [tierId, terms] of Object.entries(seed.tiers)) {
        if (!(await current(tierId))) await addTerms(tierId, seed.minPages, terms, now(), 'seed');
      }
    });
  }

  /** Erases the user's quotes (account-deletion.md); the tiers and prices hold no user. */
  async function eraseUser(userId: string, _bookIds?: readonly string[]): Promise<void> {
    await query('delete from catalog_quotes where user_id = $1', [userId]);
  }

  return { setup, seedLocal, tier, tierTerms, quote, quoteById, setTier, eraseUser };
}
