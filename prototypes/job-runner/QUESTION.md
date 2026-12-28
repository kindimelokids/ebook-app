# p4-06 job-runner prototype: question and stop rule

Written 2026-12-29, before any code or result (card `p4-06-hosting-jobs`).

## Question

On this Mac, does pg-boss 12 on a local Postgres 17 give what ADR 0002 needs from the job runner?

| # | Question | Pass |
|---|---|---|
| Q1 | An enqueue made inside our own `pg` transaction takes effect only if it commits (AC5, AC9) | 20 of 20 rolled-back trials leave no job; 20 of 20 committed trials leave one job, and each is worked |
| Q2 | At most one entry per key, ever, with the payload deletable while the key is kept (AC5) | A second enqueue of a key whose first job has completed and whose payload row is deleted creates no job; the key row is still there |
| Q3 | A job survives a hard kill of the worker process, and of the Postgres server, and resumes without redoing finished steps (the restart question) | After `SIGKILL` of the worker mid-job, a new worker finishes the job; steps finished before the kill run once; time from kill to resume is recorded. After a Postgres stop and start, queued jobs are all still there and are worked |
| Q4 | `messaging.signin` has its own capacity: a sign-in job never waits behind `messaging.send` (AC4) | With `messaging.send` saturated (its workers busy, a backlog queued), each of 5 sign-in jobs starts within 5 s of its enqueue |
| Q5 | The scheduler fires on time and once per occurrence with two worker processes running (AC6, AC9) | Every occurrence in the window is sent exactly once; no duplicate |
| Q6 | Retries back off up to a cap, and a long `retentionSeconds` is accepted (AC6, AC7) | No gap between attempts exceeds `retryDelayMax` plus 2 polling intervals; a queue created with 30 days' retention reads it back |

## Stop rule

One session. Each question runs once at the trial counts above; a failure is recorded as a failure, not tuned away.
Settings are fixed before the run and written in `run.mjs`; if a setting must change, the first run's result is kept
in the README beside the second. Nothing here runs on Vercel or any server; nothing needs a key or an account.

## Addendum, 2026-12-29: Q7 and Q8 (p4-06 round 1, Highs 1 and 2)

Written before any Q7/Q8 code or result.

| # | Question | Pass |
|---|---|---|
| Q7 | A queue's `deadLetter` catches every way pg-boss ends a job on its last try: (a) the handler throws, (b) the job outlives `expireInSeconds`, (c) the worker is killed and the heartbeat lapses | For each of (a), (b), (c): exactly one copy in `jobs.giveup` carrying the original data, `sourceName` and `sourceId`; a `jobs.giveup` worker runs the source queue's last step once, then deletes the original job row and the copy: 0 rows of either left |
| Q8 | pg-boss's default retry limit, and the ADR's exact queue settings | A queue created with no `retryLimit` reads back 2; each queue created with ADR 0002's settings reads back its retry limit, delay, cap, retention, dead letter and expiry as set |

Stop rule as above: one run, settings fixed in `q7.mjs` before it runs, a failure recorded as a failure.

## Addendum, 2026-12-29: Q9 (card `p4-06-hosting-jobs.f1-retention-sweep`)

Written before any Q9 code or result. Design under test (ADR 0002 revision): every queue's `retentionSeconds` is
315,360,000 (10 years); only the worker runs pg-boss supervision and maintenance, the web's instance is built with
`supervise: false`; a `BEFORE DELETE` trigger on `pgboss.job`, owned by `jobs`, copies any row deleted while
`created` or `retry` into `jobs_lost`; a `jobs` sweep runs the source queue's last step for each `jobs_lost` row
whose job id is no longer in `pgboss.job` (a delete-and-reinsert by pg-boss is not a loss), then deletes the row.

| # | Case | Pass |
|---|---|---|
| Q9a | A job waiting in `created`, queue retention 3 s, no worker, a supervising instance (maintenance every 1 s) | after 15 s: the job is gone from `pgboss.job`, and its last step ran exactly once; `jobs_lost` empty |
| Q9b | A job in `retry` after its worker was killed (heartbeat 10 s, retry delay 60 s), queue retention 3 s | its last step ran exactly once before 100 s after the kill; `jobs_lost` empty |
| Q9c | The worker down; only an instance built as the web's (`supervise: false`) runs; a `created` job, retention 3 s | after 15 s the job is still in `pgboss.job`, `created`; no last step ran |
| Q9d | The ADR's retention: a `created` job on a queue with `retentionSeconds` 315,360,000, a supervising instance | the queue reads back 315,360,000; after 15 s the job is still `created`; no last step ran |
| Q9e | Control, no trigger (the round-2 probe's setup): a `created` job, retention 3 s, supervising instance | expected loss: after 15 s 0 rows, 0 dead-letter copies, 0 last steps. This is the regression check |
| Q9f | No false loss: a job that fails once (retry), then completes, then is deleted by `jobs`; and a job that fails terminally into the dead letter | 0 `jobs_lost` rows from these, 0 last steps from the lost path; the dead-letter copy's last step runs once |

Stop rule as above: one run; settings fixed in `q9.mjs` before it runs; a failure recorded as a failure.

Amended before any Q9 code: Q9b's bound was 40 s, but a retry moves `keep_until` by the same amount as
`start_after` (pg-boss `dist/plans.js`, the comment above `failJobsBody`), so a 60 s retry delay plus 3 s retention puts
the deletion at least 63 s after the heartbeat failure, itself up to 11 s after the kill. Bound now 100 s.
