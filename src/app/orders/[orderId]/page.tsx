import { notFound, redirect } from 'next/navigation';
import { t } from '../../../modules/languages/index.ts';
import { OrderScreen } from '../../../modules/orders/index.ts';
import { composition } from '../../composition.ts';
import { pageContext } from '../../page-context.ts';
import { Refresh } from './refresh.tsx';

/** How often the page of an order being made asks for its stage again (feature-03 AC2: a change shows within 10 seconds). */
const REFRESH_MS = 3000;

export async function generateMetadata() {
  const { lang } = await pageContext();
  return { title: `${t('meta.order', lang)} · ${t('app.name', lang)}` };
}

/**
 * An order's page, for its owner: an accepted order shows its book being made, ready or not made (`OrderScreen`), refreshed in place
 * while it runs; an order still open is its form, as entered; another user's order, or none, answers as not found, showing nothing of it
 * (SPEC §Users and roles). A visitor is sent to sign in.
 */
export default async function OrderPage({ params }: { params: Promise<{ orderId: string }> }) {
  const { orderId } = await params;
  const { user, lang } = await pageContext();
  if (!user) redirect(`/sign-in?next=${encodeURIComponent(`/orders/${orderId}`)}`);
  const { orders } = await composition();
  const view = await orders.order(orderId);
  if (view === null || view.userId !== user.userId) {
    if (view === null && (await orders.draftOf(orderId, { userId: user.userId }))) redirect(`/new?order=${encodeURIComponent(orderId)}`);
    notFound();
  }
  return (
    <>
      <OrderScreen lang={lang} view={view} />
      <Refresh running={view.state === 'accepted'} everyMs={REFRESH_MS} />
    </>
  );
}
