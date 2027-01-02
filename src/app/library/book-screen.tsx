import { t, type Key, type Lang } from '../../modules/languages/index.ts';
import type { Origin } from '../../modules/library/index.ts';
import { Icon } from '../../modules/ui-kit/index.ts';
import type { BookView, Disclaimer, VersionView } from './book-page.ts';
import { DownloadButton } from './download-button.tsx';
import { joinWords } from './time.ts';
import { VersionTime } from './version-time.tsx';

/** What made a version, in words (feature 08 D5): the order, an edit, a rewrite with AI or a fix. */
export const ORIGIN: Record<Origin, Key> = {
  order: 'library.book.origin.order',
  edit: 'library.book.origin.edit',
  rewrite: 'library.book.origin.rewrite',
  fix: 'library.book.origin.fix',
};

/** Why the version carries a disclaimer page (feature-04 AC24): the user's tick, or the AI judge, with the kinds it found. */
function disclaimerWords(disclaimer: Disclaimer, lang: Lang): string {
  if (disclaimer.addedBecause === 'tick') return t('library.book.disclaimer.tick', lang);
  const kinds = joinWords(
    disclaimer.kinds.map((kind) => t(`library.book.kind.${kind}`, lang)),
    lang,
  );
  return t('library.book.disclaimer.aiJudge', lang, { kinds });
}

/**
 * One version: its number (the newest marked latest), what made it and when, its check (feature-04 AC28) and any disclaimer page, and its
 * one control, the screen PDF's download (feature-08 AC7; no other format yet, and never a delete of one version, AC25).
 */
function VersionCard({ version, latest, lang }: { version: VersionView; latest: boolean; lang: Lang }) {
  return (
    <div className="card" data-version={version.versionId}>
      <div className="stack-s">
        <div className="row">
          <h3>{t('library.book.version', lang, { number: version.number })}</h3>
          {latest && <span className="pill">{t('library.book.latest', lang)}</span>}
        </div>
        <p className="small soft">
          <span>{t(ORIGIN[version.origin], lang)}</span> · <VersionTime iso={version.madeAt} lang={lang} />
        </p>
        {version.passed && (
          <p className="small" data-passed="">
            {t('library.book.passed', lang)}
          </p>
        )}
        {version.disclaimer && (
          <p className="small" data-disclaimer={version.disclaimer.addedBecause}>
            {disclaimerWords(version.disclaimer, lang)}
          </p>
        )}
        <DownloadButton versionId={version.versionId} label={t('library.book.download', lang)} failedText={t('library.book.downloadFailed', lang)} />
      </div>
    </div>
  );
}

/**
 * A book's page (A12 `#s-success`), for its owner: its title and its versions, newest first. A book still being made has no version: it
 * says so and links to its order's page, as My Library does (A11 `#s-progress`), and offers no file.
 */
export function BookScreen({ lang, book }: { lang: Lang; book: BookView }) {
  return (
    <div className="stack wrap" data-book-page={book.bookId}>
      <div className="stack-s">
        <a className="small" href="/library">
          {t('library.title', lang)}
        </a>
        <span className="pill">{t('library.book.tag', lang)}</span>
        <h1 className="title">{book.title}</h1>
      </div>
      {book.versions.length === 0 ? (
        <div className="card orange">
          <div className="stack-s">
            <span className="small soft">{t('library.making.line', lang)}</span>
            {book.orderId !== null && (
              <a className="btn sec sm" href={`/orders/${encodeURIComponent(book.orderId)}`}>
                <Icon name="eye" />
                {t('library.making.watch', lang)}
              </a>
            )}
          </div>
        </div>
      ) : (
        <section className="stack">
          <h2>{t('library.book.versions', lang)}</h2>
          {book.versions.map((version, i) => (
            <VersionCard key={version.versionId} version={version} latest={i === 0} lang={lang} />
          ))}
        </section>
      )}
    </div>
  );
}
