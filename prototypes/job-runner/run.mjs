// p4-06 job-runner prototype: answers Q1-Q6 of QUESTION.md on a local Postgres 17 (embedded-postgres).
// Usage: node run.mjs <empty-data-dir> <results-dir>
import EmbeddedPostgres from 'embedded-postgres';
import { fork } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PORT, SETTINGS, newBoss, newPool, sleep, enqueueKeyed } from './common.mjs';

const [dataDir, resultsDir] = process.argv.slice(2);
if (!dataDir || !resultsDir) { console.error('usage: node run.mjs <data-dir> <results-dir>'); process.exit(1); }
mkdirSync(resultsDir, { recursive: true });
const results = { date: new Date().toISOString(), node: process.version, settings: SETTINGS };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const pgServer = new EmbeddedPostgres({ databaseDir: dataDir, user: 'jr', password: 'jr', port: PORT, persistent: true });
await pgServer.initialise();
await pgServer.start();
await pgServer.createDatabase('jr');
let pool = newPool();
results.postgres = (await pool.query('show server_version')).rows[0].server_version;
results.pgboss = JSON.parse((await import('node:fs')).readFileSync('node_modules/pg-boss/package.json', 'utf8')).version;
await pool.query(`create table jobs_keys(key text primary key, created_at timestamptz default now());
  create table app_rows(i int primary key);
  create table q1_worked(i int primary key);
  create table q3_attempts(job_id uuid, pid int, at timestamptz default clock_timestamp());
  create table q3_step_runs(job_id uuid, step text, pid int, at timestamptz default clock_timestamp());
  create table q3_steps(job_id uuid, step text, at timestamptz default clock_timestamp(), primary key(job_id, step));`);

let boss = newBoss({ schedule: false });
boss.on('error', (e) => log('boss error', e.message));
await boss.start();
const count = async (sql, args = []) => Number((await pool.query(sql, args)).rows[0].n);

// ---------- Q1: enqueue inside our transaction takes effect only if it commits ----------
log('Q1');
await boss.createQueue('q1');
for (let i = 0; i < 40; i++) {
  const c = await pool.connect();
  await c.query('begin');
  await c.query('insert into app_rows(i) values ($1)', [i]);
  await boss.send('q1', { i }, { db: { executeSql: (t, v) => c.query(t, v) } });
  await c.query(i % 2 === 0 ? 'commit' : 'rollback');
  c.release();
}
const q1Jobs = await count(`select count(*) n from pgboss.job where name='q1'`);
await boss.work('q1', { pollingIntervalSeconds: 0.5, batchSize: 10 }, async (jobs) => {
  for (const j of jobs) await pool.query('insert into q1_worked(i) values ($1)', [j.data.i]);
});
for (let t = 0; t < 60 && (await count('select count(*) n from q1_worked')) < 20; t++) await sleep(500);
const worked = (await pool.query('select i from q1_worked order by i')).rows.map((r) => r.i);
results.Q1 = {
  committed: 20, rolledBack: 20, jobsAfterTrials: q1Jobs,
  workedAreExactlyCommitted: worked.length === 20 && worked.every((i) => i % 2 === 0),
  appRows: await count('select count(*) n from app_rows'),
};
results.Q1.pass = q1Jobs === 20 && results.Q1.workedAreExactlyCommitted;
log('Q1', results.Q1);

// ---------- Q2: one entry per key, ever; payload deletable while key kept ----------
log('Q2');
await boss.createQueue('q2');
const doneIds = [];
await boss.work('q2', { pollingIntervalSeconds: 0.5 }, async ([j]) => { doneIds.push(j.id); });
const keyed = async (key) => { const c = await pool.connect(); await c.query('begin');
  const id = await enqueueKeyed(boss, c, 'q2', key, { secret: 'contact@example.test' }); await c.query('commit'); c.release(); return id; };
const firstId = await keyed('rf-pay_1-1:decided');
for (let t = 0; t < 40 && !doneIds.includes(firstId); t++) await sleep(250);
await boss.deleteJob('q2', firstId); // the payload goes
const payloadRows = await count(`select count(*) n from pgboss.job where id=$1`, [firstId]);
const secondId = await keyed('rf-pay_1-1:decided');
const otherTrigger = await keyed('rf-pay_1-1:sweep:2026-12-29T10:10');
results.Q2 = { firstId, firstCompleted: doneIds.includes(firstId), payloadRowsAfterDelete: payloadRows,
  secondEnqueueSameKey: secondId, keyRowKept: await count(`select count(*) n from jobs_keys where key='rf-pay_1-1:decided'`),
  otherTriggerEnqueued: otherTrigger !== null };
results.Q2.pass = results.Q2.firstCompleted && payloadRows === 0 && secondId === null && results.Q2.keyRowKept === 1 && results.Q2.otherTriggerEnqueued;
log('Q2', results.Q2);

// ---------- Q3a: hard kill of the worker mid-job ----------
log('Q3a');
await boss.createQueue('q3', { heartbeatSeconds: SETTINGS.heartbeatSeconds, retryLimit: 3 });
const startWorker = () => new Promise((res) => { const p = fork('./worker.mjs', [], { env: { ...process.env, JR_PORT: String(PORT) } });
  p.on('message', (m) => m === 'ready' && res(p)); });
const q3Id = await boss.send('q3', { book: 'b1' });
const w1 = await startWorker();
for (let t = 0; t < 200; t++) { // wait until step 1 is done and step 2 has started
  if (await count(`select count(*) n from q3_step_runs where job_id=$1 and step='images'`, [q3Id])) break; await sleep(100); }
await sleep(1000);
const killedAt = Date.now();
w1.kill('SIGKILL');
log('Q3a killed worker', w1.pid);
const w2 = await startWorker();
let state;
for (let t = 0; t < 240; t++) { state = (await pool.query('select state from pgboss.job where id=$1', [q3Id])).rows[0]?.state;
  if (state === 'completed') break; await sleep(500); }
const attempts = (await pool.query('select pid, extract(epoch from at)*1000 ms from q3_attempts where job_id=$1 order by at', [q3Id])).rows;
const runs = (await pool.query('select step, count(*)::int n from q3_step_runs where job_id=$1 group by step order by step', [q3Id])).rows;
const completedAt = Number((await pool.query(`select extract(epoch from max(at))*1000 ms from q3_steps where job_id=$1`, [q3Id])).rows[0].ms);
results.Q3a = { finalState: state, attempts: attempts.length, attemptPids: attempts.map((a) => a.pid), killedPid: w1.pid, newPid: w2.pid,
  stepRuns: Object.fromEntries(runs.map((r) => [r.step, r.n])),
  killToResumeSeconds: attempts[1] ? +((attempts[1].ms - killedAt) / 1000).toFixed(1) : null,
  killToCompleteSeconds: +((completedAt - killedAt) / 1000).toFixed(1),
  boundSeconds: SETTINGS.heartbeatSeconds + Math.max(SETTINGS.monitorIntervalSeconds, SETTINGS.superviseIntervalSeconds) + SETTINGS.pollingIntervalSeconds };
results.Q3a.pass = state === 'completed' && results.Q3a.stepRuns.write === 1 && attempts.length === 2;
log('Q3a', results.Q3a);
w2.kill('SIGTERM');

// ---------- Q3b: Postgres stopped and started with jobs queued ----------
log('Q3b');
await boss.createQueue('q3b');
for (let i = 0; i < 10; i++) await boss.send('q3b', { i });
const beforeStop = await count(`select count(*) n from pgboss.job where name='q3b' and state='created'`);
await boss.stop({ graceful: false, wait: true }).catch(() => {});
await pool.end();
await pgServer.stop();
log('Q3b postgres stopped');
await pgServer.start();
pool = newPool();
boss = newBoss({ schedule: false }); boss.on('error', (e) => log('boss error', e.message)); await boss.start();
const afterStart = await count(`select count(*) n from pgboss.job where name='q3b' and state='created'`);
let q3bDone = 0;
await boss.work('q3b', { pollingIntervalSeconds: 0.5, batchSize: 10 }, async (jobs) => { q3bDone += jobs.length; });
for (let t = 0; t < 40 && q3bDone < 10; t++) await sleep(250);
results.Q3b = { queuedBeforeStop: beforeStop, queuedAfterStart: afterStart, workedAfterStart: q3bDone };
results.Q3b.pass = beforeStop === 10 && afterStart === 10 && q3bDone === 10;
log('Q3b', results.Q3b);

// ---------- Q4: messaging.signin's own capacity ----------
log('Q4');
await boss.createQueue('messaging.send');
await boss.createQueue('messaging.signin');
let sendActive = 0, sendMaxActive = 0;
await boss.work('messaging.send', { localConcurrency: 2, pollingIntervalSeconds: 2 }, async () => {
  sendActive++; sendMaxActive = Math.max(sendMaxActive, sendActive); await sleep(15000); sendActive--; });
const signinWaits = [];
await boss.work('messaging.signin', { localConcurrency: 1, pollingIntervalSeconds: 2 }, async ([j]) => {
  signinWaits.push(+((Date.now() - j.data.sentAt) / 1000).toFixed(2)); });
for (let i = 0; i < 8; i++) await boss.send('messaging.send', { i });
await sleep(3000);
const backlogAtFirstSignin = await count(`select count(*) n from pgboss.job where name='messaging.send' and state='created'`);
for (let i = 0; i < 5; i++) { await boss.send('messaging.signin', { i, sentAt: Date.now() }); await sleep(2000); }
for (let t = 0; t < 40 && signinWaits.length < 5; t++) await sleep(250);
results.Q4 = { sendWorkers: 2, sendJobs: 8, sendJobSeconds: 15, sendMaxActive, sendBacklogWhenSigninStarted: backlogAtFirstSignin,
  signinWaitsSeconds: signinWaits, signinMaxWaitSeconds: Math.max(...signinWaits) };
results.Q4.pass = signinWaits.length === 5 && results.Q4.signinMaxWaitSeconds < 5 && backlogAtFirstSignin > 0;
log('Q4', results.Q4);

// ---------- Q5: scheduler, two instances, once per occurrence ----------
log('Q5');
const s1 = newBoss({ cronMonitorIntervalSeconds: SETTINGS.cronMonitorIntervalSeconds });
const s2 = newBoss({ cronMonitorIntervalSeconds: SETTINGS.cronMonitorIntervalSeconds });
await s1.start(); await s2.start();
await s1.createQueue('q5');
await s1.schedule('q5', '*/5 * * * * *', { sweep: 'billing' }, { precision: 'second' });
const q5Start = Date.now();
await sleep(62000);
await s1.unschedule('q5');
const q5 = (await pool.query(`select extract(epoch from created_on)*1000 ms, extract(epoch from start_after)*1000 sa from pgboss.job where name='q5' order by created_on`)).rows;
const slots = q5.map((r) => Math.floor(Number(r.sa) / 5000));
results.Q5 = { windowSeconds: 62, instances: 2, jobs: q5.length, distinctSlots: new Set(slots).size,
  lateSecondsMax: q5.length ? +Math.max(...q5.map((r) => (Number(r.ms) - Math.floor(Number(r.sa) / 5000) * 5000) / 1000)).toFixed(2) : null,
  firstAfterSeconds: q5.length ? +((Number(q5[0].ms) - q5Start) / 1000).toFixed(2) : null };
results.Q5.pass = q5.length >= 11 && results.Q5.distinctSlots === q5.length;
log('Q5', results.Q5);
await s1.stop({ graceful: false }); await s2.stop({ graceful: false });

// ---------- Q6: backoff cap, and long retention ----------
log('Q6');
await boss.createQueue('q6', { retryLimit: 8, retryBackoff: true, retryDelay: 1, retryDelayMax: 4 });
const q6Times = [];
await boss.work('q6', { pollingIntervalSeconds: 2 }, async () => { q6Times.push(Date.now()); throw new Error('provider down'); });
const q6Id = await boss.send('q6', {});
for (let t = 0; t < 240; t++) { const s = (await pool.query('select state from pgboss.job where id=$1', [q6Id])).rows[0]?.state; if (s === 'failed') break; await sleep(500); }
const gaps = q6Times.slice(1).map((t, i) => +((t - q6Times[i]) / 1000).toFixed(2));
await boss.createQueue('billing.mandates', { retentionSeconds: 30 * 86400, retryLimit: 2100, retryBackoff: true, retryDelay: 60, retryDelayMax: 600 });
const mq = await boss.getQueue('billing.mandates');
results.Q6 = { attempts: q6Times.length, gapsSeconds: gaps, maxGapSeconds: Math.max(...gaps), allowedMaxGapSeconds: 4 + 2 * 2,
  longQueueReadBack: { retentionSeconds: mq.retentionSeconds, retryLimit: mq.retryLimit, retryDelayMax: mq.retryDelayMax },
  retrySpanAtCapDays: +((2100 * 600) / 86400).toFixed(2) };
results.Q6.pass = q6Times.length === 9 && results.Q6.maxGapSeconds <= 8 && mq.retentionSeconds === 30 * 86400;
log('Q6', results.Q6);

writeFileSync(`${resultsDir}/results.json`, JSON.stringify(results, null, 1) + '\n');
await boss.stop({ graceful: false }).catch(() => {});
await pool.end();
await pgServer.stop();
log('done', Object.fromEntries(['Q1', 'Q2', 'Q3a', 'Q3b', 'Q4', 'Q5', 'Q6'].map((q) => [q, results[q].pass])));
process.exit(0);
