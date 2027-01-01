import { redirect } from 'next/navigation';
import { t } from '../../modules/languages/index.ts';
import { pageContext } from '../page-context.ts';
import { LinkRefusedScreen } from './link-refused-screen.tsx';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.linkRefused', lang)} · ${t('app.name', lang)}` };
}

type Search = { reason?: string | string[] };

/**
 * A13, where a download link that cannot open leads (`GET /d/<token>`): `?reason=expired` or `?reason=invalid`. A visitor is sent to sign
 * in and back here, as every library page (module-map-surface's `/link-refused` row).
 */
export default async function LinkRefusedPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { user, lang } = await pageContext();
  const { reason } = await searchParams;
  const one = typeof reason === 'string' ? reason : undefined;
  if (!user) redirect(`/sign-in?returnTo=${encodeURIComponent(one === undefined ? '/link-refused' : `/link-refused?reason=${encodeURIComponent(one)}`)}`);
  return <LinkRefusedScreen reason={one} lang={lang} />;
}
