import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, query, tx } from '../db/index.ts';
import type { TopicCheck } from '../content-policy/index.ts';
import type { JobSpec, JobStatus, Policy } from '../generation/index.ts';
import type { Lang } from '../languages/index.ts';
import { TIERS, asKept, checkForm, fromStored, levelFor, type FormState, type Level, type Limits, type Problem } from './form-model.ts';
import { profileOf, type Profile } from './profile.ts';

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
 * What "Make my book" answers (`makeLocally`): the order, now accepted or accepted before; any refusal `draft` gives, decided again on the
 * order as kept; outside local mode `not-local`; on the local stand-in text AI `stand-in-ai`. A refusal records nothing.
 */
export type MakeAnswer = DraftAnswer | { refused: 'not-local' } | { refused: 'stand-in-ai' };

/**
 * An accepted order as My Library lists it, in the f08 plan's §Library interface row 6 shape, whose times are ISO 8601 UTC strings: its
 * book, topic, `state` as `OrderView`'s, when it was accepted, and `endedAt`, null until it ended. Nothing records an order's end time
 * yet, so it is null for every order until `p6-f08-05` completes `listFor` with it.
 */
export type OrderListing = { orderId: string; bookId: string | null; topic: string; state: OrderView['state']; acceptedAt: string; endedAt: string | null };

/**
 * An accepted order as its page reads it: its topic, when it was accepted and how (`madeLocally`: in local mode, with no payment), its
 * book and job, and the job's status from `generation` (`null` if it has none). `state` follows the job: `accepted` while it runs,
 * `delivered` once its book is kept, `failed` once it ended without one.
 */
export type OrderView = {
  orderId: string;
  userId: string;
  state: 'accepted' | 'delivered' | 'failed';
  topic: string;
  madeLocally: boolean;
  acceptedAt: number;
  bookId: string;
  jobId: string;
  progress: JobStatus | null;
};

/** Which text AI the app's topic checks and books use: `live` (a provider) or `stand-in` (local mode's fake, which cannot write a book). */
export type TextAi = 'live' | 'stand-in';

/**
 * What `orders` is given. `catalog` and `accounts` are passed in for the cards that read them (the price, a closing account); `billing`
 * is `p6-f02-11`'s. Without `contentPolicy` the topic is not checked and `draft` keeps no outcome. `library` and `generation` are what
 * "Make my book" makes the book with; `textAi` is the text AI `contentPolicy` checks with and the worker writes with (`app`'s `textAiOf`),
 * the stand-in when not named, so a book is made only when told the live one is in use. `catalog.tier` gives a tier's image count T and
 * chapter cap K with its maximum pages.
 */
export type OrdersDeps = {
  now: () => number;
  catalog: { tier: (tierId: string) => Promise<{ maxPages: number; imageCount?: number; chapterCap?: number } | { refused: string }> };
  accounts: object;
  billing?: object;
  contentPolicy?: { checkTopic: (topic: string, lang: Lang, costRef: { orderRef: string }) => Promise<TopicCheck> };
  library?: { createBook: (userId: string, profile: Profile) => Promise<string> };
  generation?: { start: (spec: JobSpec, policy: Policy) => Promise<string>; status: (jobId: string) => Promise<JobStatus | null> };
  textAi?: TextAi;
};

/** "Make my book" starts one attempt (milestone A has no retry), late after 30 minutes and ended after 24 hours (feature-02, feature-03). */
const LOCAL_POLICY = { maxAttempts: 1, lateAfterMs: 30 * 60_000, endAfterMs: 24 * 60 * 60_000 };

/** An order's row as `makeLocally` decides on it. */
type Kept = { state: string; form: unknown; topic_check: TopicCheck | null; checked_topic: string | null; checked_language: string | null; checked_by: TextAi | null };

/**
 * The live topic checks under way, by order, topic and language, in this process: a second "Make my book" for the same order joins the
 * check the first one started instead of paying for another. A model call stays outside any `db.tx` (module map rule 9), so no row lock
 * can hold the second back; the one place that sees both requests is this process, which is all milestone A has (one web process).
 */
const rechecking = new Map<string, Promise<TopicCheck | null>>();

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

export function createOrders({ now, catalog, contentPolicy, library, generation, textAi = 'stand-in' }: OrdersDeps) {
  /**
   * Whether a kept outcome counts for this instance: one computed by the live AI always; one of the stand-in, or of unknown origin (kept
   * before the AI was recorded), only while this instance runs on the stand-in too. So a topic the stand-in cleared is checked again once
   * the live AI is in use (p6-f02-16 round 1, finding 1).
   */
  const trusted = (by: TextAi | null): boolean => by === 'live' || textAi === 'stand-in';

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
   * script's own digits kept in 0-9; the reader level the order carries is the one chosen, else the type's default, read with `draftOf`),
   * refuses a form that is incomplete or whose page count is out of range with each problem named, and only then runs the topic check, outside any transaction: a refusal decided without a model call spends none. A refused or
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
                checked_language = case when checked_topic = $4 and checked_language is not distinct from $5 then checked_language end,
                checked_by = case when checked_topic = $4 and checked_language is not distinct from $5 then checked_by end
          where order_id = $1 and user_id = $6 and state = 'open'
        returning topic_check, checked_by`,
        [id, JSON.stringify(form), now(), form.topic, form.language, userId],
      );
      if (!row) return { refused: 'not-found' };
      kept = trusted(row.checked_by as TextAi | null) ? (row.topic_check as TopicCheck | null) : null;
    }
    const problems = checkForm(form, await tiers());
    if (problems.length > 0) return { refused: 'incomplete', problems, orderId: id };
    if (!contentPolicy) return answerFor(id, form, null);
    if (kept !== null && !('unavailable' in kept)) return answerFor(id, form, kept);
    return answerFor(id, form, await checkAndKeep(contentPolicy, id, form));
  }

  /**
   * Runs the topic check for the form, outside any transaction, and keeps its outcome with the AI that computed it, only if the row is
   * still open and holds the topic and language it was computed for (else it is dropped: the next try checks again). A check that throws
   * is `unavailable`.
   */
  async function checkAndKeep(policy: NonNullable<OrdersDeps['contentPolicy']>, orderId: string, form: FormState): Promise<TopicCheck> {
    let outcome: TopicCheck;
    try {
      outcome = await policy.checkTopic(form.topic, form.language as Lang, { orderRef: orderId });
    } catch {
      outcome = { unavailable: true };
    }
    await query(
      `update orders_orders set topic_check = $2::jsonb, checked_topic = $3, checked_language = $4, checked_by = $5
        where order_id = $1 and state = 'open' and form ->> 'topic' = $3 and form ->> 'language' is not distinct from $4`,
      [orderId, JSON.stringify(outcome), form.topic, form.language, textAi],
    );
    return outcome;
  }

  /**
   * What the order as kept allows: a refusal (a field missing or out of range, the author name blank included; a topic refused, not
   * checkable or not offered yet), `recheck` when no outcome the live AI computed for its topic and language is kept, or the book to make:
   * the form, the outcome, and the tier's image count and chapter cap.
   */
  async function decide(orderId: string, row: Kept): Promise<{ answer: DraftAnswer } | { recheck: FormState } | { go: { form: FormState; check: TopicCheck; imageCount: number; chapterCap: number } }> {
    const form = fromStored(row.form as Parameters<typeof fromStored>[0]);
    const problems = checkForm(form, await tiers());
    if (problems.length > 0) return { answer: { refused: 'incomplete', problems, orderId } };
    const kept = row.checked_by === 'live' && row.checked_topic === form.topic && row.checked_language === form.language ? row.topic_check : null;
    if (kept === null || 'unavailable' in kept) return { recheck: form };
    const answer = answerFor(orderId, form, kept);
    if ('refused' in answer) return { answer };
    const terms = await catalog.tier(form.tier as string);
    if (!('maxPages' in terms) || typeof terms.imageCount !== 'number' || typeof terms.chapterCap !== 'number') {
      return { answer: { refused: 'incomplete', problems: [{ field: 'tier', reason: 'not-for-sale' }], orderId } };
    }
    return { go: { form, check: kept, imageCount: terms.imageCount, chapterCap: terms.chapterCap } };
  }

  /**
   * The live check of the topic as `decide` found it needing one, made once at a time for the order: a request that finds one under way
   * waits for it and takes its outcome. A new one first reads the row again, as the request before may have kept its outcome meanwhile,
   * or accepted the order: an order no longer open, or gone, needs no check, so it answers null and the caller's transaction answers it.
   */
  function recheckOnce(policy: NonNullable<OrdersDeps['contentPolicy']>, orderId: string, userId: string, form: FormState): Promise<TopicCheck | null> {
    const key = JSON.stringify([textAi, orderId, form.topic, form.language]);
    const under = rechecking.get(key);
    if (under) return under;
    const run = (async (): Promise<TopicCheck | null> => {
      const row = await keptRow(orderId, userId, false);
      if (!row || row.state !== 'open') return null;
      if (row.checked_by === 'live' && row.checked_topic === form.topic && row.checked_language === form.language && row.topic_check && !('unavailable' in row.topic_check)) {
        return row.topic_check;
      }
      return checkAndKeep(policy, orderId, form);
    })().finally(() => rechecking.delete(key));
    rechecking.set(key, run);
    return run;
  }

  const keptRow = async (orderId: string, userId: string, lock: boolean): Promise<Kept | null> => {
    const [row] = await query(
      `select state, form, topic_check, checked_topic, checked_language, checked_by from orders_orders where order_id = $1 and user_id = $2${lock ? ' for update' : ''}`,
      [orderId, userId],
    );
    return (row as Kept | undefined) ?? null;
  };

  /**
   * "Make my book", in local mode only (milestone A): the user's complete open order goes straight to generation, with no price and no
   * payment. The mode is read here, from the process's own `APP_MODE`, so no route and no caller can make a book unpaid outside local
   * mode; and nothing is made on the local stand-in text AI. The order is decided on as kept, never as sent: `draft`'s refusals are
   * answered again, the author name included, and a topic outcome the live AI did not compute is checked again first, outside any
   * transaction and once at a time for the order (`recheckOnce`). Then one `db.tx`, the order's row locked, decides again on the row as it now stands and, only if it is still open and
   * allowed, accepts it as made locally and not paid, makes its book (`library.createBook`) and starts it (`generation.start`, one
   * attempt, T and K from `catalog`, the author name): all of it or nothing. An order already accepted answers itself and starts nothing.
   */
  async function makeLocally(orderId: string, { userId }: { userId: string }): Promise<MakeAnswer> {
    if (process.env.APP_MODE !== 'local') return { refused: 'not-local' };
    if (textAi !== 'live') return { refused: 'stand-in-ai' };
    if (!library || !generation || !contentPolicy) throw new Error('orders.makeLocally needs library, generation and contentPolicy.');
    const row = await keptRow(orderId, userId, false);
    if (!row) return { refused: 'not-found' };
    if (row.state !== 'open') return { orderId };
    const first = await decide(orderId, row);
    if ('answer' in first) return first.answer;
    if ('recheck' in first) {
      const outcome = await recheckOnce(contentPolicy, orderId, userId, first.recheck);
      if (outcome !== null && ('unavailable' in outcome || outcome.refused)) return answerFor(orderId, first.recheck, outcome);
    }

    return tx(async (): Promise<MakeAnswer> => {
      const locked = await keptRow(orderId, userId, true);
      if (!locked) return { refused: 'not-found' };
      if (locked.state !== 'open') return { orderId };
      const current = await decide(orderId, locked);
      if ('answer' in current) return current.answer;
      // The order changed while it was checked: what it holds now has no outcome of the live AI
      if ('recheck' in current) return { refused: 'check-unavailable', orderId };
      const { form, check, imageCount, chapterCap } = current.go;
      const at = now();
      const profile = profileOf(form, check, at);
      const bookId = await library.createBook(userId, profile);
      const jobId = await generation.start(
        { owner: 'orders', ownerRef: orderId, userId, bookId, profile, imageCount, chapterCap, presetId: null, author: form.author },
        { maxAttempts: LOCAL_POLICY.maxAttempts, lateAt: new Date(at + LOCAL_POLICY.lateAfterMs), endAt: new Date(at + LOCAL_POLICY.endAfterMs) },
      );
      await query(
        `update orders_orders set state = 'accepted', accepted_at = $2, updated_at = $2, made_locally = true, book_id = $3, job_id = $4 where order_id = $1`,
        [orderId, at, bookId, jobId],
      );
      return { orderId };
    });
  }

  /** `accepted` while the job runs or has no status, `delivered` once its book is kept, `failed` once it ended without one. */
  const stateOf = (progress: JobStatus | null): OrderView['state'] =>
    progress?.state === 'succeeded' ? 'delivered' : progress?.state === 'ended' ? 'failed' : 'accepted';

  /**
   * The user's accepted orders, newest first, each with its book and its state, which follows its job as `order`'s does; an open order
   * and another user's are not listed. My Library links a book being made to its order by it (f08 plan Risk 13).
   */
  async function listFor(userId: string): Promise<OrderListing[]> {
    const rows = await query(
      `select order_id, form ->> 'topic' as topic, accepted_at, book_id, job_id from orders_orders where user_id = $1 and state <> 'open' order by accepted_at desc, order_id`,
      [userId],
    );
    return Promise.all(
      rows.map(async (row) => ({
        orderId: String(row.order_id),
        bookId: row.book_id === null ? null : String(row.book_id),
        topic: String(row.topic ?? ''),
        state: stateOf(generation && row.job_id ? await generation.status(String(row.job_id)) : null),
        acceptedAt: new Date(Number(row.accepted_at)).toISOString(),
        endedAt: null,
      })),
    );
  }

  /** The user's accepted order, with its job's status; null for an open order, an unknown one or another user's (shown nothing of it). */
  async function order(orderId: string, { userId }: { userId: string }): Promise<OrderView | null> {
    const [row] = await query(
      `select order_id, user_id, form ->> 'topic' as topic, accepted_at, made_locally, book_id, job_id from orders_orders where order_id = $1 and user_id = $2 and state <> 'open'`,
      [orderId, userId],
    );
    if (!row) return null;
    const progress = generation && row.job_id ? await generation.status(String(row.job_id)) : null;
    return {
      orderId: String(row.order_id),
      userId: String(row.user_id),
      state: stateOf(progress),
      topic: String(row.topic ?? ''),
      madeLocally: row.made_locally === true,
      acceptedAt: Number(row.accepted_at),
      bookId: String(row.book_id),
      jobId: String(row.job_id),
      progress,
    };
  }

  return { draft, draftOf, tiers, makeLocally, order, listFor };
}
