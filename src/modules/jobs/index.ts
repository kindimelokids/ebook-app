import { createPgBossJobs } from './adapters/pg-boss/index.ts';

/** `web` only enqueues; `worker` also supervises the runner, runs the scheduler and runs every handler (ADR 0002 Decision 1). */
export type JobsRole = 'web' | 'worker';

export type JobsOptions = {
  now: () => number;
  role: JobsRole;
  /** How often a worker looks for work, in seconds (at least 0.5; the runner's own default is 2). */
  pollingIntervalSeconds?: number;
  /** Replaces every queue's retry delay, in seconds. Tests only: `app` never passes it. */
  retryDelaySecondsForTests?: number;
};

export type QueueSettings = {
  /** Required: the runner's own default of 2 would end an event within minutes (ADR 0002 §Queues). */
  retryLimit: number;
  retryDelaySeconds: number;
  retryBackoff?: boolean;
  retryDelayMaxSeconds?: number;
  expireSeconds?: number;
  /** Handlers of this queue that may run at once, in one worker. */
  concurrency: number;
  /** The last step, given the entry's payload: runs once when the entry ends without a success (ADR 0002 §Queues). */
  giveUp?: (payload: any) => Promise<void>;
};

export type EnqueueOptions = {
  runAt?: Date;
  /** At most one entry per key, ever, even after its entry finished. */
  key?: string;
};

export type Jobs = {
  defineQueue: (name: string, owner: string, handler: (payload: any) => Promise<void>, settings: QueueSettings) => Promise<void>;
  /** Installs the runner's schema, then `jobs`' migration (safe to run twice), then a worker starts work. */
  start: () => Promise<void>;
  /** Before `db.close()`. */
  stop: () => Promise<void>;
  /** One pass of the `jobs_lost` sweep, which its 10-minute schedule runs. */
  sweepLost: () => Promise<void>;
  /** Inside a `db.tx` the entry takes effect only if that commits (module map rule 9). */
  enqueue: (name: string, payload: object, options?: EnqueueOptions) => Promise<void>;
};

/** The job runner behind its port: pg-boss, reached through `db` only (ADR 0002 Decisions 2 and 3). */
export function createJobs(options: JobsOptions): Jobs {
  return createPgBossJobs(options);
}
