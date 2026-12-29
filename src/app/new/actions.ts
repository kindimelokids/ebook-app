'use server';

import { parseForm, type DraftAnswer } from '../../modules/orders/index.ts';
import { composition, refusedTopicsIn } from '../composition.ts';
import { pageContext } from '../page-context.ts';

/**
 * The order form asks to go on: the form is kept as the user's order (`orderId` when the form kept one before) and its topic checked
 * by `orders.draft`. What a browser sends is not trusted: a visitor, or a body that is no form, is refused with an error, which the
 * form shows as a check that could not run. A refusal's reason is the page's language (f12 AC5), not the book's: it is looked up by
 * its category in the list `content-policy` gives for the page language.
 */
export async function goOn(input: unknown, orderId?: unknown): Promise<DraftAnswer> {
  const { user, lang } = await pageContext();
  if (!user) throw new Error('Asking to go on needs a signed-in user.');
  const form = parseForm(input);
  if (!form) throw new Error('The form sent is not an order form.');
  const { orders } = await composition();
  const answer = await orders.draft(form, { userId: user.userId, orderId: typeof orderId === 'string' ? orderId : undefined });
  if (!('refused' in answer) || answer.refused !== 'topic') return answer;
  const entry = (await refusedTopicsIn(lang)).find((topic) => topic.category === answer.category);
  if (!entry) throw new Error(`The refused category "${answer.category}" is not in the refused-topics list.`);
  return { ...answer, reason: entry.reason };
}
