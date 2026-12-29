import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PaymentAmount, PaymentProvider, ProviderEvent } from '../../provider.ts';

// The local stand-in for a payment provider (ADR 0001 Decision 5): no network, no key, no real money. Its events are
// signed, as a real provider's are, so a request that is not its own is refused the way a forged one would be.

const OUTCOMES = ['completed', 'failed', 'cancelled'] as const;
type Outcome = (typeof OUTCOMES)[number];
const EVENT_ID_HEADER = 'x-fake-event-id';
const SIGNATURE_HEADER = 'x-fake-signature';
/** The route the fake's events are built for: the app's own event route, which `p6-f02-11` adds. */
const EVENT_URL = 'http://localhost/api/billing/events';

export type FakeOrder = { providerOrderId: string; paymentId: string; ref: string; amount: PaymentAmount };
export type FakeProvider = PaymentProvider & {
  /** What `pay` sent, in order. */
  orders: () => FakeOrder[];
  /** The request the fake's provider would post for a checkout's outcome. `amount` and `currency` are the captured ones, by default the order's. */
  webhook: (providerOrderId: string, outcome: Outcome, options: { eventId: string; amount?: number; currency?: string }) => Request;
};

export function createFakeProvider({ now, onCall }: { now: () => number; onCall?: (what: string) => void | Promise<void> }): FakeProvider {
  const orders: FakeOrder[] = [];
  const secret = randomBytes(32);
  const sign = (eventId: string, body: string): string => createHmac('sha256', secret).update(`${eventId}.${body}`).digest('hex');

  async function createOrder({ paymentId, ref, amount }: { paymentId: string; ref: string; amount: PaymentAmount }) {
    await onCall?.('createOrder');
    const providerOrderId = `order_fake_${randomUUID()}`;
    orders.push({ providerOrderId, paymentId, ref, amount: { minor: amount.minor, currency: amount.currency } });
    return { providerOrderId };
  }

  function webhook(providerOrderId: string, outcome: Outcome, { eventId, amount, currency }: { eventId: string; amount?: number; currency?: string }): Request {
    const order = orders.find((o) => o.providerOrderId === providerOrderId);
    const captured = order ? { minor: amount ?? order.amount.minor, currency: currency ?? order.amount.currency } : amount === undefined || currency === undefined ? undefined : { minor: amount, currency };
    const body = JSON.stringify({ providerOrderId, outcome, providerPaymentId: `pay_fake_${eventId}`, at: now(), ...(captured ? { captured } : {}) });
    return new Request(EVENT_URL, { method: 'POST', headers: { 'content-type': 'application/json', [EVENT_ID_HEADER]: eventId, [SIGNATURE_HEADER]: sign(eventId, body) }, body });
  }

  async function parseEvent(request: Request): Promise<ProviderEvent | null> {
    try {
      const eventId = request.headers.get(EVENT_ID_HEADER);
      const given = request.headers.get(SIGNATURE_HEADER);
      if (!eventId || !given) return null;
      const body = await request.text();
      const want = Buffer.from(sign(eventId, body), 'hex');
      const got = Buffer.from(given, 'hex');
      if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
      const parsed: unknown = JSON.parse(body);
      if (typeof parsed !== 'object' || parsed === null) return null;
      const { providerOrderId, outcome, captured, providerPaymentId } = parsed as Record<string, unknown>;
      if (typeof providerOrderId !== 'string' || !providerOrderId || !OUTCOMES.includes(outcome as Outcome)) return null;
      const event: ProviderEvent = { eventId, providerOrderId, outcome: outcome as Outcome };
      if (typeof providerPaymentId === 'string') event.providerPaymentId = providerPaymentId;
      if (captured !== undefined) {
        const c = captured as { minor?: unknown; currency?: unknown } | null;
        if (!c || !Number.isSafeInteger(c.minor) || (c.minor as number) < 0 || typeof c.currency !== 'string' || !c.currency) return null;
        event.captured = { minor: c.minor as number, currency: c.currency };
      }
      // A capture that does not say what it captured cannot be checked against the payment: not an event.
      if (outcome === 'completed' && !event.captured) return null;
      return event;
    } catch {
      return null;
    }
  }

  return { createOrder, parseEvent, orders: () => orders.map((o) => ({ ...o, amount: { ...o.amount } })), webhook };
}
