import { dir, LANGS, t } from '../../modules/languages/index.ts';
import { AppShell } from '../../modules/ui-kit/index.ts';
import { refusedTopicsIn } from '../composition.ts';
import { pageContext } from '../page-context.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.refusedTopics', lang)} · ${t('app.name', lang)}` };
}

/** The topics the app does not make a book on, each with its reason: open to anyone, signed in or not. */
export default async function RefusedTopicsPage() {
  const { lang } = await pageContext();
  const topics = await refusedTopicsIn(lang);
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        <div className="narrow stack">
          <h2>{t('refused.page.title', lang)}</h2>
          <p>{t('refused.page.intro', lang)}</p>
          <ul className="stack" data-refused-topics="">
            {topics.map((topic) => (
              <li key={topic.category}>{topic.reason}</li>
            ))}
          </ul>
          <div className="row">
            <a className="btn" href="/new">
              {t('refused.page.start', lang)}
            </a>
          </div>
        </div>
      </AppShell>
    </div>
  );
}
