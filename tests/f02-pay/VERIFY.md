# VERIFY — f02 pay (p6-f02-04)

Failing tests, written before `jobs`, `billing` or the order's acceptance exist. They make `p6-f02-07` and
`p6-f02-11` pass "unchanged" (their AC1), so the interfaces below are the contract those cards build to. Where a
line says *assumed*, the module map does not fix it: the implementer meets it, or changes it with a note in the
card's handoff log and the same change in the test.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Run

## Fixtures

- **Provider outcomes** on the fake provider only: checkout `completed`, `failed`, `cancelled`; a capture after
  `failed` (Razorpay's late authorisation); a failure or cancel after a capture; the same event delivered 2, 3, 10
  times, one after another and at once; one event id reused for another payment; a second capture under a new id.
- **Ugly event requests**: not JSON, empty body, no event-id header, empty event-id header, JSON with no payment, a
  600 KB Devanagari body, an event for a provider order the app never created.
- **Ugly amounts** (a quote whose price was tampered with): 0, -2300, 2350.5, NaN, Infinity, `MAX_SAFE_INTEGER + 2`,
  `"2300"`, currency `EUR`, no currency, no price, null price; a caller-written price of 1 paise on a real quote.
- **Money, the realistic middle**: seed prices (Basic 24-50 pages Rs 23 = 2300 paise / $0.96 = 96 cents; Premium
  24-300 pages Rs 122 = 12200 / $2.14 = 214); the admin raising Basic to Rs 30 / $1.20 after the quote, and lowering
  Premium to Rs 50 / $1.00; a retry after a failed payment (new payment, new provider order, same amount).
- **Transactions**: a capture or failure handled inside a caller's `db.tx` that then rolls back; the same event id
  redelivered afterwards; a subscriber that fails once; a job whose worker is killed with SIGKILL; a capture while no
  worker runs.
- **Jobs**: a first run still going when its retry starts (the retry waiting an hour; the retry already running); a
  handler that fails once, and one that always fails; a waiting row deleted outside `jobs`; a row deleted and
  inserted again under the same id; ten racing enqueues of one key; a key reused after its entry finished; an empty
  database; every ADR 0002 queue's settings.
- **Orders**: a Basic course of 30 pages, English; a 48-page order whose topic is 300 Devanagari letters with two
  extras (kept as entered after a failure); the same order paid twice (a second tab).

## Invariants

Each is asserted for every input of its test, not for one example. The random ones run five seeds (1, 7, 42, 2026,
20261229); a failure prints the seed and the event sequence.

1. **One confirmation.** For any order, repetition and overlap of provider events, a payment ends `unclaimed` iff a
   capture event arrived, `failed` iff only failures did, `created` iff none; `PaymentConfirmed` reaches its
   subscriber exactly once for a captured payment and never for any other.
2. **Failure never follows capture.** After a capture no failure moves the payment back or is announced; a failure
   before a capture is announced once however many followed.
3. **An event id is spent once.** A recorded provider event id does nothing, on any later delivery, and a different
   body under it is not an event. A rolled-back transaction does not spend it.
4. **Claim once.** `billing.claim` is true once per payment under any number of racing callers, never for a payment
   not captured, and never together with `refundUnclaimed` (of a race, exactly one wins).
5. **Nothing between commit and delivery.** An event published in a `db.tx` that rolls back is never delivered, leaves
   no job and no key; one that commits is delivered. No provider call runs while a transaction is open (map rule 9).
6. **The amount is the quote's**, in whole minor units, for any tier, page count and currency, whatever the current
   price; a capture never changes the recorded amount; an amount that is not a whole positive number of INR or USD is
   refused before anything is sent or recorded; a tampered quote is refused or charged as stored.
7. **One order or none.** However many confirmations, redeliveries, retries and second payments, an order is accepted
   at most once, by the payment it claimed; a failed or cancelled payment accepts nothing and keeps every field as
   entered; no payment is captured without its order accepted or held unclaimed (f02 AC26, AC28).
8. **A job ends through its last step or its success, never both, never neither.** A success whose attempt was moved
   (to `retry`, or to a running retry) deletes nothing and runs no `giveUp`; a deleted waiting row is recovered by the
   sweep once; a re-inserted id is skipped; a failure that exhausts its tries runs `giveUp` once.
9. **One entry per key, ever**, across racing enqueues and after the entry is done; the payload goes when the entry
   does, the key stays.
10. **No network.** The whole payment path, pay to confirmation, calls `fetch` zero times.

## Output contract

*Module map* (fixed): `billing.pay(purpose, ref, Quote, {item})`, `payment(id)`, `handleProviderEvent`, `claim`,
`refundUnclaimed`, `unclaimed(userId)`; events `PaymentConfirmed`, `PaymentFailed`; queue `billing.events`;
`jobs.defineQueue/enqueue/step`, keys, `runAt`; `db.tx/query/migrate`; `catalog.quote/setTier`;
`orders.draft/accept/order/listFor`; tables `billing_payments`, `jobs_keys`, `jobs_lost` (ADR 0002).

*Assumed* (not in the map; listed so a reviewer can accept or change them):

| Where | Assumed |
|---|---|
| `jobs/index.ts` | `createJobs({now, role: 'web' \| 'worker' = 'worker', pollingIntervalSeconds, retryDelaySecondsForTests?})` resolves to `{defineQueue(name, owner, handler(payload), {giveUp(payload), retryLimit, retryDelaySeconds, concurrency}), enqueue(name, payload, {runAt?: Date, key?}), step, start(), stop(), sweepLost()}`. `web` only enqueues (no supervision, no `work()`); `worker` supervises and runs every handler; `start()` installs pg-boss's schema, then runs `jobs`' migration, and is safe to run twice. `defineQueue` without a retry limit is refused. `sweepLost()` runs one pass of the `jobs_lost` sweep. `retryDelaySecondsForTests` replaces every queue's retry delay (a test-only option; ADR settings apply without it). |
| `billing/index.ts` | `createBilling({now, jobs, catalog, provider})`; `pay` resolves `{paymentId}` or `{refused: reason}`; `payment(id)` is `{paymentId, userId (the quote's), purpose, ref, amount: {minor, currency}, state, capturedAt?}` or `null`; `handleProviderEvent(request: Request)` resolves a `Response` (2xx for a handled or repeated event, not 2xx for a malformed one, never throws) and may run inside a caller's `db.tx`; `subscribe(eventName, handler(event))`, an event is `{paymentId, ref, ...}`; `claim` and `refundUnclaimed` return `false` for an unknown id. States used: `created`, `failed`, `unclaimed`; a claimed payment is none of them nor `refund-*`. |
| `billing/adapters/fake/index.ts` | `createFakeProvider({now, onCall?})` with `orders()` → `[{providerOrderId, paymentId, ref, amount: Money}]` (what `pay` sent), `webhook(providerOrderId, 'completed' \| 'failed' \| 'cancelled', {eventId}) → Request` (the app's own event route's request, a new one each call; `cancelled` is a failure), and `onCall(what)` run at every provider call, with no transaction open. |
| `catalog/index.ts` | as `p6-f02-03`: `createCatalog({now})`, `seedLocal()`, `quote(userId, spec, currency) → {quoteId, tierId, price: Money, ...}`, `setTier(id, {maxPages, prices: {INR, USD}, imageCount, chapterCap}, {by})`. Each may be sync or async. |
| `orders/index.ts` | `createOrders({now, catalog, billing, jobs, accounts})` registers orders' handlers for `PaymentConfirmed` and `PaymentFailed` itself; `draft(form, {userId}) → {orderId} \| {refused}`; `summary(orderId) → {form, quote}` (the form as entered; the quote seen, held while the order is unchanged); `accept(orderId, 'money')` starts the payment on the held quote; `order(orderId)` is `null` until accepted; `listFor(userId)`. The index must load under plain Node: no `.tsx` re-export (the current `index.ts` re-exports a screen). |
| `src/modules/jobs/adapters/pg-boss/` | the only place that names pg-boss; none of `deleteAllJobs`, `deleteQueue`, `deleteQueuedJobs`, `redrive`, `.fail(`, `includeQueued`, `partition: true`, `truncate` appears in `jobs` (a legitimate `fail` of an active job needs the reviewer's note and a narrower test). |
| Queue settings | read from `pgboss.queue` (columns `retry_limit`, `retry_delay`, `retry_backoff`, `retry_delay_max`, `expire_seconds`, `retention_seconds`, `deletion_seconds`, `heartbeat_seconds`, `dead_letter`, `partition`, `policy`; checked against pg-boss 12.43.0). |

Not covered here, by design: refunds and receipts (`p5-05`); a second payment's refund (`billing.refundUnclaimed`
is called only to show it races with `claim`); Razorpay or PayPal; the pay screen and the order page (an end-to-end
walk of `p6-f02-11`); `p6-f02-11` AC5's "the run command starts a new worker" (the command does not exist; the
kill-and-resume half is `worker-kill.test.ts`); a capture whose amount differs from the payment's (no rule in ADR
0001 or the map says what to do: the recorded amount is asserted unchanged, nothing more).

## Run

```sh
cd ebook-app
node --test --test-concurrency=1 tests/f02-pay/*.test.ts
```

Needs a local Postgres 17: the `embedded-postgres` package (added by `p6-f02-02`, started by `support.ts` on a free
port in a temp folder), or any Postgres 17 named by `F02_PAY_DATABASE_URL`. `npm test` globs `test/` only; the
implementer of `p6-f02-07` widens it. `worker-kill.test.ts` waits out ADR 0002's 22 s restart bound and takes about a
minute. No key, no network, no paid call.
