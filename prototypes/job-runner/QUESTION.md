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
