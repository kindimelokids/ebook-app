import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, query, tx } from '../db/index.ts';
import type { TopicCheck } from '../content-policy/index.ts';
import type { Lang } from '../languages/index.ts';
import type { FormState } from './form-model.ts';

// Not `new URL('./migrations', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** What `draft` answers: the order, or why the form is not taken (a topic refused or not checkable, or an order that is not the user's open one). */
export type DraftAnswer =
  | { orderId: string }
  | { refused: 'topic'; category: string; reason: string; orderId: string }
  | { refused: 'check-unavailable'; orderId: string }
  | { refused: 'not-found' };

/**
 * What `orders` is given. `catalog` and `accounts` are passed in for the cards that read them (the price, a closing account); `billing`
 * is `p6-f02-11`'s. Without `contentPolicy` the topic is not checked and `draft` keeps no outcome.
 */
export type OrdersDeps = {
  now: () => number;
  catalog: object;
  accounts: object;
  billing?: object;
  contentPolicy?: { checkTopic: (topic: string, lang: Lang, costRef: { orderRef: string }) => Promise<TopicCheck> };
};

/** Creates this module's table. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('orders', migrations);

/** Erases every order of the user (account-deletion.md, rule 8); another user's stay. */
export async function eraseUser(userId: string, _bookIds?: readonly string[]): Promise<void> {
  await query('delete from orders_orders where user_id = $1', [userId]);
}

const answerFor = (orderId: string, check: TopicCheck | null): DraftAnswer => {
  if (check === null) return { orderId };
  if ('unavailable' in check) return { refused: 'check-unavailable', orderId };
  if (check.refused) return { refused: 'topic', category: check.category, reason: check.reason, orderId };
  return { orderId };
};

export function createOrders({ now, contentPolicy }: OrdersDeps) {
  /**
   * Keeps the form as the user's open order, a new one or `orderId`'s, and runs the topic check, the last step, outside any transaction.
   * The check runs again only when the topic or the language changed, the kept outcome is `unavailable`, or none is kept; otherwise the
   * kept outcome is answered again.
   */
  async function draft(form: FormState, { userId, orderId }: { userId: string; orderId?: string }): Promise<DraftAnswer> {
    const stored = await tx(async () => {
      if (orderId === undefined) {
        const id = randomUUID();
        const at = now();
        await query('insert into orders_orders (order_id, user_id, form, created_at, updated_at) values ($1, $2, $3::jsonb, $4, $4)', [id, userId, JSON.stringify(form), at]);
        return { id, kept: null as TopicCheck | null, recheck: true };
      }
      const [row] = await query("select form, topic_check from orders_orders where order_id = $1 and user_id = $2 and state = 'open' for update", [orderId, userId]);
      if (!row) return null;
      await query('update orders_orders set form = $2::jsonb, updated_at = $3 where order_id = $1', [orderId, JSON.stringify(form), now()]);
      const before = row.form as FormState;
      const kept = row.topic_check as TopicCheck | null;
      const changed = before.topic !== form.topic || before.language !== form.language;
      return { id: orderId, kept, recheck: changed || kept === null || 'unavailable' in kept };
    });
    if (!stored) return { refused: 'not-found' };
    if (!contentPolicy) return { orderId: stored.id };
    if (!stored.recheck) return answerFor(stored.id, stored.kept);

    let outcome: TopicCheck;
    try {
      outcome = await contentPolicy.checkTopic(form.topic, form.language as Lang, { orderRef: stored.id });
    } catch {
      outcome = { unavailable: true };
    }
    await query(
      `update orders_orders set topic_check = $2::jsonb
        where order_id = $1 and form ->> 'topic' = $3 and form ->> 'language' is not distinct from $4`,
      [stored.id, JSON.stringify(outcome), form.topic, form.language],
    );
    return answerFor(stored.id, outcome);
  }

  return { draft };
}
