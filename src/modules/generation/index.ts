import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookSchema } from '../book-model/index.ts';
import { migrate, query, tx } from '../db/index.ts';
import { createAttempt } from './attempt.ts';
import { recordJob, statusOf } from './job.ts';
import { createRun, QUEUE, QUEUE_SETTINGS, type Entry } from './run.ts';
import type { AttemptJob, AttemptResult, GenerationDeps, JobSpec, JobStatus, Policy } from './types.ts';

export { settingsFromEnv, type GenerationSettings } from './settings.ts';
export type { AttemptFailure, AttemptJob, AttemptResult, AttemptStatus, GenerationDeps, GenerationJobs, JobSpec, JobStatus, Made, Policy, Stage } from './types.ts';

const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Creates this module's tables only. The queue `generation.attempts` is not defined here: `createGeneration` defines it, on the `jobs`
 * instance it is given, before the worker calls `jobs.start()` (plan §Generation interface).
 */
export const setup = (): Promise<void> => migrate('generation', migrations);

export type Generation = {
  /**
   * Records an order's job and its attempt 1, and enqueues that attempt on `generation.attempts`, in the caller's `db.tx`: all of it
   * or nothing. Refuses, recording nothing, a policy with a missing or invalid time, `lateAt >= endAt` or `maxAttempts < 1`, and a
   * missing or blank author, or one the book schema refuses (a line break). One attempt only: no second starts, whatever `maxAttempts` says, and nothing acts on `lateAt` or `endAt`.
   */
  start: (spec: JobSpec, policy: Policy) => Promise<string>;
  /**
   * Runs one attempt of an order job: the outline, the chapters, the pictures and the screen PDF within N to N+2 pages. Outside any
   * `db.tx`. A run after a crash goes on from the last step that finished; a finished or failed attempt run again answers the same.
   */
  attempt: (job: AttemptJob) => Promise<AttemptResult>;
  /** The job's state and its latest attempt's stage and counts, with the failure that ended it; `null` for a job never started. */
  status: (jobId: string) => Promise<JobStatus | null>;
};

/** What the book schema's `Text` refuses (a line break), read from the schema itself so the two cannot differ. */
const LINE_BREAK = new RegExp(bookSchema.$defs.Text.not.pattern);

const isTime = (t: unknown): t is Date => t instanceof Date && !Number.isNaN(t.getTime());

/** Throws, naming what is wrong, for a spec or policy `start` refuses. */
function refuse(spec: JobSpec, policy: Policy): void {
  if (typeof policy !== 'object' || policy === null) throw new TypeError('generation.start: the policy is {maxAttempts, lateAt, endAt}.');
  if (!isTime(policy.lateAt) || !isTime(policy.endAt)) throw new TypeError('generation.start: lateAt and endAt must each be a valid Date.');
  if (policy.lateAt.getTime() >= policy.endAt.getTime()) throw new RangeError('generation.start: lateAt must come before endAt.');
  if (!Number.isInteger(policy.maxAttempts) || policy.maxAttempts < 1) throw new RangeError('generation.start: maxAttempts must be a whole number, at least 1.');
  if (typeof spec?.author !== 'string' || spec.author.trim() === '') throw new TypeError("generation.start: the order's author name is required, and not blank.");
  if (LINE_BREAK.test(spec.author)) throw new TypeError("generation.start: the order's author name must not hold a line break, which the book schema refuses.");
}

/**
 * `generation` on the instances it calls (A16). Defines `generation.attempts` on `jobs` here, not in `setup()` (which makes the tables
 * only), so the queue is defined before the worker starts `jobs` (ADR 0002 §Queues: 2 crash retries that
 * resume the same attempt, expiry 3,600 s, 2 at once), whose handler runs an attempt, checks it and saves a passing book, and whose
 * last step ends the job. The attempt policy, the timers and the events are `p6-f03-11`'s and `p6-f03-12`'s. A `concurrency` that is
 * not a whole number, 1 or more, is refused before the queue is defined.
 */
export async function createGeneration(deps: GenerationDeps): Promise<Generation> {
  const attempt = createAttempt(deps);
  const { run, giveUp } = createRun(deps, attempt);
  await deps.jobs.defineQueue(QUEUE, 'generation', run, { ...QUEUE_SETTINGS, giveUp });

  async function start(spec: JobSpec, policy: Policy): Promise<string> {
    refuse(spec, policy);
    const jobId = randomUUID();
    await tx(async () => {
      await recordJob(jobId, spec, policy, deps.now());
      await deps.jobs.enqueue(QUEUE, { jobId, attempt: 1 } satisfies Entry, { key: `generation:${jobId}:attempt:1` });
    });
    return jobId;
  }

  return { start, attempt: (job) => attempt(job), status: statusOf };
}

/**
 * Erases every job of the user, or of one of their books, with its attempts and steps: the order's author name, the topics and the
 * books' content they hold (account-deletion.md: `generation_jobs`, `generation_attempts`, `generation_steps`). Another user's jobs
 * stay. Called by the account closure's erasure; running work has ended by then.
 */
export async function eraseUser(userId: string, bookIds: readonly string[] = []): Promise<void> {
  await tx(async () => {
    const mine = 'select job_id from generation_jobs where user_id = $1 or book_id = any($2::text[])';
    const args = [userId, [...bookIds]];
    // Steps go with their attempt (foreign key, on delete cascade)
    await query(`delete from generation_attempts where job_id in (${mine})`, args);
    await query('delete from generation_jobs where user_id = $1 or book_id = any($2::text[])', args);
  });
}
