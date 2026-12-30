import { query, tx } from '../db/index.ts';
import { seal } from '../library/index.ts';
import { advance, begin, fail, latest } from './store.ts';
import type { AttemptFailure, JobSpec, JobStatus, Policy } from './types.ts';

type Key = { jobId: string; attempt: number };

/** A job as recorded: its spec, and whether it is still running. */
export type JobRecord = { jobId: string; spec: JobSpec; state: JobStatus['state'] };

/** Records a job and its attempt 1, in the caller's `db.tx` when there is one (statements join it). */
export async function recordJob(jobId: string, spec: JobSpec, policy: Policy, startedAt: number): Promise<void> {
  await query(
    `insert into generation_jobs (job_id, owner, owner_ref, user_id, book_id, spec, max_attempts, late_at, end_at, started_at)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
    [jobId, spec.owner, spec.ownerRef, spec.userId, spec.bookId, JSON.stringify(spec), policy.maxAttempts, policy.lateAt, policy.endAt, new Date(startedAt)],
  );
  await begin({ jobId, attempt: 1 });
}

export async function jobOf(jobId: string): Promise<JobRecord | null> {
  const [row] = await query('select job_id::text, spec, state from generation_jobs where job_id = $1', [jobId]);
  return row ? { jobId: String(row.job_id), spec: row.spec as JobSpec, state: row.state as JobStatus['state'] } : null;
}

/** The job's row, locked for this `db.tx`, while it runs; `null` once it has an outcome (or never was). */
async function lockRunning(jobId: string): Promise<{ bookId: string } | null> {
  const [row] = await query(`select book_id from generation_jobs where job_id = $1 and state = 'running' for update`, [jobId]);
  return row ? { bookId: String(row.book_id) } : null;
}

async function markSucceeded(key: Key, versionId: string, at: number): Promise<void> {
  await query(`update generation_jobs set state = 'succeeded', version_id = $2, finished_at = $3 where job_id = $1`, [key.jobId, versionId, new Date(at)]);
  await advance(key, { stage: 'ready' });
}

/** Marks a running job succeeded with the version its attempt kept. A job that already has an outcome keeps it. */
export async function succeed(key: Key, versionId: string, at: number): Promise<void> {
  await tx(async () => {
    if (await lockRunning(key.jobId)) await markSucceeded(key, versionId, at);
  });
}

/**
 * Ends a running job whose attempt failed, under the job's lock: `library.seal` first answers the version this job kept, if a save
 * committed before a crash (the job is then marked succeeded with it), or records the seal, so a save still under way keeps nothing;
 * then the failure is recorded on the attempt and the job ends, `attempts-failed`. A job that already has an outcome keeps it.
 */
export async function end(key: Key, failure: AttemptFailure, at: number): Promise<void> {
  await tx(async () => {
    const job = await lockRunning(key.jobId);
    if (!job) return;
    const sealed = await seal(job.bookId, key.jobId);
    if ('kept' in sealed) return markSucceeded(key, sealed.kept, at);
    await fail(key, failure);
    await query(`update generation_jobs set state = 'ended', ended_reason = 'attempts-failed', finished_at = $2 where job_id = $1`, [key.jobId, new Date(at)]);
  });
}

/** The job's status: its outcome, its policy's attempts, and its latest attempt's stage and counts; `null` for a job never started. */
export async function statusOf(jobId: string): Promise<JobStatus | null> {
  const [job] = await query('select state, max_attempts, ended_reason, version_id from generation_jobs where job_id = $1', [jobId]);
  const progress = job ? await latest(jobId) : null;
  if (!job || !progress) return null;
  const { failure, ...attempt } = progress;
  return {
    state: job.state as JobStatus['state'],
    ...attempt,
    maxAttempts: Number(job.max_attempts),
    // Nothing marks a job late until the attempt policy acts on `lateAt` (p6-f03-12)
    late: false,
    ...(job.ended_reason ? { endedReason: job.ended_reason as 'attempts-failed' } : {}),
    ...(job.version_id ? { versionId: String(job.version_id) } : {}),
    // Shown once the job has ended: an attempt's own failure is on its row before `end` commits, and `end` may crash and run again
    ...(failure && job.state === 'ended' ? { failure } : {}),
  };
}
