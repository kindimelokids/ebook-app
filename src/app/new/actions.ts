'use server';

import type { Lang } from '../../modules/languages/index.ts';
import { parseForm, type DraftAnswer, type MakeAnswer } from '../../modules/orders/index.ts';
import { composition, refusedTopicsIn } from '../composition.ts';
import { pageContext } from '../page-context.ts';

/**
 * A topic refusal with its reason in the page's language (f12 AC5), not the book's: it is looked up by its category in the list
 * `content-policy` gives for the page language. Any other answer is as it is.
 */
async function inPageLanguage<A extends MakeAnswer>(answer: A, lang: Lang): Promise<A> {
  if (!('refused' in answer) || answer.refused !== 'topic') return answer;
  const entry = (await refusedTopicsIn(lang)).find((topic) => topic.category === answer.category);
  if (!entry) throw new Error(`The refused category "${answer.category}" is not in the refused-topics list.`);
  return { ...answer, reason: entry.reason };
}

/**
 * The order form asks to go on: the form is kept as the user's order (`orderId` when the form kept one before) and its topic checked
 * by `orders.draft`. What a browser sends is not trusted: a visitor, or a body that is no form, is refused with an error, which the
 * form shows as a check that could not run.
 */
export async function goOn(input: unknown, orderId?: unknown): Promise<DraftAnswer> {
  const { user, lang } = await pageContext();
  if (!user) throw new Error('Asking to go on needs a signed-in user.');
  const form = parseForm(input);
  if (!form) throw new Error('The form sent is not an order form.');
  const { orders } = await composition();
  return inPageLanguage(await orders.draft(form, { userId: user.userId, orderId: typeof orderId === 'string' ? orderId : undefined }), lang);
}

/**
 * "Make my book" (local mode): the user's order `orderId` goes straight to generation, with no price and no payment. Whether it may is
 * `orders`' to decide, never this action's: outside local mode, on the local stand-in text AI, or for an order that is not complete,
 * checked and the user's, it is refused there and nothing is made. A visitor, or an id that is no text, is refused with an error.
 */
export async function makeBook(orderId: unknown): Promise<MakeAnswer> {
  const { user, lang } = await pageContext();
  if (!user) throw new Error('Making a book needs a signed-in user.');
  if (typeof orderId !== 'string') throw new Error('The order to make is not named.');
  const { orders } = await composition();
  return inPageLanguage(await orders.makeLocally(orderId, { userId: user.userId }), lang);
}
