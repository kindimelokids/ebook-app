import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PgBoss, type Db, type Job, type JobWithMetadata } from 'pg-boss';
import { migrate, query, raw, tx } from '../../../db/index.ts';
import type { EnqueueOptions, Jobs, JobsOptions, LastStepAlert, QueueSettings } from '../../index.ts';
import { DEFAULT_POLLING_SECONDS } from '../../polling.ts';

// The one place pg-boss is imported (ADR 0002 Decision 2; module map rule 3): nothing of it leaves this folder.

// Not `new URL('../../migrations', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

const GIVEUP = 'jobs.giveup';
const LOST = 'jobs.lost';
/** The `jobs_lost` sweep: every 10 minutes, cron in UTC (ADR 0002 §Queues, "Every timed duty"). */
const SWEEP_CRON = '*/10 * * * *';
/** Retention never ends an entry: 10 years, pg-boss sets no maximum (ADR 0002 §Queues). */
const TEN_YEARS_SECONDS = 315_360_000;
/** The smallest heartbeat pg-boss accepts; the same for every queue. */
const HEARTBEAT_SECONDS = 10;
/** With the heartbeat, bound the restart of a killed worker at 22 s (ADR 0002 Decision 4). */
const SUPERVISION_SECONDS = 10;
const STOP_TIMEOUT_MS = 5_000;

type Definition = QueueSettings & { name: string; owner: string; handler: (payload: any) => Promise<void> };

/** What the runner runs its own SQL through: `db.raw`, on connections of its own. */
const runnerDb: Db = {
  executeSql: async (text, values) => ({ rows: (await raw(text, values)).flatMap((r) => r.rows) }),
};

/** What an enqueue runs through: `db.query`, which is the caller's transaction when there is one (ADR 0002 Decision 3). */
const callerDb: Db = {
  executeSql: async (text, values) => ({ rows: await query(text, values) }),
};

/** The ADR's settings for one queue, as pg-boss's `createQueue` and `updateQueue` take them. */
function queueOptions(def: QueueSettings & { deadLetter: boolean }, retryDelayForTests: number | undefined) {
  return {
    retryLimit: def.retryLimit,
    retryDelay: retryDelayForTests ?? def.retryDelaySeconds,
    retryBackoff: def.retryBackoff ?? false,
    ...(def.retryDelayMaxSeconds === undefined ? {} : { retryDelayMax: def.retryDelayMaxSeconds }),
    expireInSeconds: def.expireSeconds ?? 900,
    retentionSeconds: TEN_YEARS_SECONDS,
    deleteAfterSeconds: 0,
    heartbeatSeconds: HEARTBEAT_SECONDS,
    // Always named, so that `updateQueue` also clears a dead letter an older start gave the queue that ends the chain.
    deadLetter: def.deadLetter ? GIVEUP : null,
  };
}

export function createPgBossJobs({ now, role, pollingIntervalSeconds, retryDelaySecondsForTests, alertOwner }: JobsOptions): Jobs {
  const worker = role === 'worker';
  const boss = new PgBoss({
    db: runnerDb,
    supervise: worker,
    schedule: worker,
    monitorIntervalSeconds: SUPERVISION_SECONDS,
    superviseIntervalSeconds: SUPERVISION_SECONDS,
  });
  boss.on('error', (error) => console.error('jobs: the job runner reported an error:', error));

  const defs = new Map<string, Definition>();
  /**
   * The two queues `jobs` owns have a definition of their own, so an entry of either that ends, or a row lost from either,
   * is cleared like any other: their last step is none. Without it, the copy of a failed `jobs.lost` entry would throw "no
   * queue of that name is defined" on every retry for 31 days, and a `jobs.giveup` copy deleted by the owner would leave a
   * lost row no pass could clear.
   */
  const ownQueues = new Map<string, Definition>(
    [GIVEUP, LOST].map((name) => [name, { name, owner: 'jobs', retryLimit: 0, retryDelaySeconds: 0, concurrency: 1, handler: async () => {} }]),
  );
  const queueOf = (name: string): Definition | undefined => defs.get(name) ?? ownQueues.get(name);
  /** Alerts already delivered by this process, so a retry does not tell the owner again; a restart may (the alert's key makes that one email). */
  const told = new Set<string>();
  let started = false;
  let sweeping: Promise<void> = Promise.resolve();

  /** Creates the queue, or brings an existing one to these settings (a later release may change them). */
  async function ensureQueue(name: string, settings: QueueSettings, deadLetter: boolean): Promise<void> {
    const want = queueOptions({ ...settings, deadLetter }, retryDelaySecondsForTests);
    await boss.createQueue(name, { ...want, deadLetter: want.deadLetter ?? undefined });
    const have = await boss.getQueue(name);
    const same = have !== null && Object.entries(want).every(([k, v]) => ((have as unknown as Record<string, unknown>)[k] ?? null) === v);
    if (!same) await boss.updateQueue(name, want);
    // pg-boss copies the queue's dead letter onto an entry when it is inserted, so an entry already waiting keeps the old one
    // and would end `failed` with no copy and no last step. Entries that have not ended follow the queue.
    await backfillDeadLetter(name, want.deadLetter);
  }

  /**
   * Gives every entry of the queue that has not ended the queue's dead letter, called once the queue row reads it.
   *
   * Under a lock on the queue's job table that no other write to it can share (owner-delegated 2026-12-30: recommended
   * option). pg-boss's insert copies the queue's dead letter when its statement runs. A write that names the queue's table
   * locks it before that, so the lock waits for every such transaction that wrote an entry under the old dead letter: an
   * enqueue in a caller's transaction left open across the start, or a move to `retry`, which deletes the row and inserts it
   * again under the same id. Once granted, the UPDATE sees all of them, and such a write after it reads the new dead letter.
   *
   * Not covered: an insert through the parent `pgboss.job` locks the queue's table only when it routes the row, after its
   * snapshot, so it can still carry the old dead letter. pg-boss inserts so in `sendScheduledJobs` (here only `jobs.lost`,
   * always at `jobs.giveup`) and in the dead letter's copy (into `jobs.giveup`, whose dead letter is always null). A new
   * parent-routed insert into a queue whose dead letter changes needs its own guard.
   */
  async function backfillDeadLetter(name: string, deadLetter: string | null): Promise<void> {
    await tx(async () => {
      const [queue] = await query('select table_name from pgboss.queue where name = $1', [name]);
      const table = `pgboss."${String(queue.table_name).replaceAll('"', '""')}"`;
      await query(`lock table ${table} in share row exclusive mode`);
      await query(`update ${table} set dead_letter = $2 where name = $1 and state in ('created', 'retry', 'active') and dead_letter is distinct from $2`, [name, deadLetter]);
    });
  }

  /** Tells the owner, once per key in this process, through the alert the caller gave; with none, the log is the only trace. A failing alert never stops the retries. */
  async function tell(alert: LastStepAlert): Promise<void> {
    if (told.has(alert.key)) return;
    try {
      if (alertOwner) await alertOwner(alert);
      else console.error(`jobs: no alert path is configured; an entry of queue ${alert.queue} (owner ${alert.owner}) could not end: ${alert.reason}`);
      told.add(alert.key);
    } catch (e) {
      console.error(`jobs: the alert ${alert.key} could not be sent; it is tried again at the next failure:`, e);
    }
  }

  /**
   * The entry's row is deleted by `jobs` once its handler succeeded, fenced to the attempt this run holds: a first run
   * that finishes after its entry was moved to a retry (the Mac slept) deletes nothing and leaves no false loss
   * (adr/known-issues-adr.md, ADR 0002 fix card .f1-retention-sweep, finding 1).
   */
  const settle = (name: string, job: Job) => boss.deleteJob(name, { id: job.id, retryCount: job.retryCount });

  async function startWork(def: Definition): Promise<void> {
    const options = { localConcurrency: def.concurrency, pollingIntervalSeconds: pollingIntervalSeconds ?? DEFAULT_POLLING_SECONDS };
    await boss.work<object>(def.name, options, async ([job]) => {
      await def.handler(job.data);
      await settle(def.name, job);
    });
  }

  /** The dead letter's worker: each copy runs its source queue's last step, then the original and the copy go. */
  async function startGiveUpWork(): Promise<void> {
    await boss.work<object>(GIVEUP, { localConcurrency: 1, pollingIntervalSeconds: pollingIntervalSeconds ?? DEFAULT_POLLING_SECONDS, includeMetadata: true }, async ([job]) => {
      const copy = job as JobWithMetadata<object>;
      const { sourceName, sourceId } = copy;
      if (sourceName && sourceId) {
        const source = queueOf(sourceName);
        try {
          if (!source) throw new Error(`jobs: an entry of queue ${sourceName} ended, and no queue of that name is defined in this process to run its last step`);
          await runLastStep(source, copy.data);
        } catch (e) {
          await tell({ key: `jobs:giveup:${job.id}`, queue: sourceName, owner: source?.owner ?? 'unknown', entryId: sourceId, reason: e instanceof Error ? e.message : String(e) });
          throw e;
        }
        // The original ended `failed` in the statement that made this copy, so a plain delete takes no waiting entry.
        await boss.deleteJob(sourceName, sourceId);
      }
      await settle(GIVEUP, job);
    });
  }

  async function runLastStep(def: Definition, payload: unknown): Promise<void> {
    try {
      await def.giveUp?.(payload);
    } catch (e) {
      throw new Error(`jobs: the last step of queue ${def.name} (owner ${def.owner}) failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
  }

  async function sweepPass(): Promise<void> {
    const kept: string[] = [];
    for (const lost of await query('select job_id, queue, data from jobs_lost order by lost_at, job_id')) {
      try {
        // pg-boss moves a retry by deleting the row and inserting it again under its id: the entry is still there.
        const [still] = await query('select 1 as there from pgboss.job where id = $1 limit 1', [lost.job_id]);
        const def = queueOf(String(lost.queue));
        if (!still) {
          if (!def) throw new Error(`no queue ${String(lost.queue)} is defined in this process`);
          await runLastStep(def, lost.data);
        }
        await query('delete from jobs_lost where job_id = $1', [lost.job_id]);
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        kept.push(`${String(lost.job_id)}: ${reason}`);
        await tell({ key: `jobs:lost:${String(lost.job_id)}`, queue: String(lost.queue), owner: queueOf(String(lost.queue))?.owner ?? 'unknown', entryId: String(lost.job_id), reason });
      }
    }
    if (kept.length) throw new Error(`jobs: ${kept.length} lost entries kept for the next sweep: ${kept.join('; ')}`);
  }

  async function defineQueue(name: string, owner: string, handler: (payload: any) => Promise<void>, settings: QueueSettings): Promise<void> {
    if (!Number.isInteger(settings?.retryLimit) || settings.retryLimit < 0) {
      throw new Error(`jobs.defineQueue(${name}): retryLimit is required, a whole number of retries; the runner's own default of 2 would end an event within minutes`);
    }
    if (defs.has(name) || name === GIVEUP || name === LOST) throw new Error(`jobs.defineQueue(${name}): the queue is already defined`);
    const def: Definition = { ...settings, name, owner, handler };
    defs.set(name, def);
    if (started) {
      await ensureQueue(name, def, true);
      if (worker) await startWork(def);
    }
  }

  async function start(): Promise<void> {
    if (started) return;
    await boss.start();
    // After pg-boss's own schema: the guard is a trigger on its job table (finding 6).
    await migrate('jobs', migrations);
    const giveUpSettings: QueueSettings = { retryLimit: 5000, retryDelaySeconds: 60, retryBackoff: true, retryDelayMaxSeconds: 540, concurrency: 1 };
    await ensureQueue(GIVEUP, giveUpSettings, false);
    await ensureQueue(LOST, { retryLimit: 5, retryDelaySeconds: 60, concurrency: 1 }, true);
    for (const def of defs.values()) await ensureQueue(def.name, def, true);
    started = true;
    if (!worker) return;
    await startGiveUpWork();
    await startWork({ name: LOST, owner: 'jobs', concurrency: 1, retryLimit: 5, retryDelaySeconds: 60, handler: () => sweepLost() });
    await boss.schedule(LOST, SWEEP_CRON, {});
    for (const def of defs.values()) await startWork(def);
  }

  async function stop(): Promise<void> {
    if (!started) return;
    started = false;
    await boss.stop({ graceful: true, timeout: STOP_TIMEOUT_MS });
  }

  /** Passes never overlap in one process, so one lost entry's last step cannot run twice at once. */
  const sweepLost = (): Promise<void> => (sweeping = sweeping.catch(() => {}).then(sweepPass));

  async function enqueue(name: string, payload: object, { runAt, key }: EnqueueOptions = {}): Promise<void> {
    if (key === '') throw new Error(`jobs.enqueue(${name}): a key, when given, is not empty`);
    await tx(async () => {
      if (key !== undefined) {
        const taken = await query('insert into jobs_keys (key, at) values ($1, $2) on conflict (key) do nothing returning key', [key, now()]);
        if (!taken.length) return;
      }
      const id = await boss.send(name, payload, { ...(runAt ? { startAfter: runAt } : {}), db: callerDb });
      if (id === null) throw new Error(`jobs.enqueue(${name}): the runner made no entry`);
    });
  }

  return { defineQueue, start, stop, sweepLost, enqueue };
}
