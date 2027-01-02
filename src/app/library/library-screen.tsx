import { Suspense, type CSSProperties, type ReactNode } from 'react';
import type { Stage } from '../../modules/generation/index.ts';
import { dir, LANGS, t, type Lang } from '../../modules/languages/index.ts';
import { AppShell, Icon } from '../../modules/ui-kit/index.ts';
import { ORIGIN } from './book-screen.tsx';
import type { RefundedOrder, ShelfEntry } from './shelf.ts';
import { VersionTime } from './version-time.tsx';

/** How far a book being made has come, by the stage its job is at: the bar of its card (A11 `#s-progress`). */
const STAGE_AT: Record<Stage, number> = { contents: 0, chapters: 1, images: 2, checking: 3, files: 4, ready: 5 };
const LAST_STAGE = STAGE_AT.ready;

/** My Library's frame, in the page's language: the app's bar, with My Library the page shown and a way to a new book. */
export function LibraryFrame({ lang, children }: { lang: Lang; children: ReactNode }) {
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[
          { href: '/library', label: t('library.title', lang), icon: 'book', on: true },
          { href: '/new', label: t('nav.newBook', lang), icon: 'plus', on: false },
        ]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        {children}
      </AppShell>
    </div>
  );
}

/** My Library's page: the frame at once, the cards drawn empty while `shelf` is still read, then the shelf (A11 `#s-loading`). */
export function LibraryPageView({ lang, shelf }: { lang: Lang; shelf: ReactNode }) {
  return (
    <LibraryFrame lang={lang}>
      <Suspense fallback={<LibraryLoading lang={lang} />}>{shelf}</Suspense>
    </LibraryFrame>
  );
}

/** While the list is fetched: the title and three cards drawn empty, no book and no file offered yet (A11 `#s-loading`). */
export function LibraryLoading({ lang }: { lang: Lang }) {
  return (
    <div className="stack wrap" aria-busy="true">
      <h1 className="title">{t('library.title', lang)}</h1>
      {[0, 1, 2].map((i) => (
        <div key={i} className="card">
          <div className="row">
            <div className="skel tall" style={{ '--p': 20 } as CSSProperties} />
            <div className="skel" style={{ '--p': 60 } as CSSProperties} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A book being made: so marked, no file yet, its bar at the stage reached, and a link to its order's page, which shows the stages. */
function makingCard(lang: Lang, entry: Extract<ShelfEntry, { made: false }>) {
  const percent = entry.stage === null ? 0 : Math.round((100 * STAGE_AT[entry.stage]) / LAST_STAGE);
  return (
    <div key={entry.bookId} className="card orange" data-book={entry.bookId} data-made="false">
      <div className="book">
        <span className="cover o">{t('library.making.cover', lang)}</span>
        <div className="grow stack-s">
          <h3>{entry.title}</h3>
          <span className="small soft">{t('library.making.line', lang)}</span>
          <div className="bar or" aria-hidden="true">
            <i style={{ '--p': percent } as CSSProperties} />
          </div>
          {entry.orderId !== null && (
            <a className="btn sec sm" href={`/orders/${encodeURIComponent(entry.orderId)}`}>
              <Icon name="eye" />
              {t('library.making.watch', lang)}
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A made book: its title, ready, its newest version's file (the local download, as the order's page offers it), then every version,
 * newest first, with its number, what made it and when, each a link to the book's page (A11 `#s-success`; feature-08 AC1).
 */
function readyCard(lang: Lang, entry: Extract<ShelfEntry, { made: true }>) {
  const bookPage = `/library/books/${encodeURIComponent(entry.bookId)}`;
  return (
    <div key={entry.bookId} className="card" data-book={entry.bookId} data-made="true">
      <div className="book">
        <span className="cover">{t('library.ready.cover', lang)}</span>
        <div className="grow stack-s">
          <h3>{entry.title}</h3>
          <span className="small soft">{t('library.ready.line', lang)}</span>
          <a className="btn soft sm" href={`/library/versions/${encodeURIComponent(entry.versionId)}/screen.pdf`} data-download="">
            <Icon name="download" />
            {t('order.ready.download', lang)}
          </a>
          <div>
            {(entry.versions ?? []).map((version) => (
              <a key={version.versionId} className="vrow" href={bookPage} data-listed-version={version.versionId}>
                <b>{t('library.book.version', lang, { number: version.number })}</b>
                <span className="small">
                  {t(ORIGIN[version.origin], lang)} · <VersionTime iso={version.madeAt} lang={lang} />
                </span>
              </a>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * A failed order, refunded (feature-08 AC4, A7): listed by its topic as the order, not a book, marked refunded, with nothing to download
 * and a link to its order's page, which tells what happened.
 */
function refundedCard(lang: Lang, order: RefundedOrder) {
  return (
    <div key={order.orderId} className="card" data-order={order.orderId}>
      <div className="book">
        <span className="cover s">{t('library.refunded.cover', lang)}</span>
        <div className="grow stack-s">
          <h3>{order.topic}</h3>
          <span className="small soft">{t('library.refunded.line', lang)}</span>
          <span>
            <span className="chip warn">{t('library.refunded.mark', lang)}</span>
          </span>
          <span className="small soft">{t('library.refunded.nothing', lang)}</span>
          <a className="btn ghost sm" href={`/orders/${encodeURIComponent(order.orderId)}`}>
            {t('library.refunded.see', lang)}
          </a>
        </div>
      </div>
    </div>
  );
}

/** The way to the terms, under the shelf, full or empty (A11 `#s-empty`; feature-08 AC21). */
function termsLink(lang: Lang) {
  return (
    <p className="small">
      <a href="/terms">{t('library.terms.link', lang)}</a>
    </p>
  );
}

/**
 * The user's failed orders, refunded, then the books, each in the order given (newest first): each being made or made (A11
 * `#s-progress`, `#s-success`); with no book and no order, a welcome and a way to start one (`#s-empty`, without the credit balance,
 * which is feature 09's); and the way to the terms. An accepted order is never changed from here (feature-03 AC4): the only controls are
 * links.
 */
export function LibraryShelf({ lang, entries, refunded = [] }: { lang: Lang; entries: ShelfEntry[]; refunded?: RefundedOrder[] }) {
  if (entries.length === 0 && refunded.length === 0) {
    return (
      <div className="stack wrap" data-library="empty">
        <div className="card teal">
          <div className="stack-s" style={{ textAlign: 'center' }}>
            <Icon name="spark" large />
            <h2 className="title">{t('library.empty.title', lang)}</h2>
            <p>{t('library.empty.body', lang)}</p>
            <a className="btn" href="/new">
              <Icon name="plus" />
              {t('library.empty.start', lang)}
            </a>
          </div>
        </div>
        {termsLink(lang)}
      </div>
    );
  }
  return (
    <div className="stack wrap" data-library="">
      <div className="row">
        <h1 className="title">{t('library.title', lang)}</h1>
        <a className="btn" href="/new">
          <Icon name="plus" />
          {t('nav.newBook', lang)}
        </a>
      </div>
      {refunded.map((order) => refundedCard(lang, order))}
      {entries.map((entry) => (entry.made ? readyCard(lang, entry) : makingCard(lang, entry)))}
      {termsLink(lang)}
    </div>
  );
}
