# VERIFY — f03 generation: attempts, deadlines, events, save (p6-f03-08, p6-f03-08a)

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
- **Fakes only:** the writer, the pictures (`images.make`, answering as master's `images` does: `{ok: true, assetId, bytes, standIn: true}` or `{ok: false, failure}`), `layout.imagePlaces`, the renderer (its bytes are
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
- **Job spec:** every job carries `author` (`AUTHOR` in `support.ts`, `startJob`'s `author` overrides it) and `imageCount` T = 5 with 3
  chapters (m = 5); one status case starts a job with T = 2, so m = max(2, 1 + 3) = 4 differs from T (p6-f03-08a).
- **Ugly inputs:** `maxAttempts` 1, 3, 4 and 5 (no fixed cap, D3) and ten malformed policies (`maxAttempts` 0, -1 or missing, `lateAt`
  after or equal to `endAt`, an invalid Date for either, either missing, empty), each refused with an error that names the problem; pages 0, N-1, N, N+2, N+3, N+40 against N = 24; a Hindi order with Devanagari title and chapters
  (30% of the random jobs too); a transaction that rolls back after `start`; the timer's job among two held attempt workers.
- **Free-check and picture faults:** a render that reports an overflowing box (once, then clean; and always); a picture answered with an empty
  asset id (`image-missing`); a picture answered `{ok: false}` on its first try, and on every try.
- **Faults:** the events queue refusing inserts (a trigger on `pgboss.job`) so a success cannot be published after a version was
  kept; the book's row lock and the job rows' lock held, after the job's row exists, from a connection of the test's own, to order arrivals at them (Postgres grants a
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
7. **Outcomes act under the job's lock** and only on a job still running, read after the lock is granted: with the lock held and the job
   succeeding meanwhile, a late or end timer that then runs publishes nothing.
8. **A book that fails a free check is not saved**, whatever the failure (overflow, image-missing, page count): the failing part is regenerated
   with the failure as feedback, at most twice, and checked again; the judge never runs on it.
9. **Each event carries exactly the fields of plan §Generation interface** (checked on arrival, for every event any test sees).
10. **No step runs in a `db.tx`**: every fake call and every file put sees no transaction open (map rule 9).
11. **The timers do not wait for attempts.** With both `generation.attempts` workers busy, the `endAt` end is published within 5 s of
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
- The saved version: origin `order`, `madeFrom` null, check record `{passed: true, ...}`, content with the order's profile and
  `cover.author` the job's `author`, one `screen` file whose bytes are the render of the book that passed.
- `generation.attempts` (2 tries more, no delay, 3,600 s) and `generation.events` (5,000 tries, 60 s backoff to 540 s, 900 s) carry ADR 0002 §Queues' settings, 10 years' retention, heartbeat 10, dead letter `jobs.giveup`.
- Start-up: web `register()` and the worker entry create `validator_reports`, `library_*` and `generation_*` tables.

## Settled interfaces

Coordinator decisions of 2026-12-30 (owner-delegated, recommended option), D1-D5, and what this suite chose beyond them. A planner card
records D1-D5 in the map and the cards; the implementer builds to these.

1. **D4.** `createGeneration({now, jobs, writer, images, layout, render, validator, freeChecks})` and module-level `setup()`, from
   `src/modules/generation/index.ts` (A16, as `createBilling`). `validator` is what master's `createValidator` returns, `{judge}`;
   `freeChecks` is the plain function, a dependency of its own (the suite hands the real one). `writer` is `{outline(spec), writePart(spec,
   partRef, feedback?)}` (`spec.costRef` `{bookId, jobId, attempt}`); `images` is master's `{styleGuide(bookId, presetId), make(guide, request,
   costRef)}` answering `{ok: true, assetId, bytes, standIn}` or `{ok: false, failure}`, and `assetId` is the picture's `Image.asset`; `layout`
   `{imagePlaces, compose}`; `render(content, format)`. `library`, `blob-store`, `db`, `metering`, `book-model` are the modules' functions.
   The factory defines `generation.attempts`, `generation.events` and the timers' queue; `jobs.start()` follows.
2. `generation.on(eventName, handler)` for the three events (A19); `start(jobSpec, policy)` inside the caller's `db.tx`; `stop(jobId)`;
   `status(jobId)`. `jobSpec` carries `author`, a non-blank name `generation` puts in `cover.author` (plan §Generation interface,
   `p6-f03-17` AC1; added by p6-f03-08a).
3. **D2.** Policy times are `Date` objects. `start` refuses a missing or invalid time, `lateAt >= endAt` and `maxAttempts` below 1, by
   throwing an error that names the field, recording nothing. **D3.** There is no fixed attempt cap: `maxAttempts` is the caller's (A4).
   Event payloads cross the queue as JSON, so `JobLate.lateAt` is the policy's time as an ISO string.
4. **D5.** The `endAt` and `lateAt` timers run on a queue of their own that attempts never occupy (known-issues-f03 §`.f2` round 2, finding 1):
   two attempts holding `generation.attempts`' two workers must not delay the end. The bound is invariant 11.
   The timers' queue runs at least 2 handlers at once: the job-row test (`deadlines.test.ts`, `waitForLockWaiters(3)`) needs the late and end
   timers to wait on the job's lock together, behind the success step. A queue that runs 1 handler passes 40 of 41 and times out there.
5. A typed failure of a step (`WriterError`, or an `images.make` answer with `ok: false` after 1 + 2 tries) fails the attempt; any other thrown
   error is a crash, run again by the queue (2 retries), then `giveUp` records the attempt failed. A fake's `feedback` for a regeneration
   carries the report's `reason` (judge) or the failures (free checks) somewhere in it.
6. A job whose version was kept is announced `JobSucceeded` with that version, never followed by another attempt, when its attempt is given up
   before its success was published (finding 3's answer).
7. Progress writes must not take the job's row lock for their duration (the lock tests hold it while an attempt runs to its save).
8. **D1.** The worker entry is `ebook-app/src/worker/index.ts`'s `main`. The test runs it through the stub entry, as
   `test/worker-entry.test.ts` does (p6-f03-17c AC3; p6-f03-08a): `node test/helpers/worker-stub-entry.ts` in an empty temporary folder,
   with `DATABASE_URL`, `APP_MODE=local`, a placeholder `DEEPSEEK_API_KEY`, `IMAGE_PROVIDER=placeholder`, `RENDER_TYPST_PATH` the stub
   Typst and `RENDER_FONT_DIR` a temporary folder of empty course-theme fonts (what master's settings need), looks at the tables and
   queues, and runs it once more without `IMAGE_PROVIDER` to see it stop naming that setting, not the renderer's.
9. **Stages.** `checking` while the render, the free checks and the judge run; `files` while the screen PDF is put in the library; `ready` once
   succeeded. (The spec lists checking before files and the render before the check, so the render is part of checking.)

## Criteria to tests

`p6-f03-11` AC2: `save.test.ts` (reasons and marks, 3 failures, fit plus judge, free-check failures (overflow, never passing, image-missing), `images` answers, unavailable); AC3: save content, Hindi; AC4:
repeated save, kept version without success; AC5: `attempts.test.ts` (nothing of a failed attempt, `checking`, `files`, `ready`). `p6-f03-12` AC2:
`attempts.test.ts` (rollback, malformed policy, attempts, crash retries); AC3: `deadlines.test.ts`, `save.test.ts` (race cases);
AC4: `events.test.ts`; AC5: `attempts.test.ts` (queues, status), `startup.test.ts` (queues, unset `IMAGE_PROVIDER`); AC6: `startup.test.ts`. Each test's name begins with its card and AC.

## Run

```
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f03-generation/**/*.test.ts'
```

Needs no key and no network; about 15 s while `generation` lacks `stop` and `on`, about 5 minutes once it is whole. `tests/PENDING` lists the directory
until `p6-f03-12`, the last implementer, removes its line; `npm test` skips it meanwhile and the run above must report `tests > 0`.
Expected today (p6-f03-08a, 2026-12-30, master with `p6-f03-17`'s one-attempt `generation`): 42 tests, 40 fail. 39 fail building the
world on `generation does not export stop(...)`; a build that fails part-way stops its Postgres, so the file ends. The worker
start-up test fails on `generation.events` not being defined, not on the renderer. Two pass already: the web start-up creating the
tables, and the worker stopping on an unset `IMAGE_PROVIDER` (a guard: it must name that setting, not the renderer's).
