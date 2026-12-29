import { dir, LANGS, t, type Lang } from '../modules/languages/index.ts';
import { AppShell, Notice } from '../modules/ui-kit/index.ts';

/** The page for a failure, drawn in the browser in the language the visitor reads: the same words for `error` and `global-error`. */
export function ErrorScreen({ lang, retry }: { lang: Lang; retry: () => void }) {
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        <div className="narrow stack">
          <Notice tone="warn" title={t('error.title', lang)}>
            {t('error.body', lang)}
          </Notice>
          <div className="row">
            <button type="button" className="btn" onClick={retry}>
              {t('error.retry', lang)}
            </button>
          </div>
        </div>
      </AppShell>
    </div>
  );
}
