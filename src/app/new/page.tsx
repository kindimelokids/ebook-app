import { redirect } from 'next/navigation';
import { t } from '../../modules/languages/index.ts';
import { OrderFormScreen } from '../../modules/orders/index.ts';
import { pageContext } from '../page-context.ts';
import { goOn } from './actions.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.newBook', lang)} · ${t('app.name', lang)}` };
}

export default async function NewBookPage() {
  const { user, lang } = await pageContext();
  if (!user) redirect('/sign-in?next=/new');
  return <OrderFormScreen lang={lang} goOn={goOn} />;
}
