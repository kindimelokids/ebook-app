// The payment port: what `billing` needs of a provider, in `billing`'s own types. An adapter (the fake, later Razorpay's)
// speaks the vendor's protocol behind it; no vendor type appears here or in `index.ts` (ADR 0001 Decision 5).

export type PaymentAmount = { minor: number; currency: 'INR' | 'USD' };

/** What a provider event says, once its authenticity is checked and its body read. */
export type ProviderEvent = {
  /** Unique per event: the provider's retries of one event carry one id. */
  eventId: string;
  providerOrderId: string;
  /** `cancelled` is a failure. */
  outcome: 'completed' | 'failed' | 'cancelled';
  /** What the provider says it captured; always present on `completed`. */
  captured?: { minor: number; currency: string };
  providerPaymentId?: string;
};

export type PaymentProvider = {
  /** Makes the provider's order for a payment. `paymentId` goes with it, so the order can be found again from it. */
  createOrder: (input: { paymentId: string; ref: string; amount: PaymentAmount }) => Promise<{ providerOrderId: string }>;
  /** Reads an event request, or `null` when it is malformed or not the provider's (a bad signature). Never throws. */
  parseEvent: (request: Request) => Promise<ProviderEvent | null>;
};
