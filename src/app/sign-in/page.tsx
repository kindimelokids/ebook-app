import { dir, LANGS, t } from '../../modules/languages/index.ts';
import { AppShell, Notice } from '../../modules/ui-kit/index.ts';
import { pageContext } from '../page-context.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.signIn', lang)} · ${t('app.name', lang)}` };
}

/** Where a visitor who asked for the order form is sent. Feature 01 puts the real sign-in here. */
export default async function SignInPage() {
  const { lang } = await pageContext();
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
      >
        <div className="narrow">
          <Notice tone="warn" title={t('signin.title', lang)}>
            {t('signin.body', lang)}
          </Notice>
        </div>
      </AppShell>
    </div>
  );
}
