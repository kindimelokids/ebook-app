// Shared settings for the p4-06 job-runner prototype. Fixed before the run (QUESTION.md).
import { PgBoss } from 'pg-boss';
import pg from 'pg';

export const PORT = Number(process.env.JR_PORT || 54329);
export const URL = `postgres://jr:jr@127.0.0.1:${PORT}/jr`;
export const SETTINGS = {
  monitorIntervalSeconds: 10, // how often expired or heartbeat-lapsed jobs are retried (default 60)
  // The monitor runs inside the supervise pass, so passes are max(monitor, supervise) apart (pg-boss dist/boss.js).
  // Run 1 left supervise at its default, 60; run 2 sets 10 (JR_SUPERVISE=10).
  superviseIntervalSeconds: Number(process.env.JR_SUPERVISE || 60),
  heartbeatSeconds: 10, // Q3 queue: a worker that stops beating for 10 s loses its job
  pollingIntervalSeconds: 2, // pg-boss default
  cronMonitorIntervalSeconds: 1, // Q5 only, so a 5-second cron can be watched in one minute (default 30)
};

export function newBoss(extra = {}) {
  return new PgBoss({ connectionString: URL, monitorIntervalSeconds: SETTINGS.monitorIntervalSeconds,
    superviseIntervalSeconds: SETTINGS.superviseIntervalSeconds, ...extra });
}
export function newPool() { return new pg.Pool({ connectionString: URL, max: 10 }); }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The keyed enqueue the ADR proposes: a key row and the job in the caller's transaction.
// At most one entry per key, ever: the key row is never deleted, the job row (the payload) may be.
export async function enqueueKeyed(boss, client, queue, key, payload, options = {}) {
  const r = await client.query('insert into jobs_keys(key) values ($1) on conflict do nothing returning key', [key]);
  if (r.rowCount === 0) return null;
  const db = { executeSql: (text, values) => client.query(text, values) };
  return boss.send(queue, payload, { ...options, db });
}
