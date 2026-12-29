import { dir, LANGS, t } from '../modules/languages/index.ts';
import { AppShell, Notice } from '../modules/ui-kit/index.ts';
import { pageContext } from './page-context.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('notfound.title', lang)} · ${t('app.name', lang)}` };
}

/** What every address with no page shows, in the language of the visitor: the app root included, which has no page. */
export default async function NotFound() {
  const { lang } = await pageContext();
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        <div className="narrow stack">
          <Notice tone="warn" title={t('notfound.title', lang)}>
            {t('notfound.body', lang)}
          </Notice>
          <div className="row">
            <a className="btn" href="/new">
              {t('nav.newBook', lang)}
            </a>
          </div>
        </div>
      </AppShell>
    </div>
  );
}
