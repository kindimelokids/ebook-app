import { dir, LANGS, t, type Lang } from '../../modules/languages/index.ts';
import { AppShell, Icon } from '../../modules/ui-kit/index.ts';

/**
 * The terms (feature-08 AC21, SPEC R21), in the app's frame: the user owns the books and may sell, print and publish them anywhere. Only
 * these words: the full terms of service are the owner's and a lawyer's (f08 plan Risk 9).
 */
export function TermsScreen({ lang }: { lang: Lang }) {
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
        <div className="narrow stack" data-terms="">
          <h1 className="title">{t('terms.title', lang)}</h1>
          <p>{t('terms.own', lang)}</p>
          <div className="row">
            <a className="btn ghost sm" href="/library">
              <Icon name="book" />
              {t('terms.back', lang)}
            </a>
          </div>
        </div>
      </AppShell>
    </div>
  );
}
