import { redirect } from 'next/navigation';
import { t } from '../../modules/languages/index.ts';
import { OrderFormScreen } from '../../modules/orders/index.ts';
import { composition } from '../composition.ts';
import { pageContext } from '../page-context.ts';
import { goOn, makeBook } from './actions.ts';

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.newBook', lang)} · ${t('app.name', lang)}` };
}

/**
 * The form for a new book; with `?order=<id>` the user's own kept order, as entered, else (an unknown or another's id) an empty form. In
 * local mode only, the form may make the book of an order that went on ("Make my book"); `orders` refuses it in any other mode as well.
 */
export default async function NewBookPage({ searchParams }: { searchParams: Promise<{ order?: string | string[] }> }) {
  const { user, lang } = await pageContext();
  const { order } = await searchParams;
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(typeof order === 'string' ? `/new?order=${encodeURIComponent(order)}` : '/new')}`);
  const { orders } = await composition();
  const kept = typeof order === 'string' ? await orders.draftOf(order, { userId: user.userId }) : null;
  return <OrderFormScreen lang={lang} tiers={await orders.tiers()} initial={kept ? { orderId: kept.orderId, form: kept.form } : undefined} goOn={goOn} makeBook={process.env.APP_MODE === 'local' ? makeBook : undefined} />;
}
