import { redirect } from 'next/navigation';
import type { Stage } from '../../modules/generation/index.ts';
import { t, type Lang } from '../../modules/languages/index.ts';
import { list } from '../../modules/library/index.ts';
import { composition } from '../composition.ts';
import { pageContext } from '../page-context.ts';
import { LibraryPageView, LibraryShelf } from './library-screen.tsx';
import { libraryOf } from './shelf.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('library.title', lang)} · ${t('app.name', lang)}` };
}

/**
 * The signed-in user's books (`library.list`), each made one with every version, each being made linked to its order (`orders.listFor`)
 * with the stage that order's job is at (`orders.order`), and the user's failed orders, refunded. Every read is the database's: leaving,
 * or signing out and in again, changes nothing (feature-03 AC3).
 */
async function Shelf({ userId, lang }: { userId: string; lang: Lang }) {
  const { orders } = await composition();
  const [books, placed] = await Promise.all([list(userId), orders.listFor(userId)]);
  const making = new Set(books.filter((b) => !b.made).map((b) => b.bookId));
  const stages: Record<string, Stage> = {};
  for (const o of placed.filter((p) => p.bookId !== null && making.has(p.bookId))) {
    const stage = (await orders.order(o.orderId, { userId }))?.progress?.stage;
    if (stage) stages[o.orderId] = stage;
  }
  const { entries, refunded } = libraryOf(books, placed, stages);
  return <LibraryShelf lang={lang} entries={entries} refunded={refunded} />;
}

/**
 * My Library (A11), for its owner: the frame at once, the cards drawn empty while the list is read, then the books. A visitor is sent to
 * sign in with `returnTo` (module-map-surface's `/library` row; the stand-in sign-in reads no address yet, feature 01's will); another
 * user's books are never listed (`library.list` and `orders.listFor` read the signed-in user's only).
 */
export default async function LibraryPage() {
  const { user, lang } = await pageContext();
  if (!user) redirect(`/sign-in?returnTo=${encodeURIComponent('/library')}`);
  return <LibraryPageView lang={lang} shelf={<Shelf userId={user.userId} lang={lang} />} />;
}
