import { dir, LANGS, t, type Lang } from '../../modules/languages/index.ts';
import { AppShell, Icon, Notice } from '../../modules/ui-kit/index.ts';

/** An expired link: download again from My Library (A13 `#s-recov`, feature 08 AC10). */
function expiredPage(lang: Lang) {
  return (
    <div className="narrow stack" data-refused="expired">
      <div className="stack-s">
        <h1 className="title">{t('library.link.expired.title', lang)}</h1>
        <p className="soft">{t('library.link.expired.lead', lang)}</p>
      </div>
      <Notice tone="warn" title={t('library.link.expired.notice', lang)}>
        {t('library.link.expired.body', lang)}
      </Notice>
      <div className="row">
        <a className="btn sm" href="/library">
          <Icon name="book" />
          {t('library.link.expired.action', lang)}
        </a>
      </div>
    </div>
  );
}

/** A token that is no link, or whose file is gone: refused, nothing of it shown (A13 `#s-fatal`, feature 08 AC11). */
function invalidPage(lang: Lang) {
  return (
    <div className="narrow stack" data-refused="invalid">
      <div className="stack-s">
        <h1 className="title">{t('library.link.invalid.title', lang)}</h1>
      </div>
      <Notice tone="err" title={t('library.link.invalid.notice', lang)}>
        {t('library.link.invalid.body', lang)}
      </Notice>
      <div className="row">
        <a className="btn ghost sm" href="/library">
          <Icon name="book" />
          {t('library.link.invalid.action', lang)}
        </a>
      </div>
    </div>
  );
}

/**
 * A13, link refused, in the app's frame: `reason` `expired` is the expired page; any other reason, or none, the fatal one, so a changed
 * address never shows more than a bad link would.
 */
export function LinkRefusedScreen({ reason, lang }: { reason: string | undefined; lang: Lang }) {
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[
          { href: '/library', label: t('library.title', lang), icon: 'book', on: false },
          { href: '/new', label: t('nav.newBook', lang), icon: 'plus', on: false },
        ]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        {reason === 'expired' ? expiredPage(lang) : invalidPage(lang)}
      </AppShell>
    </div>
  );
}
