import type { Kind } from '../../modules/book-model/index.ts';
import type { ListedBook, Origin, StoredVersion } from '../../modules/library/index.ts';
import type { OrderListing } from '../../modules/orders/index.ts';

/** Why a disclaimer page was added to a version, from its check record (f04's `ValidationRecord.disclaimer`; feature-04 AC24). */
export type Disclaimer = { addedBecause: 'tick' | 'ai-judge'; kinds: Kind[] };

/** A version as its book's page shows it: its number, what made it and when (ISO 8601 UTC), whether it passed, and any disclaimer page. */
export type VersionView = { versionId: string; number: number; origin: Origin; madeAt: string; passed: boolean; disclaimer: Disclaimer | null };

/** A book as its page shows it: its versions newest first; a book still being made has none, and the user's order that makes it. */
export type BookView = { bookId: string; title: string; versions: VersionView[]; orderId: string | null };

/** What the page reads: `library.list` and `library.version`, and `orders.listFor`, as the app gives them. */
export type BookReads = {
  list: (userId: string) => Promise<ListedBook[]>;
  version: (versionId: string) => Promise<StoredVersion | null>;
  listFor: (userId: string) => Promise<OrderListing[]>;
};

const KINDS: readonly Kind[] = ['medical', 'legal', 'financial'];

/** The disclaimer a passing record tells of: `tick` or `ai-judge`, with the kinds it names that are kinds; none for any other shape. */
function disclaimerOf(record: Record<string, unknown>): Disclaimer | null {
  const d = record.disclaimer as { addedBecause?: unknown; kinds?: unknown } | null | undefined;
  if (!d || typeof d !== 'object' || (d.addedBecause !== 'tick' && d.addedBecause !== 'ai-judge')) return null;
  const kinds = Array.isArray(d.kinds) ? (d.kinds as unknown[]).filter((k): k is Kind => KINDS.includes(k as Kind)) : [];
  return { addedBecause: d.addedBecause, kinds };
}

/**
 * The user's book `bookId` for its page (A12), or `null` for a book that is another user's or none at all: both answer alike, and no
 * version of a book not the user's is read (feature-08 AC11). The book and its versions come from `library.list(userId)`, which holds
 * only that user's books, versions newest first; each version's check record from `library.version`. A version is shown as passed only
 * when its record says `passed: true`; its disclaimer page is told whenever the record names one. A book with no version yet is linked to the user's order that names it.
 */
export async function bookOf(userId: string, bookId: string, reads: BookReads): Promise<BookView | null> {
  const book = (await reads.list(userId)).find((b) => b.bookId === bookId);
  if (!book) return null;
  const versions = await Promise.all(
    book.versions.map(async (listed): Promise<VersionView> => {
      const record = (await reads.version(listed.versionId))?.checkRecord ?? null;
      const passed = record !== null && record.passed === true;
      return { ...listed, passed, disclaimer: record === null ? null : disclaimerOf(record) };
    }),
  );
  const orderId = book.made ? null : ((await reads.listFor(userId)).find((o) => o.bookId === bookId)?.orderId ?? null);
  return { bookId: book.bookId, title: book.title, versions, orderId };
}
