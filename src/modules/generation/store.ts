import { query } from '../db/index.ts';
import type { AttemptFailure, AttemptStatus, Stage } from './types.ts';

type Key = { jobId: string; attempt: number };

/** What a step answers: a value kept as JSON, and the file it made, if any. */
export type StepResult<T> = { value: T; bytes?: Uint8Array };

const bytesOf = (stored: unknown): Uint8Array | undefined => (stored == null ? undefined : new Uint8Array(stored as Buffer));

/**
 * Runs the step `name` of an attempt once (ADR 0002 Decision 4): a step that finished is not run again, and its result is read back.
 * A step that throws keeps nothing, so the next run runs it again. Each is one statement of its own, never inside a `db.tx`.
 */
export async function step<T>(key: Key, name: string, run: () => Promise<StepResult<T>>): Promise<StepResult<T>> {
  const [kept] = await query('select result, bytes from generation_steps where job_id = $1 and attempt = $2 and name = $3', [key.jobId, key.attempt, name]);
  if (kept) return { value: kept.result as T, bytes: bytesOf(kept.bytes) };
  const made = await run();
  const bytes = made.bytes ? Buffer.from(made.bytes.buffer, made.bytes.byteOffset, made.bytes.byteLength) : null;
  const [first] = await query(
    `insert into generation_steps (job_id, attempt, name, result, bytes) values ($1, $2, $3, $4::jsonb, $5)
     on conflict do nothing returning name`,
    [key.jobId, key.attempt, name, JSON.stringify(made.value), bytes],
  );
  if (first) return made;
  // A second run of the same attempt finished this step first: its result is the one the attempt goes on with.
  const [other] = await query('select result, bytes from generation_steps where job_id = $1 and attempt = $2 and name = $3', [key.jobId, key.attempt, name]);
  return { value: other.result as T, bytes: bytesOf(other.bytes) };
}

const STAGES: readonly Stage[] = ['contents', 'chapters', 'images', 'checking', 'files', 'ready'];

/** Records attempt `key`, at the stage `contents`, unless it is already recorded; answers the failure that ended it, if one did. */
export async function begin(key: Key): Promise<AttemptFailure | null> {
  await query(`insert into generation_attempts (job_id, attempt, stage) values ($1, $2, 'contents') on conflict do nothing`, [key.jobId, key.attempt]);
  const [row] = await query('select failure from generation_attempts where job_id = $1 and attempt = $2', [key.jobId, key.attempt]);
  return (row.failure as AttemptFailure | null) ?? null;
}

export type Progress = { stage: Stage; chaptersDone?: number; chaptersTotal?: number; imagesDone?: number; imagesTotal?: number };

/**
 * Moves an attempt's progress on. Never back: a run after a crash replays the steps it finished, and a stage or a count `status` has
 * shown does not go back meanwhile. Takes no lock beyond the row's own update.
 */
export async function advance(key: Key, p: Progress): Promise<void> {
  await query(
    `update generation_attempts set
       stage = $3,
       chapters_done = greatest(chapters_done, coalesce($4, chapters_done)),
       chapters_total = coalesce($5, chapters_total),
       images_done = greatest(images_done, coalesce($6, images_done)),
       images_total = coalesce($7, images_total)
     where job_id = $1 and attempt = $2 and array_position($8::text[], stage) <= array_position($8::text[], $3)`,
    [key.jobId, key.attempt, p.stage, p.chaptersDone ?? null, p.chaptersTotal ?? null, p.imagesDone ?? null, p.imagesTotal ?? null, STAGES],
  );
}

/** Records the failure that ended an attempt, and answers it as recorded. */
export async function fail(key: Key, failure: AttemptFailure): Promise<AttemptFailure> {
  const [row] = await query('update generation_attempts set failure = $3::jsonb where job_id = $1 and attempt = $2 returning failure', [
    key.jobId,
    key.attempt,
    JSON.stringify(failure),
  ]);
  return row.failure as AttemptFailure;
}

/** The progress of a job's latest attempt, or `null` before its first. */
export async function latest(jobId: string): Promise<AttemptStatus | null> {
  const [row] = await query(
    `select attempt, stage, chapters_done, chapters_total, images_done, images_total, failure from generation_attempts
     where job_id = $1 order by attempt desc limit 1`,
    [jobId],
  );
  if (!row) return null;
  return {
    attempt: row.attempt as number,
    stage: row.stage as Stage,
    chapters: { done: row.chapters_done as number, total: row.chapters_total as number },
    images: { done: row.images_done as number, total: row.images_total as number },
    ...(row.failure ? { failure: row.failure as AttemptFailure } : {}),
  };
}
