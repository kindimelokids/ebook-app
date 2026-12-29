# VERIFY — f03 generation: attempts, deadlines, events, save (p6-f03-08)

Failing tests, written before `generation` exists. They make `p6-f03-11` and `p6-f03-12` pass "unchanged" (their AC1). The
interface is module-map row `generation` and feature-03 plan §Generation interface; this suite invents the few names that
neither fixes (§Settled interfaces) and keeps each in one place of `support.ts`.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Settled interfaces
5. Criteria to tests
6. Run

## Fixtures

- **Real:** `db`, `jobs` (pg-boss on a throwaway Postgres 17, polling every 0.5 s), `library` and `blob-store` (a temp folder, every
  `put` counted with the open transactions at that moment), and `validator.freeChecks` over the fake render's bytes.
- **Fakes only:** the writer, the pictures (`images.make`, always `standIn: true`), `layout.imagePlaces`, the renderer (its bytes are
  not a PDF, so `template` is `not-checked`: `plans/feature-04-validator.md` Risk 12) and the judge. No network, no key.
- **A script per test** (`world.script`): a hook on every fake call (outline, part, image, render, free, judge) that may fail it
  (`typedFailure()` for an attempt that fails, a plain `Error` for a crash), hold it behind a gate, or move the injected clock; the
  pages the render reports; the judge's verdict on call n.
- **Clock.** The injected clock stamps events' `at`; a fake that "takes 10 minutes" moves it. The two timers are delayed entries on the
  database's clock, so a case that needs a timer to fire sets its deadline a few seconds ahead: the card's "30 minutes" is `LATE_MS`
  (2.5 s) and its "24 hours" is `END_MS` (7 s); the 10-minute case uses the product's policy (+30 min, +24 h) and fires no timer.
- **Cases (feature-03 AC6a, AC11, AC12, AC13, AC15, AC17):** passes on attempt 1 at 10 minutes; passes on attempt 3 after the late
  mark; all 4 fail before it; still running at the end mark; a version kept just before the `endAt` timer's seal (delivered); the seal
  first (the save answers `sealed`, refunded); a save step resumed past the mark; `stop` during a save; a chapter failing the judge 3
  times; a book outside N to N+2 at the fit limit; checks `unavailable`; a Mac sleep (a second run of one attempt).
- **Ugly inputs:** `maxAttempts` 1 to 4 and ten malformed policies (0, 5, 1.5, -1, `'4'`, `lateAt` after or equal to `endAt`, not a
  time, `endAt` missing, empty); pages 0, N-1, N, N+2, N+3, N+40 against N = 24; a Hindi order with Devanagari title and chapters
  (30% of the random jobs too); a transaction that rolls back after `start`; the timer's job among two held attempt workers.
- **Faults:** the events queue refusing inserts (a trigger on `pgboss.job`) so a success cannot be published after a version was
  kept; the book's row lock and the job rows' lock held from a connection of the test's own, to order arrivals at them (Postgres grants a
  row lock in the order asked); the monitor's heartbeat move, `active` to `retry` with the same id.
- **Random:** five seeds (1, 7, 42, 2026, 20261229); per seed three jobs with a random `maxAttempts` (1-4), first passing attempt (1-5) and
  failing style per attempt (outline, part, pages, judge, unavailable). A failure prints the seed and the plan.

## Invariants

Asserted at the end of every scenario by `assertInvariants` (support.ts), and by the tests that state them:

1. **One outcome.** Exactly one of `JobSucceeded` and `JobEnded` per job, as events and as published keys
   (`generation:<jobId>:succeeded` or `:ended`); a made book never gets `JobEnded` (including a Mac-sleep duplicate run).
2. **JobLate at most once**, only while the job runs, never after either outcome (by the order of the keys' times).
3. **At most `maxAttempts` attempts**, each numbered once from 1; a typed failure is not retried by the queue, a crash is, twice.
4. **No work and no version after an end.** After `JobEnded` or `stop` no attempt starts, the attempt in flight takes no further
   step, a later save answers `sealed`, keeps nothing and leaves no file (feature-03 AC15, AC17, D6).
5. **A version exists only for a succeeded job**, exactly one, named by `JobSucceeded.versionId` and `status`, its `originRef` the job
   and the succeeding attempt; every stored file belongs to a version and each version has its file.
6. **Seal and save are ordered by the book's lock.** Whichever reaches it first decides, whatever the job's own clock says; `seal`
   reads versions after the lock is granted (finding 2); a version kept with no success recorded is never followed by a second book (finding 3).
7. **Outcomes act under the job's lock** and only on a job still running, read after the lock is granted.
8. **Each event carries exactly the fields of plan §Generation interface** (checked on arrival, for every event any test sees).
9. **No step runs in a `db.tx`**: every fake call and every file put sees no transaction open (map rule 9).
10. **The timers do not wait for attempts.** With both `generation.attempts` workers busy, the `endAt` end is published within 5 s of
    `endAt` (test poll 0.5 s; production's one 2 s poll fits), so AC15's "at that moment" and Q9 hold; the ended job's queued attempt then does nothing.

## Output contract

- `status(jobId)` is `{state, attempt, maxAttempts, stage, chapters: {done, total}, images: {done, total}, late}` plus `endedReason`
  only for an ended job and `versionId` only for a succeeded one; `stage` one of `contents`, `chapters`, `images`, `checking`, `files`,
  `ready`; `done <= total`; `images.total` = m = max(T, 1 + chapters), fixed once the outline is written; at attempt k >= 2 the stage is
  `contents` and the counts 0 (D2); a succeeded job is `ready` with every count done.
- `JobLate {jobId, owner, ownerRef, attempt, lateAt}` (`lateAt` the policy's own string); `JobSucceeded {jobId, owner, ownerRef,
  bookId, versionId, attempt, at}`; `JobEnded {jobId, owner, ownerRef, reason, attempts, at}` with `reason` one of `attempts-failed`,
  `deadline`, `stopped`; `at` an ISO time from the injected clock; no other field.
- `stop(jobId)` answers `succeeded`, `stopped` or `ended`; a second `stop` changes and publishes nothing.
- The saved version: origin `order`, `madeFrom` null, check record `{passed: true, ...}`, content with the order's profile, one `screen`
  file whose bytes are the render of the book that passed.
- `generation.attempts` (2 tries more, no delay, 3,600 s) and `generation.events` (5,000 tries, 60 s backoff to 540 s, 900 s) carry ADR 0002 §Queues' settings, 10 years' retention, heartbeat 10, dead letter `jobs.giveup`.
- Start-up: web `register()` and the worker entry create `validator_reports`, `library_*` and `generation_*` tables.

## Settled interfaces

What the map leaves open, chosen here; the implementer builds to these or the reviewer reopens them on the card.

1. `createGeneration({now, jobs, writer, images, layout, render, validator})` and module-level `setup()`, from `src/modules/generation/index.ts`
   (A16, as `createBilling`). `writer` is `{outline(spec), writePart(spec, partRef, feedback?)}` (`spec.costRef` `{bookId, jobId,
   attempt}`), `images` `{styleGuide, make}`, `layout` `{imagePlaces, compose}`, `render(content, format)`, `validator` `{freeChecks, judge}`
   (the suite hands the real `freeChecks`). `library`, `blob-store`, `db`, `metering`, `book-model` are the modules' functions.
   The factory defines `generation.attempts`, `generation.events` and the timers' queue (it registers nothing else); `jobs.start()` follows.
2. `generation.on(eventName, handler)` for the three events (A19); `start(jobSpec, policy)` inside the caller's `db.tx`, `policy` times
   ISO strings; `stop(jobId)`; `status(jobId)`.
3. **The `endAt` and `lateAt` timers run on a queue of their own that attempts never occupy** (known-issues-f03 §`.f2` round 2, finding 1,
   settled by this card): two attempts holding `generation.attempts`' two workers must not delay the end. The bound is invariant 10.
4. A typed failure of a step (`WriterError`) fails the attempt; any other thrown error is a crash, run again by the queue (2 retries),
   then `giveUp` records the attempt failed. A fake's `feedback` for a regeneration carries the report's `reason` text somewhere in it.
5. `start` refuses a malformed policy by throwing, recording nothing (fixtures above).
6. A job whose version was kept is announced `JobSucceeded` with that version, never followed by another attempt, when its attempt is
   given up before its success was published (finding 3's answer).
7. Progress writes must not take the job's row lock for their duration (the lock tests hold it while an attempt runs to its save).
8. The worker entry is `src/worker/index.ts` (ADR 0011 Decision 4, `p6-f02-11`); the test only spawns it with `DATABASE_URL`, `APP_MODE=local`
   and a placeholder `DEEPSEEK_API_KEY`, and looks at the tables and queues. Its images-setting refusal is `p6-f03-03` AC4's.

## Criteria to tests

`p6-f03-11` AC2: `save.test.ts` (three tests: reasons and marks, 3 failures, fit plus judge; unavailable); AC3: save content, Hindi; AC4:
repeated save, kept version without success; AC5: `attempts.test.ts` (nothing of a failed attempt, `checking`). `p6-f03-12` AC2:
`attempts.test.ts` (rollback, malformed policy, attempts 1-4, crash retries); AC3: `deadlines.test.ts`, `save.test.ts` (race cases);
AC4: `events.test.ts`; AC5: `attempts.test.ts` (queues, status), `startup.test.ts`; AC6: `startup.test.ts`. Each test's name begins with its card and AC.

## Run

```
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f03-generation/**/*.test.ts'
```

Needs no key and no network; about 30 s while `generation` is missing, about 5 minutes once it exists. `tests/PENDING` lists the directory
until `p6-f03-12`, the last implementer, removes its line; `npm test` skips it meanwhile and the run above must report `tests > 0`.
Expected today: 36 tests, all fail, each naming the missing behaviour (`generation is not built`, the web start-up not creating
`validator_reports` and the others, the worker entry `src/worker/index.ts` missing).
