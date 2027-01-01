import type { Stage } from '../../modules/generation/index.ts';
import type { ListedBook } from '../../modules/library/index.ts';
import type { OrderListing } from '../../modules/orders/index.ts';

/**
 * A book as My Library shows it: a made one with its newest version, whose file it offers; one being made (no version yet) with the
 * order it was made for, whose page shows its stages, and the stage that order's job is at (`null` when none was read).
 */
export type ShelfEntry =
  | { made: true; bookId: string; title: string; versionId: string }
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
