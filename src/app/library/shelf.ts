import type { Stage } from '../../modules/generation/index.ts';
import type { ListedBook, ListedVersion } from '../../modules/library/index.ts';
import type { OrderListing } from '../../modules/orders/index.ts';

/**
 * A book as My Library shows it: a made one with its newest version, whose file it offers, and, as `libraryOf` gives it, every version
 * newest first (`library.list`'s row 7); one being made (no version yet) with the order it was made for, whose page shows its stages,
 * and the stage that order's job is at (`null` when none was read).
 */
export type ShelfEntry =
  | { made: true; bookId: string; title: string; versionId: string; versions?: ListedVersion[] }
  | { made: false; bookId: string; title: string; orderId: string | null; stage: Stage | null };

/**
 * The shelf, in `library.list`'s order (newest book first): each book with what its card needs. A book being made is linked to the
 * user's order that names it; `stages` holds the stage of each such order's job, by order id. A book being made that no order of the
 * user names is still listed, with no order (each is made by an order, in the same transaction: `orders.makeLocally`).
 */
export function shelfOf(books: ListedBook[], orders: OrderListing[], stages: Record<string, Stage>): ShelfEntry[] {
  return books.map((book): ShelfEntry => {
    if (book.made) return { made: true, bookId: book.bookId, title: book.title, versionId: book.versions[0].versionId };
    const orderId = orders.find((o) => o.bookId === book.bookId)?.orderId ?? null;
    return { made: false, bookId: book.bookId, title: book.title, orderId, stage: orderId === null ? null : (stages[orderId] ?? null) };
  });
}

/** A failed order as My Library lists it (feature-08 AC4, A7): by its topic, marked refunded, linked to its page; no book and no file. */
export type RefundedOrder = { orderId: string; topic: string };

/** What My Library shows: the shelf's books, each made one with every version, and the user's failed orders, as refunded. */
export type Library = { entries: ShelfEntry[]; refunded: RefundedOrder[] };

/**
 * My Library from the user's books (`library.list`) and orders (`orders.listFor`, newest first): the shelf as `shelfOf` gives it, each
 * made book with every version; and each `failed` order, in `listFor`'s order, as refunded. Only the `failed` state is read, so a state a
 * later card adds (`refunded-by-admin`, `p6-f11-05`) lists nothing here until that card says how.
 */
export function libraryOf(books: ListedBook[], orders: OrderListing[], stages: Record<string, Stage>): Library {
  const versions = new Map(books.map((book) => [book.bookId, book.versions]));
  return {
    entries: shelfOf(books, orders, stages).map((entry) => (entry.made ? { ...entry, versions: versions.get(entry.bookId) ?? [] } : entry)),
    refunded: orders.filter((order) => order.state === 'failed').map((order) => ({ orderId: order.orderId, topic: order.topic })),
  };
}
