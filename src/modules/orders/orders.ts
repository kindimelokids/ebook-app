import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, query, tx } from '../db/index.ts';
import type { TopicCheck } from '../content-policy/index.ts';
import type { Lang } from '../languages/index.ts';
import { TIERS, asKept, checkForm, fromStored, levelFor, type FormState, type Level, type Limits, type Problem } from './form-model.ts';

// Not `new URL('./migrations', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * What `draft` answers: the order, or why the form is not taken: a field missing or a page count out of range (`incomplete`, each problem
 * named), a topic refused or not checkable, what milestone A cannot make yet (`not-offered-yet`, each field named), or an order that is
 * not the user's open one.
 */
export type DraftAnswer =
  | { orderId: string }
  | { refused: 'incomplete'; problems: Problem[]; orderId: string }
  | { refused: 'topic'; category: string; reason: string; orderId: string }
  | { refused: 'check-unavailable'; orderId: string }
  | { refused: 'not-offered-yet'; problems: Problem[]; orderId: string }
  | { refused: 'not-found' };

/**
 * What `orders` is given. `catalog` and `accounts` are passed in for the cards that read them (the price, a closing account); `billing`
 * is `p6-f02-11`'s. Without `contentPolicy` the topic is not checked and `draft` keeps no outcome.
 */
export type OrdersDeps = {
  now: () => number;
  catalog: { tier: (tierId: string) => Promise<{ maxPages: number } | { refused: string }> };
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

/**
 * What milestone A cannot make yet, in the order of the form's fields (`p6-f02-16`): a topic the check calls medical, legal or financial
 * and a ticked "sensitive" box (no disclaimer page until `p6-f02-10`), a type but the course book (until `p6-f05-11`), a book language
 * but English. With no check made, the topic is not one of them.
 */
function notOfferedYet(form: FormState, check: TopicCheck | null): Problem[] {
  const fields: Extract<Problem, { reason: 'not-offered-yet' }>['field'][] = [];
  if (check !== null && !('unavailable' in check) && !check.refused && check.kind !== undefined) fields.push('topic');
  if (form.sensitive) fields.push('sensitive');
  if (form.type !== 'course') fields.push('type');
  if (form.language !== 'en') fields.push('language');
  return fields.map((field) => ({ field, reason: 'not-offered-yet' }));
}

/** A refused topic or a check that could not run answers first; then what is not offered yet; else the order goes on. */
const answerFor = (orderId: string, form: FormState, check: TopicCheck | null): DraftAnswer => {
  if (check !== null && 'unavailable' in check) return { refused: 'check-unavailable', orderId };
  if (check !== null && check.refused) return { refused: 'topic', category: check.category, reason: check.reason, orderId };
  const later = notOfferedYet(form, check);
  return later.length > 0 ? { refused: 'not-offered-yet', problems: later, orderId } : { orderId };
};

export function createOrders({ now, catalog, contentPolicy }: OrdersDeps) {
  /** The tiers `catalog` sells, each with its maximum pages (a tier it does not sell, Standard until the admin sets it, is absent). */
  async function tiers(): Promise<Limits> {
    const limits: Limits = {};
    for (const tier of TIERS) {
      const terms = await catalog.tier(tier);
      if ('maxPages' in terms) limits[tier] = terms.maxPages;
    }
    return limits;
  }

  /**
   * The user's open order `orderId` as kept, with the reader level it carries (a draft stored with no author name has an empty one); null
   * for another user's, an unknown or a closed one.
   */
  async function draftOf(orderId: string, { userId }: { userId: string }): Promise<{ orderId: string; form: FormState; level: Level | null } | null> {
    const [row] = await query("select form from orders_orders where order_id = $1 and user_id = $2 and state = 'open'", [orderId, userId]);
    if (!row) return null;
    const form = fromStored(row.form as Parameters<typeof fromStored>[0]);
    return { orderId, form, level: levelFor(form) };
  }

  /**
   * Keeps the form as entered as the user's open order, a new one or `orderId`'s (the author name trimmed at both ends, a page count in a
   * script's own digits kept in 0-9; the
   * reader level the order carries is the one chosen, else the type's default, read with `draftOf`), refuses a form that is incomplete or whose page count is out of range with each problem
   * named, and only then runs the topic check, outside any transaction: a refusal decided without a model call spends none. A refused or
   * uncheckable topic is answered before what milestone A does not offer yet, which is decided after the check, as its topic part needs the
   * check's kind (`p6-f02-16`; a type or a language not offered yet therefore spends a check, f05 known issue 5).
   * An outcome is kept with the topic and language it was computed for and is never used for another: writing a form that changes either
   * clears it in the same statement, so a row never holds a topic with another topic's outcome, even if the check never returns or no
   * `contentPolicy` is built in (`accept` then finds none and refuses). The check runs when no outcome is kept or the kept one is
   * `unavailable`; otherwise the kept outcome is answered again. A fresh outcome is written only if the row is still open and holds the
   * topic and language it was computed for, else it is dropped (the next `draft` of an open order checks again).
   */
  async function draft(entered: FormState, { userId, orderId }: { userId: string; orderId?: string }): Promise<DraftAnswer> {
    const form = asKept(entered);
    let id: string;
    let kept: TopicCheck | null = null;
    if (orderId === undefined) {
      id = randomUUID();
      const at = now();
      await query('insert into orders_orders (order_id, user_id, form, created_at, updated_at) values ($1, $2, $3::jsonb, $4, $4)', [id, userId, JSON.stringify(form), at]);
    } else {
      id = orderId;
      const [row] = await query(
        `update orders_orders
            set form = $2::jsonb, updated_at = $3,
                topic_check = case when checked_topic = $4 and checked_language is not distinct from $5 then topic_check end,
                checked_topic = case when checked_topic = $4 and checked_language is not distinct from $5 then checked_topic end,
                checked_language = case when checked_topic = $4 and checked_language is not distinct from $5 then checked_language end
          where order_id = $1 and user_id = $6 and state = 'open'
        returning topic_check`,
        [id, JSON.stringify(form), now(), form.topic, form.language, userId],
      );
      if (!row) return { refused: 'not-found' };
      kept = row.topic_check as TopicCheck | null;
    }
    const problems = checkForm(form, await tiers());
    if (problems.length > 0) return { refused: 'incomplete', problems, orderId: id };
    if (!contentPolicy) return answerFor(id, form, null);
    if (kept !== null && !('unavailable' in kept)) return answerFor(id, form, kept);

    let outcome: TopicCheck;
    try {
      outcome = await contentPolicy.checkTopic(form.topic, form.language as Lang, { orderRef: id });
    } catch {
      outcome = { unavailable: true };
    }
    await query(
      `update orders_orders set topic_check = $2::jsonb, checked_topic = $3, checked_language = $4
        where order_id = $1 and state = 'open' and form ->> 'topic' = $3 and form ->> 'language' is not distinct from $4`,
      [id, JSON.stringify(outcome), form.topic, form.language],
    );
    return answerFor(id, form, outcome);
  }

  return { draft, draftOf, tiers };
}
