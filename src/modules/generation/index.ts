import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from '../db/index.ts';
import { createAttempt } from './attempt.ts';
import { latest } from './store.ts';
import type { AttemptJob, AttemptResult, AttemptStatus, GenerationDeps } from './types.ts';

export type { AttemptFailure, AttemptJob, AttemptResult, AttemptStatus, GenerationDeps, JobSpec, Made, Stage } from './types.ts';

const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('generation', migrations);

export type Generation = {
  /**
   * Runs one attempt of an order job: the outline, the chapters, the pictures and the screen PDF within N to N+2 pages. Outside any
   * `db.tx`. A run after a crash goes on from the last step that finished; a finished or failed attempt run again answers the same.
   */
  attempt: (job: AttemptJob) => Promise<AttemptResult>;
  /** The latest attempt's stage and counts, and what failed if it failed; `null` before the job's first attempt. */
  status: (jobId: string) => Promise<AttemptStatus | null>;
};

/** `generation` on the instances it calls (A16). The queues, `start` and the policy are `p6-f03-17`'s and `p6-f03-12`'s. */
export function createGeneration(deps: GenerationDeps): Generation {
  return { attempt: createAttempt(deps), status: latest };
}
