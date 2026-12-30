import { randomUUID } from 'node:crypto';
import type { Quote } from '../catalog/index.ts';
import { inTx, query, tx } from '../db/index.ts';
import type { Jobs } from '../jobs/index.ts';
import type { PaymentAmount, PaymentProvider, ProviderEvent } from './provider.ts';

export type PaymentState =
  | 'created'
  | 'authorized'
  | 'failed'
  | 'captured'
  | 'unclaimed'
  | 'auto-refunded'
  | 'delivered'
  | 'refund-owed'
  | 'refund-pending'
  | 'refunded'
  | 'refunded-by-owner';

export type Payment = {
  paymentId: string;
  userId: string;
  purpose: 'book';
  ref: string;
  amount: PaymentAmount;
  state: PaymentState;
  capturedAt?: number;
};

export type PaymentEventName = 'PaymentConfirmed' | 'PaymentFailed';
/** What a subscriber is given: ids only, never a contact (account-deletion.md). */
export type PaymentEvent = { paymentId: string; ref: string };

export type Item = { topic: string; tierId: string };

export type BillingDeps = {
  now: () => number;
  jobs: Jobs;
  /** Only `quoteById` is used: `pay` charges the quote as `catalog` stored it. */
  catalog: { quoteById: (quoteId: string) => Promise<Quote | null> };
  provider: PaymentProvider;
  /** The `messaging` module in `app`: sends the owner's alert, one email per key. */
  messaging: { send: (address: string, language: string, kind: string, params: Record<string, unknown>, options: { key: string }) => Promise<unknown> };
  config: { OWNER_ALERT_EMAIL: string };
};

const EVENT_NAMES: readonly string[] = ['PaymentConfirmed', 'PaymentFailed'];
/** The states a capture may still move a payment out of: a capture after `failed` is Razorpay's late authorization. */
const OPEN_FOR_CAPTURE = ['created', 'authorized', 'failed'];
const OPEN_FOR_FAILURE = ['created', 'authorized'];

const reply = (status: number, what: string) => Response.json({ ok: status < 300, what }, { status });

/** A price `pay` may send: a whole, positive number of INR paise or USD cents. */
const sendable = (price: { minor: unknown; currency: unknown }): price is PaymentAmount =>
  Number.isSafeInteger(price.minor) && (price.minor as number) > 0 && (price.currency === 'INR' || price.currency === 'USD');

/** The quote the caller holds is the quote `catalog` stored, field for field. The caller's copy is never trusted. */
const sameQuote = (given: Quote, stored: Quote): boolean =>
  given.quoteId === stored.quoteId &&
  given.userId === stored.userId &&
  given.tierId === stored.tierId &&
  given.at === stored.at &&
  given.pageRange?.[0] === stored.pageRange[0] &&
  given.pageRange?.[1] === stored.pageRange[1] &&
  given.price?.minor === stored.price.minor &&
  given.price?.currency === stored.price.currency;

const toPayment = (r: Record<string, unknown>): Payment => ({
  paymentId: String(r.payment_id),
  userId: String(r.user_id),
  purpose: r.purpose as 'book',
  ref: String(r.ref),
  amount: { minor: Number(r.minor), currency: r.currency as 'INR' | 'USD' },
  state: r.state as PaymentState,
  ...(r.captured_at === null ? {} : { capturedAt: Number(r.captured_at) }),
});

export async function createBilling({ now, jobs, catalog, provider, messaging, config }: BillingDeps) {
  if (!config?.OWNER_ALERT_EMAIL) throw new Error('billing: OWNER_ALERT_EMAIL is required: a capture held for another amount must reach the owner');
  const subscribers = new Map<string, ((event: PaymentEvent) => Promise<void>)[]>();

  const alertOwner = (reason: string, paymentId: string, rowState: string, providerPaymentId: string | null) =>
    messaging.send(config.OWNER_ALERT_EMAIL, 'en', 'owner-alert', { reason, paymentId, providerPaymentId, rowState }, { key: `alert:${paymentId}:${reason}` });

  /** The event is enqueued in the transaction that records it, so it exists only if that commits (ADR 0002 Decision 3). */
  const publish = (name: PaymentEventName, paymentId: string, ref: string) =>
    jobs.enqueue('billing.events', { event: name, paymentId, ref }, { key: `billing:${name}:${paymentId}` });

  await jobs.defineQueue(
    'billing.events',
    'billing',
    async (payload: { event: string; paymentId: string; ref: string }) => {
      if (!EVENT_NAMES.includes(payload.event)) throw new Error(`billing.events: an entry names the event ${String(payload.event)}, which billing does not publish`);
      for (const handler of subscribers.get(payload.event) ?? []) await handler({ paymentId: payload.paymentId, ref: payload.ref });
    },
    {
      retryLimit: 5000,
      retryDelaySeconds: 60,
      retryBackoff: true,
      retryDelayMaxSeconds: 540,
      concurrency: 2,
      // Its last step: an owner alert naming the event and the ids it carried (ADR 0002 §Queues).
      giveUp: async (payload: { event: string; paymentId: string; ref: string }) => {
        await alertOwner(`${payload.event}-given-up`, payload.paymentId, (await payment(payload.paymentId))?.state ?? 'unknown', null);
      },
    },
  );

  /** Registers a subscriber to a payment event. Subscribers run in the order registered, at least once per event. */
  function on(eventName: PaymentEventName, handler: (event: PaymentEvent) => Promise<void>): void {
    if (!EVENT_NAMES.includes(eventName)) throw new Error(`billing.on: ${String(eventName)} is not an event billing publishes`);
    subscribers.set(eventName, [...(subscribers.get(eventName) ?? []), handler]);
  }

  /**
   * Takes a payment of exactly the quote's price. The quote is read back as `catalog` stored it: one that is unknown, or
   * differs from its stored row in any field, is refused as `quote`; a stored price that is not a whole positive number
   * of INR or USD minor units is refused as `amount`. A refusal sends and records nothing. Never call this inside a
   * `db.tx`: the provider's order is made between two statements of its own (module map rule 9).
   */
  async function pay(purpose: 'book', ref: string, quote: Quote, { item }: { item: Item }): Promise<{ paymentId: string } | { refused: 'quote' | 'amount' }> {
    if (purpose !== 'book') throw new Error(`billing.pay: purpose ${String(purpose)} is not built yet`);
    if (typeof ref !== 'string' || !ref) throw new Error('billing.pay: ref is the order the payment is for, not empty');
    if (typeof item?.topic !== 'string' || typeof item?.tierId !== 'string') throw new Error('billing.pay: item is {topic, tierId}');
    const stored = typeof quote?.quoteId === 'string' ? await catalog.quoteById(quote.quoteId) : null;
    if (!stored || !sameQuote(quote, stored)) return { refused: 'quote' };
    if (!sendable(stored.price)) return { refused: 'amount' };

    const paymentId = `pay_${randomUUID()}`;
    // The intent first, committed; the provider's call after it, outside any transaction (provider-calls.md §The rule).
    await query(
      `insert into billing_payments (payment_id, user_id, purpose, ref, quote_id, minor, currency, item, state, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'created', $9)`,
      [paymentId, stored.userId, purpose, ref, stored.quoteId, stored.price.minor, stored.price.currency, JSON.stringify(item), now()],
    );
    // If this throws, the row stays `created` with no provider order: the provider may have made one all the same, so the
    // payment is not called failed. Nothing moves it until an event names its order or the owner's `recheck` reads it.
    const { providerOrderId } = await provider.createOrder({ paymentId, ref, amount: { minor: stored.price.minor, currency: stored.price.currency } });
    if (typeof providerOrderId !== 'string' || !providerOrderId) throw new Error('billing.pay: the provider made no order id');
    await query('update billing_payments set provider_order_id = $2 where payment_id = $1 and provider_order_id is null', [paymentId, providerOrderId]);
    return { paymentId };
  }

  async function payment(paymentId: string): Promise<Payment | null> {
    if (typeof paymentId !== 'string' || !paymentId) return null;
    const [row] = await query('select * from billing_payments where payment_id = $1', [paymentId]);
    return row ? toPayment(row) : null;
  }

  /** `unclaimed` to `delivered`, once: true for the one caller whose compare-and-set landed. */
  async function claim(paymentId: string): Promise<boolean> {
    if (typeof paymentId !== 'string' || !paymentId) return false;
    const moved = await query(`update billing_payments set state = 'delivered' where payment_id = $1 and state = 'unclaimed' returning payment_id`, [paymentId]);
    return moved.length === 1;
  }

  /** One event, inside one transaction: its id, the payment's move and its published event commit together or not at all. */
  async function apply(event: ProviderEvent): Promise<Response> {
    if (event.outcome === 'completed' && !event.captured) return reply(400, 'a capture that says nothing of its amount');
    // The payment's row lock serializes every event of one payment, so each reads the state the last one left.
    const [row] = await query('select * from billing_payments where provider_order_id = $1 for update', [event.providerOrderId]);
    if (!row) return reply(200, 'not an order of this app');
    const current = toPayment(row);
    const spent = await query('insert into billing_event_ids (event_id, payment_id, at) values ($1, $2, $3) on conflict (event_id) do nothing returning event_id', [event.eventId, current.paymentId, now()]);
    if (!spent.length) return reply(200, 'event already recorded');

    if (event.outcome === 'completed') {
      if (!OPEN_FOR_CAPTURE.includes(current.state)) return reply(200, 'capture does not move the payment forward');
      const captured = event.captured as { minor: number; currency: string };
      if (captured.minor !== current.amount.minor || captured.currency !== current.amount.currency) {
        // Held, never confirmed, never refunded: the owner decides (HANDOFF §Decisions 2026-12-29).
        await query(`update billing_payments set state = 'captured', captured_at = $2 where payment_id = $1`, [current.paymentId, now()]);
        await alertOwner('capture-mismatch', current.paymentId, 'captured', event.providerPaymentId ?? null);
        return reply(200, 'capture held for another amount or currency');
      }
      // Captured and claimable in one step: no reader sees the state between the two.
      await query(`update billing_payments set state = 'unclaimed', captured_at = $2 where payment_id = $1`, [current.paymentId, now()]);
      await publish('PaymentConfirmed', current.paymentId, current.ref);
      return reply(200, 'captured');
    }

    if (!OPEN_FOR_FAILURE.includes(current.state)) return reply(200, 'failure does not move the payment forward');
    await query(`update billing_payments set state = 'failed' where payment_id = $1`, [current.paymentId]);
    await publish('PaymentFailed', current.paymentId, current.ref);
    return reply(200, 'failed');
  }

  /**
   * Whether the caller is inside its own `db.tx`, read once, as the call begins. Read after a failure it would be wrong: the
   * pool may have closed in between, and `db.close()` forgets the pool at once while the caller's transaction keeps its
   * connection until it ends. With no pool open as the call begins there is no caller's transaction to fail into: `tx` below
   * either throws before `apply` writes anything (500), or, if a pool was opened meanwhile, runs `apply` in a transaction
   * of its own, which commits or rolls back whole.
   */
  function inCallersTx(): boolean {
    try {
      return inTx();
    } catch {
      return false;
    }
  }

  /**
   * 2xx for an event handled or already recorded; 400 for one malformed or not the provider's; 500 when it must be sent
   * again, with nothing of it recorded. Never throws, except inside the caller's own `db.tx`: there a 500 would leave the
   * writes `apply` made standing in a transaction that commits, so the error goes to the caller, who alone can roll back.
   */
  async function handleProviderEvent(request: Request): Promise<Response> {
    const callersTx = inCallersTx();
    try {
      const event = await provider.parseEvent(request);
      if (!event) return reply(400, 'not an event of this provider');
      return await tx(() => apply(event));
    } catch (e) {
      if (callersTx) throw e;
      console.error('billing: a provider event could not be recorded; the provider will send it again:', e);
      return reply(500, 'the event could not be recorded; send it again');
    }
  }

  return { pay, payment, claim, handleProviderEvent, on };
}
