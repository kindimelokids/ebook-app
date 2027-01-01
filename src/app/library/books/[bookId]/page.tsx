import { notFound, redirect } from 'next/navigation';
import { t } from '../../../../modules/languages/index.ts';
import { list, version } from '../../../../modules/library/index.ts';
import { composition } from '../../../composition.ts';
import { pageContext } from '../../../page-context.ts';
import { bookOf } from '../../book-page.ts';
import { BookScreen } from '../../book-screen.tsx';
import { LibraryFrame } from '../../library-screen.tsx';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('library.book.meta', lang)} · ${t('app.name', lang)}` };
}

/**
 * A book's page (A12, f08 plan §Library interface row 4), for its owner only: a visitor is sent to sign in and back here; another user's
 * book and an id no book has show the same not-found page (feature-08 AC11, AC12). Every read is the signed-in user's.
 */
export default async function BookPage({ params }: { params: Promise<{ bookId: string }> }) {
  const { user, lang } = await pageContext();
  const { bookId } = await params;
  if (!user) redirect(`/sign-in?returnTo=${encodeURIComponent(`/library/books/${encodeURIComponent(bookId)}`)}`);
  const { orders } = await composition();
  const book = await bookOf(user.userId, bookId, { list, version, listFor: orders.listFor });
  if (!book) notFound();
  return (
    <LibraryFrame lang={lang}>
      <BookScreen lang={lang} book={book} />
    </LibraryFrame>
  );
}
