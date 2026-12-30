# VERIFY — f09 refunds (p6-f09-01)

Failing tests, written before `billing`'s refunds exist. They make `p6-f09-03`, `p6-f09-04` and `p6-f09-05` pass
"unchanged" (their AC1). The interfaces are `plans/feature-09-payments.md` §Billing interface, `module-map.md` rows
`jobs` and `billing`, and `architecture/provider-calls.md`. What those leave open is chosen once, in §Settled
interfaces, and lives in `support.ts`. The fake provider only: no key, no network, no real money.

## INDEX
1. [Fixtures](#fixtures)
2. [Invariants](#invariants)
3. [Output contract](#output-contract)
4. [Settled interfaces](#settled-interfaces) — the fake's refund surface and call names, the schedule slot, `resolveRefund`'s answer and refusal order, the alert reasons, a close that waits, the reissue's trigger, the nudge, the owner's id
5. [Which test is whose](#which-test-is-whose)
6. [Run](#run)

## Fixtures

- **Payments**: per-book payments taken with `billing.pay` on seed prices (Basic Rs 23 = 2300 paise, $0.96 = 96
  cents) and captured through the fake's signed `completed` event; then `unclaimed`, `delivered` (claimed) or
  `captured` (a capture for another amount, held). Never captured: `created`, `failed`. Unknown ids: one nobody
  issued, the empty id, Devanagari, 10,000 characters.
- **Provider answers**: every row of provider-calls.md §What each provider answer does, word for word (`support.ts`
  `TEXT`, `OWN_FAULTS`, `OWNER_FAULTS`; `answers.test.ts` `ROWS`, 45 rows), the 6-month 400 included, and the two
  idempotency-key format 400s provider-calls names without a text, quoted from create-normal.md §Additional errors for
  the idempotent flow (https://razorpay.com/docs/api/refunds/create-normal.md, read 2026-12-30); timeouts with and without the refund landing; 500,
  502, 503, the 409 "still in progress"; "duplicate receipt" with ours pending, processed or failed; "fully refunded"
  by us or by the dashboard; a USD payment refused for its PayPal balance, and any other USD text.
- **Ugly answers**: an empty description, a Devanagari one, 5,000 characters, a 422, a text Razorpay never published.
- **Ugly receipts at the provider**: `rf-<id>-10` after `rf-<id>-9` (numeric, not lexical), a gap (`-5` → `-6`),
  `rf-<id>-1x`, `rf-<id>-`, `rf-<id>--3`, an Arabic-Indic digit, upper case, another payment's `rf-…-7`.
- **Time**: an injected clock from 2027-01-10 09:00 UTC, moved only forward; the fake's `created_at` set so the age
  mark lands one minute before or after now; each bound (24 hours `owed`, 24 hours `closing`, 7 days `owner-fix`, the
  age mark) asserted one minute before and one minute after its edge. Timed duties run by calling the handler billing
  gave `jobs.schedule`, with a slot, never by pg-boss's cron.
- **Faults**: a deciding transaction that rolls back; a write to `billing_refunds` refused after the provider call (a
  trigger armed inside the entry's **refund** call, so a write between its read and that call, such as a claim or a
  raised attempt, still lands); a lost `refund.processed`; the same refund event under one id three times and under a
  new id; two entries for one row running at once; the owner's close landing inside an entry's read, and inside its
  refund call (after any re-check: the POST in flight), that call held open up to 5 s for the close's answer and then
  let go (§Settled interfaces, a close that waits); revoked keys on the close's first read, on the note write and
  on the read-back; four timeouts on one key, then refusals, against the failure bound.
- **Isolation**: a test whose expectation depends on which rows exist runs in a file of its own (one database per
  file): the close race, and both capture-nudge tests (`capture-nudge*.test.ts`), whose refused rows are the oldest.
  A test that walks several rows through a sweep makes each row only once the one before has drained, so no sweep
  takes a row of a later step (`owner.test.ts`, the reissue test; m1-gathered round 1 Low 4).
- **Random**: seeds 1, 7, 42 (commit or rollback mixes) and 1, 7, 42, 2026 (answer sequences, sweeps, daily runs,
  captures and refund events); a failure prints its seed.

## Invariants

Asserted by `invariants.test.ts` for every payment it touches, and in part by every other file.

1. **No provider call inside a `db.tx`.** At every call the fake runs `onCall`, which records `db.inTx()` in the
   caller's context; a second connection counts open transactions at a quiet call (map rule 9).
2. **A lost decision makes no refund.** `refund` in a transaction that rolls back leaves no `billing_refunds` row, no
   entry on `billing.refunds`, no `rf-<id>-…` key and no provider call; a later decision starts at attempt 1.
3. **The provider key** on header and `receipt` is `rf-<paymentId>-<attempt>`, the same on both; attempts never go
   back; a failed receipt is never sent again (checked against snapshots of the provider's `failed` receipts: no call
   made after a snapshot carries one, whatever the fake answered it); the attempt is raised past every `failed`
   receipt the provider lists.
4. **Refunded at most once**: never two live (not `failed`) refunds at the provider for one payment, whether two
   entries run at once, `refund.processed` is redelivered, or the process crashes after the call and before its record.
5. **The payment follows its row**: `owed`, `refused`, `owner-fix`, `stopped`, `closing` → `refund-owed`; `pending` →
   `refund-pending`; `processed` → `refunded`, and only with a processed refund at the provider; `closed-by-owner` →
   `refunded-by-owner`, never with a live refund through Razorpay.
6. **A stopped row is never sent again**: not by the sweep, the daily job, a capture nor an event.
7. **One alert per situation**: first failure, first refusal, owner-fix, stop, 24 hours owed, 24 hours closing, close
   note found. Per payment, with no owner's call between, each reason is alerted at most once and is one of the seven
   ids; counted by reason, so a key that changes with each attempt does not hide a repeat. `assertInvariants` checks it
   for every payment it touches; `sweep-and-stop.test.ts` drives one row refused three times under three keys.

## Output contract

- `billing.refund(paymentId) → 'decided' | 'already' | 'not-captured'`, inside the caller's `db.tx`; enqueues on
  `billing.refunds` under `rf-<paymentId>-1:decided` in that transaction.
- `billing.payment(paymentId).refund` is `{state, attempt, updatedAt}`, plus `ownerCall: {ownerId, call: 'reissue' |
  'close', at}` once the owner has called on the row (its last call), and nothing else; `updatedAt` and `at` ISO 8601
  UTC strings (plan §Billing interface: every time).
- Job keys on `billing.refunds`: `<provider key>:sweep:<slot>`, `<provider key>:day:<YYYY-MM-DD>`,
  `<provider key>:cap:<capture event id>`, `<provider key>:close:<close time>`; `<provider key>` the row's current
  attempt.
- `billing.handleProviderEvent(request)` answers 2xx to `refund.processed` and `refund.failed`, handled or already
  recorded, ours or not.
- `billing.payments({refundRows: 'owner'})` → a list with one entry per `stopped`, `owner-fix` or `closing` row,
  holding its payment id, its row state and its first alert time (ISO 8601).
- `billing.resolveRefund(paymentId, {reissue: true} | {closedOutside: note}, ownerId)` resolves to `{state, ...}` on
  success (`state` the row's new state: `owed` after a reissue, `closing` after a close; no `refused` key), or to
  `{refused: 'not-found' | 'state' | 'in-flight'}` on a refusal, which changes nothing and never throws (§Settled
  interfaces). The reasons are checked in that order: the first that applies is the answer. Every refusal test asserts
  the `refused` key and its reason.
- The owner alert: `messaging.send(OWNER_ALERT_EMAIL, 'en', 'owner-alert', {reason, paymentId, providerPaymentId,
  rowState}, {key: 'alert:<provider key>:<reason>'})`; the `close-note-found` alert carries a fifth param, `closedAt`,
  the note's value (the close time).
- The close note at the provider: `notes.rf_closed_by_owner`, whose value is the `<close time>` of the `:close:` key.
- Queue `billing.refunds` reads back from `pgboss.queue`: retry limit 20, delay 60 s, backoff, cap 540 s, retention
  10 years, expiry 900 s, heartbeat 10 s, deletion 0, dead letter `jobs.giveup`, not partitioned (ADR 0002 §Queues).
- Schedules read back from `pgboss.schedule`: `*/10 * * * *` and `0 0 * * *`, both UTC, besides `jobs.lost`.

## Settled interfaces

Choices the plan and map leave open, made here once. If an implementer card names one otherwise, it changes the one
helper in `support.ts` that holds it and says so on its card.

| What | Choice | Where |
|---|---|---|
| The fake's refund surface (test-only, beside `orders()` and `webhook()`) | `script(op: 'refund' \| 'read' \| 'notes', paymentId, answers)`; `refundCalls(paymentId) → [{paymentId, idempotencyKey, receipt, amount}]` (every create call that reached it); `refunds(paymentId) → [{refundId, receipt \| null, amount, status}]`; `placeRefund(paymentId, {receipt, status, amount?}) → refundId` (a refund not made by this call: the dashboard's, or ours whose record was lost); `setPayment(paymentId, {status?, createdAt?, notes?})`; `providerPayment(paymentId) → {status, createdAt, notes, …}`; `settleRefund(refundId, 'processed' \| 'failed', {eventId}) → Request` (moves it, then the signed `refund.*` event) | `support.ts` `fakeApi` and the helpers after it |
| A scripted answer | `'pass'` (the fake's own behaviour); `{status}`; `{error: {status, description}, applied?}`; `{timeout: true, applied?}`. `applied: {status, by: 'app' \| 'dashboard', amount?}` makes a refund first (for `notes`, `true`: the note was written). Answers are used in order; **the last one stays in force** | `support.ts` `Answer` |
| The fake's own behaviour | the same key and body replay the first answer; a receipt already used answers "Duplicate receipt found…"; a payment it does not show captured answers "The payment status should be captured…"; otherwise a refund `pending`. A `completed` event it built marks the payment captured; `createdAt` is its order's time | — |
| The fake's call names (round 1 Medium 8) | At every provider call the fake runs `onCall(what)` before it answers. `what` is `'read'` for the payment read, `'refund'` for a refund create, `'notes'` for the notes write (the `script` op names); any other call (the list of refunds, say) runs it too, under a name of 03's choosing. Checked: the `onCall('refund')` count equals the fake's own `refundCalls` log, and each entry and close step reports its reads and its note write | `support.ts` `ON_CALL`, `onCallsSince` |
| Which `read` is scripted | `read` is the payment read (`GET /v1/payments/:id`, its notes included), every time it is made: the close's first read, then its read-back | `owner.test.ts` |
| `jobs.schedule(name, cron, handler)` | billing's `jobs` instance records each call; the test calls `handler(slot)`. Only `startup.test.ts` passes it on to the real `jobs`. The slot is the occurrence's ISO 8601 UTC time (`2027-01-10T09:10:00.000Z`); the daily key's date is its first ten characters | `support.ts` `sweep`, `daily` |
| Schedules told apart | by cron, not by name | `support.ts` `scheduleOf` |
| The words of an alert reason | `languages.t('owner-alert.<reason>', 'en')` | `alerts.test.ts` |
| The seven alert reason ids (so 03 can add the words for all seven, and its own test can check them) | `refund-failed` (first failure), `refund-refused` (first refusal), `owner-fix`, `stopped`, `owed-24h`, `closing-24h`, `close-note-found` | `support.ts` `REASONS` |
| `resolveRefund`'s answer (round 1 High 1; coordinator decision, owner-delegated 2026-12-30, recommended option) | Success: `{state, ...}`, `state` the row's new state, no `refused` key. Refusal: `{refused: <reason>}`, never a throw for a business refusal, nothing changed. The reasons, the whole list: `not-found` (no such payment, or it has no refund row), `state` (the row is not `stopped` or `owner-fix`: `owed`, `refused`, `pending`, `processed`, `closing`, `closed-by-owner`), `in-flight` (a refund entry of this row is past its read and its answer not yet recorded, so a close now could be followed by a refund). A screen treats only a success-shaped answer as done | `support.ts` `REFUSALS`, `expectRefused`, `expectResolved` |
| The order of the refusal reasons (round 2 Low 3; owner-delegated 2026-12-30, recommended option) | `not-found`, then `state`, then `in-flight`. A row that is not `stopped` or `owner-fix` answers `state` even while an entry or a close step of it is in flight; `in-flight` is only ever the answer on a `stopped` or `owner-fix` row | `owner.test.ts`, `close-race.test.ts` |
| A close that waits for an entry in flight (m1-gathered round 1 Low 3) | 05 may refuse at once (`in-flight`) or wait for the entry (a lock it holds around its provider call, never a `db.tx`: invariant 1) and then answer by the row's new state. The close-race hook holds the entry's call open up to 5 s for the close's answer, then lets it go; once the entry has drained, the close has 15 s more to answer. A close that never answers fails as a hang, not as a broken invariant 1 | `close-race.test.ts` `HOLD_MS`, `ANSWER_MS` |
| What follows a reissue (round 1 Medium 5; owner-delegated 2026-12-30, recommended option) | The reissued row is `owed`; the next 10-minute sweep sends it, under `<provider key>:sweep:<slot>`, as provider-calls §Keys lists. No new trigger key and no provider call in the owner's request: the suite runs the sweep after every reissue. A build that also sends it at once passes; it would first need its key listed in provider-calls §Keys | `owner.test.ts` `nextSweep` |
| How many refused rows a capture nudges, and which is oldest (round 1 Medium 4; m1-gathered round 1 Medium 2; owner-delegated 2026-12-30, recommended option) | p6-f09-04's choice, at least one: the oldest `refused` row is always among them. **Oldest** is the earliest `created_at` of the refund row (its decision), never when it was last tried or refused: a capture nudges every refused row it takes, so those tie. The capture tests run in files whose only refused rows are their own, created an hour apart | `capture-nudge*.test.ts` |
| The owner's id (05 AC2/AC3 "with the owner's id"; round 1 Low 12; owner-delegated 2026-12-30, recommended option) | `billing.payment(id).refund.ownerCall` = `{ownerId, call: 'reissue' \| 'close', at}`, the row's last owner call, kept for the row's life; absent until the owner calls | `support.ts` `ownerCallOf`; `owner.test.ts` `assertOwnerCall` |
| The close time on the close-note alert (round 1 Low 11; owner-delegated 2026-12-30, recommended option) | `params.closedAt`, the note's value, beside the four params the plan lists; only on `close-note-found` | `support.ts` `alertsFor` |
| Which refund rows exist | read through `billing.payment(id).refund`; only "no row" is read from the table `billing_refunds` (the map's) | `decide.test.ts`, `invariants.test.ts` |
| A "failed" receipt found by a read | a failure of the row: alerted at the first, as `refund.failed` | `answers.test.ts` |

## Which test is whose

Every test's name starts with the card that makes it pass, and each passes when that card ends, with the cards before
it done (03, then 04, then 05). A test of a later card fails first on the earliest card still missing (03's
`billing.refund`, the fake's `script`), then on its own card's call. No test named for 03 needs the sweep, the daily
job or `resolveRefund`.

| Card | Tests |
|---|---|
| `p6-f09-03` | `decide` (AC2); `issue` (AC3, AC4); `alerts` first test (AC5: the seven reasons' words, and the three alerts 03 raises); `startup` first test (AC5: start-up refusal, `billing.refunds` settings); `invariants`: no call in a `db.tx`, rollback, redelivered `refund.processed`, crash after the call (this card's AC2) |
| `p6-f09-04` | `sweep-and-stop` (AC2-AC5, regression steps 3-6; a refusal repeated by the daily retry, alerted once); `capture-nudge` (AC2: the oldest refused row); `capture-nudge-past-mark` (AC5: regression steps 1-2); `startup` second test (AC5: schedules); `answers` (this card's AC3: 03 builds the rows that do not stop, 04 the stop rows, so the table passes when 04 ends); `invariants`: two entries for one row at once (the second is the sweep's), the seeded sequences (this card's AC2) |
| `p6-f09-05` | `owner` (AC2-AC5, regression step 8, step 7's not-erased variant, the owner's id); `close-race` (AC4: the close inside the entry's read, and inside its refund call); `alerts` second test (03 AC5's seven situations end to end) |

## Run

```sh
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f09-refund/**/*.test.ts'
```

ADR 0010 Decision 4's command. Needs a local Postgres 17: `test/helpers/pg.ts` starts one embedded cluster per run
(the `embedded-postgres` package), one database per file. About 2 minutes while the suite fails; longer once refunds run.
No key, no network, no paid call.
