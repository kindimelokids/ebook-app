# VERIFY — f02 pay (p6-f02-04)

Failing tests, written before `jobs`, `billing` or the order's acceptance exist. They make `p6-f02-07` and
`p6-f02-11` pass "unchanged" (their AC1). The interfaces are `module-map.md` rows `jobs`, `billing`, `catalog`,
`orders` and A16-A21 (`p6-f02-map-sync`); this suite invents none of its own. What the map did not fix is listed in
§Settled interfaces; the suite keeps event registration and orders' wiring in two helpers of `support.ts`.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Settled interfaces
5. Run
6. Test counts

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
   not captured. Refunds, `refundUnclaimed` included, are not tested here: plan Risk 11 and the scope of `p6-f02-07` and
   `p6-f02-11` put them with `p5-05` (`p6-f09-02-duplicate-and-pending-tests` AC6 holds the claim-or-refund race and the
   refund decision).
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
   sweep once; the sweep runs by itself: it is scheduled every 10 minutes, and an entry on `jobs.lost` (what an
   occurrence enqueues) makes the worker run it, with no hand call; a re-inserted id is skipped; a failure that exhausts
   its tries runs `giveUp` once.
10. **One entry per key, ever**, across racing enqueues and after the entry is done; the payload goes when the entry
    does, the key stays.
11. **No network.** The whole payment path, pay to confirmation, calls `fetch` zero times.
12. **A capture for another amount or currency is never confirmed** (decision a, HANDOFF §Decisions 2026-12-29): the
    payment is recorded `captured` (never `unclaimed`, `delivered` or `refund-*`), nothing is published, it cannot be
    claimed, nothing is refunded (no refund on the payment, no refund row, no entry on `billing.refunds`), and one owner
    alert (`reason: 'capture-mismatch'`, key `alert:<provider key>:capture-mismatch`, the provider key non-empty and never the same for two payments) goes
    out however often the event is sent again; two payments never share a key, or the owner hears of the first only.

## Output contract

Taken from `module-map.md` as it stands (`p6-f02-map-sync`, 2026-12-29): `createJobs({now, role, pollingIntervalSeconds?,
retryDelaySecondsForTests?})` with `defineQueue(name, owner, handler, {retryLimit, retryDelaySeconds, concurrency,
giveUp})` (refused without `retryLimit`), `start`, `stop`, `sweepLost`, `enqueue(name, payload, {runAt?, key?})`;
`createBilling({now, jobs, catalog, provider, messaging, config: {OWNER_ALERT_EMAIL}})` and `createFakeProvider({now, onCall?})` from `billing/index.ts`, with
`pay` → `{paymentId}` or `{refused: 'quote' | 'amount'}`, `payment(id)`, `handleProviderEvent(request) → Response` (outside a caller's `db.tx` it answers 500 and does not throw while `db` is connected; it throws only when `db` is not connected; an event it cannot enqueue is answered, not raised, and the answer is not 2xx),
`claim`, `unclaimed(userId)`, `on(eventName, handler)` for `PaymentConfirmed {paymentId, ref}` and `PaymentFailed {paymentId, ref}`; the owner alert is `messaging.send(OWNER_ALERT_EMAIL, 'en', 'owner-alert', {reason, paymentId, providerPaymentId, rowState}, {key: 'alert:<provider key>:<reason>'})`; `createCatalog({now})`, `seedLocal()`, `quote`,
`quoteById`, `setTier` (every `catalog` call awaited); `createOrders({now, catalog, accounts, billing?, contentPolicy})` (the last is the one assumption, see §Settled interfaces) with
`onPaymentConfirmed`, `onPaymentFailed` (which `app` registers with `billing.on`, A19), `draft(form, {userId})`, `summary(orderId) → {form, quote}`, `accept(orderId, 'money') → {paymentId, quote} | {reshow}`,
`order`, `listFor`; modules export `setup()` where they own tables (A17); tables `billing_payments`, `orders_orders`,
`jobs_keys`, `jobs_lost`; queue `billing.events`; `db.connect/close/tx/query/migrate`. `claim` moves `unclaimed` to
`delivered`. The fake's `webhook(providerOrderId, 'completed' | 'failed' | 'cancelled', {eventId, amount?, currency?}) → Request` and
`orders() → [{providerOrderId, paymentId, ref, amount}]` are the map's.

Static rules asserted: nothing in `jobs` calls `deleteAllJobs`, `deleteQueue`, `deleteQueuedJobs`, `redrive`, `.fail(`,
`includeQueued`, `truncate` or sets `partition: true` (a legitimate `fail` of an active job needs the reviewer's note
and a narrower test); no file outside `jobs/adapters/` imports pg-boss; none outside `billing/adapters/` imports a
payment vendor, and `billing/index.ts` exports only the port's fake from `adapters/`.

Queue settings are read from `pgboss.queue` (columns `retry_limit`, `retry_delay`, `retry_backoff`, `retry_delay_max`,
`expire_seconds`, `retention_seconds`, `deletion_seconds`, `heartbeat_seconds`, `dead_letter`, `partition`, `policy`;
pg-boss 12.43.0). Not covered here, by design: every refund, `billing.refundUnclaimed` included, and receipts (`p5-05`);
Razorpay or PayPal; the pay screen and the order page (the end-to-end walk of `p6-f02-11`); `p6-f02-11` AC5's "the
run command starts a new worker" (no such command yet; the kill-and-resume half is `worker-kill.test.ts`);
the provider's signature on the event route (an architecture gap for `p5-05`, carrier: a new ADR before the Razorpay
adapter, HANDOFF Known gaps).

## Settled interfaces

Rulings of `p6-f02-map-sync` (map rows `billing`, `orders`, `jobs`, `app`; `known-issues-architecture.md` §p6-f02-map-sync,
rows 5-19) that the suite follows:

| What | Ruling | Where it lives |
|---|---|---|
| Registering an event handler | `billing.on(eventName, handler)`; `subscribe` starts the monthly plan | `support.ts` `onBillingEvent` |
| Who wires orders' handlers | `app`; the suite does it as the worker entry will: `billing.on('PaymentConfirmed', orders.onPaymentConfirmed)` and `PaymentFailed`, before `jobs.start()` | `support.ts` `makeOrders` |
| `createOrders` | `createOrders({now, catalog, accounts, billing?})`; `billing` only for `accept` and the handlers | `support.ts` `makeOrders` |
| The topic-check outcome | **Not in the map**, which leaves later cards' instances to `createOrders`' `...`. Chosen as the smallest setup the map allows (`orders` calls `content-policy`, §Allowed calls): `contentPolicy`, a `createContentPolicy({ai, now})` over `ai-text`'s fake adapter that finds every topic clear; `draft` runs the check and keeps its outcome (`p6-f02-05` AC4), so `accept` after `summary` passes a fail-closed check (`p6-f02-10` AC5). `p6-f02-05` builds the seam and should take this name; if it names it otherwise, it changes `support.ts` `makeOrders` and says so | `support.ts` `makeOrders`, `clearTopicCheck` |
| Fake `webhook` | `webhook(providerOrderId, outcome, {eventId, amount?, currency?})`; event id in header `x-fake-event-id` | `support.ts` `deliver`; `billing-pay.test.ts` |
| Owner alert | `createBilling({now, jobs, catalog, provider, messaging, config: {OWNER_ALERT_EMAIL}})`; `messaging.send(address, 'en', 'owner-alert', {reason, paymentId, ...}, {key})` | `support.ts` `makeStack` |
| The sweep's schedule | queue `jobs.lost`, cron `*/10 * * * *`, keys `jobs:lost:<slot>` | `jobs.test.ts` |
| Retry timing in tests | `createJobs({retryDelaySecondsForTests})`, set in every process of a test that waits for a retry | files' `lazyWorld` |
| Setup | `billing.setup()`, `orders.setup()` after `db.connect`; `jobs.start()` keeps its own migration | `support.ts` |

The event payload is the map's: `PaymentConfirmed {paymentId, ref}` and `PaymentFailed {paymentId, ref}` (the suite reads `paymentId` and counts deliveries; any further field is ignored).

The owner alert's key is the map's `alert:<provider key>:<reason>`. Which provider key (billing's own payment id or the provider's payment id) is for `p6-f09-03` to define, so the suite asks of the key a non-empty provider key and a different key for each payment and reason, and not that it hold billing's `paymentId`. The alert's `lang` is `'en'`, `paymentId` is billing's, `providerPaymentId` a non-empty string and `rowState` the held row's state, `'captured'`.

Still the suite's own choice, not in the map: the form builder in `orders-pay.test.ts` (`form`, filled with an author since `p6-f02-18`).

The sweep's schedule is proved twice: `jobs.test.ts` reads the schedule row, feeds `jobs.lost` by hand to show the worker sweeps what it is given, and then lets the schedule send by itself: it brings the 10-minute cron to every minute in `pgboss.schedule` (restored in `finally`) and waits up to 150 seconds for a lost entry's last step with no enqueue and no `sweepLost()` call. A runner built with no scheduler fails that last test (checked by mutant, 2026-12-30). The counts of `jobs_keys` in that file are of one test's own queue (`<queue>:%`), because the schedule's `jobs:lost:<slot>` keys enter the table every 10 minutes.

## Run

```sh
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f02-pay/*.test.ts'
```

That is ADR 0010 Decision 4's command; `npm test` runs the whole project, this suite included. A spawned worker carries
the hook through `execArgv` (Decision 5; `support.ts` `childExecArgv`). Needs a local Postgres 17: the `embedded-postgres` package (started on a
free port in a temp folder) or any Postgres 17 named by `F02_PAY_DATABASE_URL`. `worker-kill.test.ts` waits out ADR
0002's restart bound and takes a few minutes. One worker stack runs per database at a time. No key, no network, no paid
call.

## Test counts

`test(` calls per file, as of `p6-f02-04-pay-tests.m1-gathered` (2026-12-30). This table replaces the counts in the closed
cards' Pre-flight tables (`p6-f02-04-pay-tests` said "about 24", "(8)", "(8)"; those were round 1's, and the fix card
`.f1-refunds-out-and-alert-key` moved them by dropping the two `refundUnclaimed` tests and adding one `jobs.lost`
test and one rule 9 test through `accept`). A loop inside a test is one test.

| File | Tests | Covers |
|---|---|---|
| `billing-pay.test.ts` | 26 | `p6-f02-07` AC2 (21), AC5 (1), f02 AC16 (3), map rule 9 (1) |
| `billing-events.test.ts` | 6 | ADR 0002 Decision 3 (event and record in one transaction) |
| `billing-invariants.test.ts` | 3 | seeded event sequences and the quote amount (invariants 1, 2, 6) |
| `jobs.test.ts` | 20 | `p6-f02-07` AC3 (2), AC4 (7, the sweep's schedule among them), AC5 (2); ADR 0002 (8); map rule 3 (1) |
| `orders-pay.test.ts` | 12 | `p6-f02-11` AC2 (3), AC3 (2), AC4 (6); map rule 9 (1) |
| `worker-kill.test.ts` | 2 | `p6-f02-11` AC5, the kill-and-resume half |
| Total | 69 | |
