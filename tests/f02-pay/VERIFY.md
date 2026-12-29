# VERIFY — f02 pay (p6-f02-04)

Failing tests, written before `jobs`, `billing` or the order's acceptance exist. They make `p6-f02-07` and
`p6-f02-11` pass "unchanged" (their AC1). The interfaces are `module-map.md` rows `jobs`, `billing`, `catalog`,
`orders` and A16-A21 (`p6-f02-map-sync`); this suite invents none of its own. What the map did not fix is listed in
§Open interfaces, and the suite keeps each behind one helper in `support.ts`.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Open interfaces
5. Run

## Fixtures

- **Provider outcomes** on the fake provider only: checkout `completed`, `failed`, `cancelled`; a capture after
  `failed` (Razorpay's late authorisation); a failure or cancel after a capture; the same event delivered 2, 3, 10
  times, one after another and at once; one event id reused for another payment; a second capture under a new id.
- **Ugly event requests**: not JSON, empty body, no event-id header, empty event-id header, JSON with no payment, a
  600 KB Devanagari body, an event for a provider order the app never created; a capture for 1 paisa, 2299, 230000,
  0 paise, or the right figure in the other currency (decision a below).
- **Ugly quotes** (`pay` answers `{refused: 'quote'}`): price 0, -2300, 2350.5, NaN, Infinity, `MAX_SAFE_INTEGER + 2`,
  `"2300"`, currency `EUR`, none, null; a caller-written price of 1 paise; another currency, user, tier; a quote id
  nobody issued; no quote id.
- **Money, the realistic middle**: seed prices (Basic 24-50 pages Rs 23 = 2300 paise / $0.96 = 96 cents; Premium
  24-300 pages Rs 122 = 12200 / $2.14 = 214); the admin raising Basic to Rs 30 / $1.20 after the quote, and lowering
  Premium to Rs 50 / $1.00, each set a minute after the last on the fake clock and put back in `finally`; a retry after a
  failed payment (new payment, new provider order, same amount).
- **Transactions and faults**: a capture or failure handled inside a caller's `db.tx` that then rolls back, its id sent
  again afterwards; an enqueue refused by the database while billing holds no caller transaction (a trigger on
  `pgboss.job`); a write to `orders_orders` refused after the claim (a trigger); a subscriber that fails once; a job whose
  worker is killed with SIGKILL; a capture while no worker runs.
- **Jobs**: a first run still going when its retry starts (the retry waiting an hour; the retry already running); a
  handler that fails once, and one that always fails; a waiting row deleted outside `jobs`; a row deleted and
  inserted again under the same id; ten racing enqueues of one key; a key reused after its entry finished; an empty
  database; every ADR 0002 queue's settings.
- **Orders**: a Basic course of 30 pages, English; a 48-page order whose topic is 300 Devanagari letters with two
  extras (kept as entered after a failure); the same order paid twice (a second tab); `accept` with no price shown.

## Invariants

Each is asserted for every input of its test. The random ones run five seeds (1, 7, 42, 2026, 20261229); a failure
prints the seed and the event sequence.

1. **One confirmation.** For any order, repetition and overlap of provider events, a payment ends `unclaimed` iff a
   capture event arrived, `failed` iff only failures did, `created` iff none; `PaymentConfirmed` reaches its
   subscriber exactly once for a captured payment and never for any other.
2. **Failure never follows capture.** After a capture no failure moves the payment back or is announced; a failure
   before a capture is announced once however many followed.
3. **An event id is spent once.** A recorded provider event id does nothing, on any later delivery, and a different
   body under it is not an event. A rolled-back transaction does not spend it.
4. **Claim once.** `billing.claim` is true once per payment under any number of racing callers, never for a payment
   not captured, and never together with `refundUnclaimed` (of a race, exactly one wins); `refundUnclaimed` leaves
   `refund-owed`, a refund row `owed`, attempt 1, and the entry `rf-<paymentId>-1:decided`.
5. **The record and its event are one transaction, both ways.** An event published in a `db.tx` that rolls back is
   never delivered and leaves no job and no key; a capture recorded always has its event, so an enqueue that fails
   leaves the capture unrecorded and its provider retry delivers it once. No provider call runs while a transaction is
   open, counted on a separate connection (map rule 9).
6. **The amount is the quote's**, in whole minor units, for any tier, page count and currency, whatever the current
   price; a capture never changes the recorded amount; a quote that differs from its stored row, or whose price is not
   a whole positive number of INR or USD, is refused `{refused: 'quote'}` before anything is sent or recorded.
7. **One order or none.** However many confirmations, redeliveries, retries and second payments, an order is accepted
   at most once, by the payment it claimed; the claim and the acceptance are one transaction (a failed acceptance
   leaves the payment `unclaimed`, and the redelivery accepts it); a failed or cancelled payment accepts nothing and
   keeps every field as entered; no payment is captured without its order accepted or held unclaimed (f02 AC26, AC28).
8. **A failed delivery is delivered again**: the failing subscriber runs a second time, and the payment is claimable once.
9. **A job ends through its last step or its success, never both, never neither.** A success whose attempt was moved
   (to `retry`, or to a running retry) deletes nothing and runs no `giveUp`; a deleted waiting row is recovered by the
   sweep once, which also runs by itself on a 10-minute schedule; a re-inserted id is skipped; a failure that exhausts
   its tries runs `giveUp` once.
10. **One entry per key, ever**, across racing enqueues and after the entry is done; the payload goes when the entry
    does, the key stays.
11. **No network.** The whole payment path, pay to confirmation, calls `fetch` zero times.
12. **A capture for another amount or currency is never confirmed** (decision a, HANDOFF §Decisions 2026-12-29): the
    payment stays unconfirmed (not `unclaimed`, `delivered`, `captured` or `refund-*`), nothing is published, it cannot
    be claimed, nothing is refunded, and one owner alert goes out under one key however often the event is sent again.

## Output contract

Taken from `module-map.md` as it stands (`p6-f02-map-sync`, 2026-12-29): `createJobs({now, role, pollingIntervalSeconds?,
retryDelaySecondsForTests?})` with `defineQueue(name, owner, handler, {retryLimit, retryDelaySeconds, concurrency,
giveUp})` (refused without `retryLimit`), `start`, `stop`, `sweepLost`, `enqueue(name, payload, {runAt?, key?})`;
`createBilling({now, jobs, catalog, provider})` and `createFakeProvider({now, onCall?})` from `billing/index.ts`, with
`pay` → `{paymentId}` or `{refused: 'quote' | 'amount'}`, `payment(id)`, `handleProviderEvent(request) → Response`,
`claim`, `refundUnclaimed`, `unclaimed(userId)`, event subscription; `createCatalog({now})`, `seedLocal()`, `quote`,
`quoteById`, `setTier` (every `catalog` call awaited); `createOrders({now, catalog, billing, accounts})` with
`draft(form, {userId})`, `summary(orderId) → {form, quote}`, `accept(orderId, 'money') → {paymentId, quote} | {reshow}`,
`order`, `listFor`; modules export `setup()` where they own tables (A17); tables `billing_payments`, `orders_orders`,
`jobs_keys`, `jobs_lost`; queue `billing.events`; `db.connect/close/tx/query/migrate`. `claim` moves `unclaimed` to
`delivered`. The fake's `webhook(providerOrderId, 'completed' | 'failed' | 'cancelled', {eventId}) → Request` and
`orders() → [{providerOrderId, paymentId, ref, amount}]` are the map's.

Static rules asserted: nothing in `jobs` calls `deleteAllJobs`, `deleteQueue`, `deleteQueuedJobs`, `redrive`, `.fail(`,
`includeQueued`, `truncate` or sets `partition: true` (a legitimate `fail` of an active job needs the reviewer's note
and a narrower test); no file outside `jobs/adapters/` imports pg-boss; none outside `billing/adapters/` imports a
payment vendor, and `billing/index.ts` exports only the port's fake from `adapters/`.

Queue settings are read from `pgboss.queue` (columns `retry_limit`, `retry_delay`, `retry_backoff`, `retry_delay_max`,
`expire_seconds`, `retention_seconds`, `deletion_seconds`, `heartbeat_seconds`, `dead_letter`, `partition`, `policy`;
pg-boss 12.43.0). Not covered here, by design: refunds beyond the row `refundUnclaimed` writes, and receipts (`p5-05`);
Razorpay or PayPal; the pay screen and the order page (the end-to-end walk of `p6-f02-11`); `p6-f02-11` AC5's "the
run command starts a new worker" (no such command yet; the kill-and-resume half is `worker-kill.test.ts`);
the provider's signature on the event route (an architecture gap for `p5-05`, carrier: a new ADR before the Razorpay
adapter, HANDOFF Known gaps).

## Open interfaces

Not in the map, or in dispute at map-sync round 1; each is behind one helper, so a ruling is a one-line change.

| What | Assumed here | Where it lives |
|---|---|---|
| Name of billing's event subscription | `billing.subscribe(eventName, handler)`, `PaymentConfirmed` / `PaymentFailed` | `support.ts` `onBillingEvent` |
| Who registers orders' handlers, and `createOrders`'s dependencies | `createOrders({now, catalog, billing, accounts})` registers its own | `support.ts` `makeOrders` |
| Event payload | `{paymentId, ref, ...}` | `support.ts` subscribers |
| Fake `webhook` extra options | `{amount?, currency?}` to make a capture of another amount (decision a) | `support.ts` `deliver` |
| Owner alert injection | `createBilling({..., messaging: {send}, config: {OWNER_ALERT_EMAIL}})`; the call `send(ownerAddress, 'en', 'owner-alert', {reason, paymentId, ...}, {key})` as the map's `billing` row has it | `support.ts` `makeStack` |
| Header of the fake's event id | a name containing `event-id` | `billing-pay.test.ts` malformed events |
| Retry timing in tests | `createJobs({retryDelaySecondsForTests})` (in the map), set in every process of a test that waits for a retry | files' `lazyWorld` |
| Schedule of the sweep | a `pgboss.schedule` row named `jobs.*` with cron `*/10 * * * *` | `jobs.test.ts` |

## Run

```sh
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f02-pay/*.test.ts'
```

The loader is `p6-f02-01-order-form.m1-gathered` AC20's (it lets `orders/index.ts` load); `npm test` runs the whole
suite once that card's AC19 glob is on main, and then also this one. A spawned worker carries the loader through
`execArgv` (`support.ts` `childExecArgv`). Needs a local Postgres 17: the `embedded-postgres` package (started on a
free port in a temp folder) or any Postgres 17 named by `F02_PAY_DATABASE_URL`. `worker-kill.test.ts` waits out ADR
0002's restart bound and takes a few minutes. One worker stack runs per database at a time. No key, no network, no paid
call.
