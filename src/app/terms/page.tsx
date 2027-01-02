import { redirect } from 'next/navigation';
import { t } from '../../modules/languages/index.ts';
import { pageContext } from '../page-context.ts';
import { TermsScreen } from './terms-screen.tsx';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('terms.meta', lang)} · ${t('app.name', lang)}` };
}

/** The terms, reached from My Library. A visitor is sent to sign in and back here, as every library page (module-map-surface's `/terms` row). */
export default async function TermsPage() {
  const { user, lang } = await pageContext();
  if (!user) redirect(`/sign-in?returnTo=${encodeURIComponent('/terms')}`);
  return <TermsScreen lang={lang} />;
}
