import { fileURLToPath } from 'node:url';
import { migrate, query } from '../db/index.ts';

/** What a cost belongs to: a book's job and attempt, or an order before any book exists. */
export type CostRef = { bookId?: string; jobId?: string; attempt?: number; orderRef?: string };

const migrations = fileURLToPath(new URL('./migrations', import.meta.url));

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('metering', migrations);

/** Keeps one cost: what it was for, its units, and its cost in paise (`null` when the price is unknown). */
export async function record(ref: CostRef, kind: string, units: object, costMinor: number | null, at: Date = new Date()): Promise<void> {
  await query('insert into metering_usage (at, cost_ref, book_id, kind, units, cost_minor) values ($1, $2, $3, $4, $5, $6)', [
    at,
    JSON.stringify(ref),
    ref.bookId ?? null,
    kind,
    JSON.stringify(units),
    costMinor,
  ]);
}
