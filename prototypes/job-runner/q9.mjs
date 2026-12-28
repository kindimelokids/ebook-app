// p4-06-hosting-jobs.f1-retention-sweep: Q9 (QUESTION.md addendum). No job ends without its last step,
// pg-boss's retention deletion included. Usage: node q9.mjs <empty-data-dir> <results-file>
import EmbeddedPostgres from 'embedded-postgres';
import { PgBoss } from 'pg-boss';
import pg from 'pg';
import { fork } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';

const [dataDir, outFile] = process.argv.slice(2);
const port = 54331, url = `postgres://jr:jr@127.0.0.1:${port}/jr`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const TEN_YEARS = 315360000;
// Fixed before the run. The supervising instance's intervals are the round-2 probe's, so its sweep runs within seconds.
const SUP = { superviseIntervalSeconds: 2, monitorIntervalSeconds: 2, maintenanceIntervalSeconds: 1, schedule: false };
const results = { date: new Date().toISOString(), pgboss: JSON.parse(readFileSync('node_modules/pg-boss/package.json', 'utf8')).version,
  supervising: SUP, lostSweepEverySeconds: 1 };

const pgs = new EmbeddedPostgres({ databaseDir: dataDir, user: 'jr', password: 'jr', port, persistent: true });
await pgs.initialise(); await pgs.start(); await pgs.createDatabase('jr');
const pool = new pg.Pool({ connectionString: url });
const rows = async (sql, a = []) => (await pool.query(sql, a)).rows;
const n = async (sql, a = []) => Number((await rows(sql, a))[0].n);

let sup = new PgBoss({ connectionString: url, ...SUP }); sup.on('error', (e) => log('sup error', e.message)); await sup.start();
results.postgres = (await rows('show server_version'))[0].server_version;
await sup.createQueue('jobs.giveup', { retryLimit: 5000, retentionSeconds: TEN_YEARS, deleteAfterSeconds: 0 });

// Last steps, by source queue, from either path.
const lastSteps = [];
const record = (path, queue, data) => lastSteps.push({ path, queue, k: data?.k });
const count = (queue, path) => lastSteps.filter((s) => s.queue === queue && (!path || s.path === path)).length;

// ---------- Q9e (control, no trigger yet): the round-2 probe's loss ----------
await sup.createQueue('q9e', { retryLimit: 5, retentionSeconds: 3, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const eId = await sup.send('q9e', { k: 'e' });
await sleep(15000);
results.Q9e = { rowsLeft: await n('select count(*) n from pgboss.job where id=$1', [eId]),
  deadLetterCopies: await n(`select count(*) n from pgboss.job where name='jobs.giveup'`), lastSteps: count('q9e') };
results.Q9e.pass = results.Q9e.rowsLeft === 0 && results.Q9e.deadLetterCopies === 0 && results.Q9e.lastSteps === 0;
log('Q9e', JSON.stringify(results.Q9e));

// ---------- the guard: jobs_lost, the trigger, the sweep ----------
await pool.query(`
  create table jobs_lost(job_id uuid primary key, queue text not null, data jsonb, state text, lost_at timestamptz default now());
  create function jobs_on_delete() returns trigger language plpgsql as $$
  begin
    insert into public.jobs_lost(job_id, queue, data, state) values (OLD.id, OLD.name, OLD.data, OLD.state::text)
    on conflict do nothing;
    return OLD;
  end $$;
  create trigger jobs_lost_guard before delete on pgboss.job
    for each row when (OLD.state < 'active'::pgboss.job_state) execute function jobs_on_delete();`);
let reinserted = 0;
async function lostSweep() {
  for (const r of await rows('select job_id, queue, data from jobs_lost order by lost_at')) {
    if (await n('select count(*) n from pgboss.job where id=$1', [r.job_id])) { reinserted++; await pool.query('delete from jobs_lost where job_id=$1', [r.job_id]); continue; }
    record('lost', r.queue, r.data);           // the source queue's last step, once
    await pool.query('delete from jobs_lost where job_id=$1', [r.job_id]);
  }
}
const sweepTimer = setInterval(() => lostSweep().catch((e) => log('sweep error', e.message)), 1000);
// The dead-letter path, as ADR 0002 has it.
await sup.work('jobs.giveup', { pollingIntervalSeconds: 0.5, includeMetadata: true }, async ([j]) => {
  record('deadletter', j.sourceName, j.data);
  await sup.deleteJob(j.sourceName, j.sourceId);
  setTimeout(() => sup.deleteJob('jobs.giveup', j.id).catch(() => {}), 500);
});

// ---------- Q9a: created, retention 3 s, no worker, supervising instance ----------
await sup.createQueue('q9a', { retryLimit: 5, retentionSeconds: 3, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const aId = await sup.send('q9a', { k: 'a' });
await sleep(15000);
results.Q9a = { rowsLeft: await n('select count(*) n from pgboss.job where id=$1', [aId]), lastSteps: count('q9a'),
  lastStepPath: lastSteps.find((s) => s.queue === 'q9a')?.path ?? null, jobsLostLeft: await n('select count(*) n from jobs_lost') };
results.Q9a.pass = results.Q9a.rowsLeft === 0 && results.Q9a.lastSteps === 1 && results.Q9a.jobsLostLeft === 0;
log('Q9a', JSON.stringify(results.Q9a));

// ---------- Q9b: retry after a killed worker, retention 3 s ----------
await sup.createQueue('q9b', { retryLimit: 3, retryDelay: 60, retentionSeconds: 3, heartbeatSeconds: 10, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const bId = await sup.send('q9b', { k: 'b' });
const w = await new Promise((res) => { const p = fork('./q9-worker.mjs', [], { env: { ...process.env, JR_URL: url } });
  p.on('message', (m) => { if (m === 'running') res(p); }); });
const killedAt = Date.now(); w.kill('SIGKILL'); log('Q9b killed worker');
let sawRetry = false, bAt = null;
for (let t = 0; t < 200 && !bAt; t++) {
  const st = (await rows('select state from pgboss.job where id=$1', [bId]))[0]?.state; if (st === 'retry') sawRetry = true;
  if (count('q9b')) bAt = Date.now(); await sleep(500);
}
await sleep(1500);
results.Q9b = { sawRetryState: sawRetry, lastSteps: count('q9b'), lastStepPath: lastSteps.find((s) => s.queue === 'q9b')?.path ?? null,
  killToLastStepSeconds: bAt ? +((bAt - killedAt) / 1000).toFixed(1) : null, jobsLostLeft: await n('select count(*) n from jobs_lost') };
results.Q9b.pass = sawRetry && results.Q9b.lastSteps === 1 && results.Q9b.killToLastStepSeconds !== null && results.Q9b.killToLastStepSeconds < 100 && results.Q9b.jobsLostLeft === 0;
log('Q9b', JSON.stringify(results.Q9b));

// ---------- Q9d: the ADR's retention, supervising instance ----------
await sup.createQueue('q9d', { retryLimit: 5, retentionSeconds: TEN_YEARS, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const dId = await sup.send('q9d', { k: 'd' });
await sleep(15000);
results.Q9d = { retentionReadBack: (await sup.getQueue('q9d')).retentionSeconds,
  state: (await rows('select state from pgboss.job where id=$1', [dId]))[0]?.state ?? null, lastSteps: count('q9d') };
results.Q9d.pass = results.Q9d.retentionReadBack === TEN_YEARS && results.Q9d.state === 'created' && results.Q9d.lastSteps === 0;
log('Q9d', JSON.stringify(results.Q9d));

// ---------- Q9f: no false loss on normal paths ----------
await sup.createQueue('q9f', { retryLimit: 1, retryDelay: 1, retentionSeconds: TEN_YEARS, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const seen = {};
await sup.work('q9f', { pollingIntervalSeconds: 0.5 }, async ([j]) => {
  seen[j.data.k] = (seen[j.data.k] || 0) + 1;
  if (j.data.k === 'once' && seen.once === 1) throw new Error('first try fails');
  if (j.data.k === 'never') throw new Error('always fails');
});
const f1 = await sup.send('q9f', { k: 'once' }), f2 = await sup.send('q9f', { k: 'never' });
for (let t = 0; t < 60; t++) { const s1 = (await rows('select state from pgboss.job where id=$1', [f1]))[0]?.state;
  if (s1 === 'completed' && count('q9f', 'deadletter') === 1) break; await sleep(500); }
await sup.deleteJob('q9f', f1);                                    // jobs deletes a completed job
await sleep(3000);
results.Q9f = { onceTries: seen.once, neverTries: seen.never, lostPathLastSteps: count('q9f', 'lost'),
  deadLetterLastSteps: count('q9f', 'deadletter'), jobsLostLeft: await n('select count(*) n from jobs_lost'), reinsertedSkipped: reinserted,
  rowsLeft: await n(`select count(*) n from pgboss.job where name='q9f'`) };
results.Q9f.pass = results.Q9f.onceTries === 2 && results.Q9f.lostPathLastSteps === 0 && results.Q9f.deadLetterLastSteps === 1 && results.Q9f.jobsLostLeft === 0 && results.Q9f.rowsLeft === 0;
log('Q9f', JSON.stringify(results.Q9f));

// ---------- Q9c: worker down, only a web-built instance (supervise: false) ----------
clearInterval(sweepTimer);
await sup.stop({ graceful: false, wait: true }).catch(() => {});
const web = new PgBoss({ connectionString: url, supervise: false, schedule: false }); web.on('error', (e) => log('web error', e.message));
await web.start();
await web.createQueue('q9c', { retryLimit: 5, retentionSeconds: 3, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' });
const cId = await web.send('q9c', { k: 'c' });
await sleep(15000);
results.Q9c = { state: (await rows('select state from pgboss.job where id=$1', [cId]))[0]?.state ?? null, lastSteps: count('q9c'),
  jobsLostRows: await n('select count(*) n from jobs_lost') };
results.Q9c.pass = results.Q9c.state === 'created' && results.Q9c.lastSteps === 0 && results.Q9c.jobsLostRows === 0;
log('Q9c', JSON.stringify(results.Q9c));

results.lastSteps = lastSteps;
writeFileSync(outFile, JSON.stringify(results, null, 1) + '\n');
await web.stop({ graceful: false }).catch(() => {}); await pool.end(); await pgs.stop();
log('done', JSON.stringify(Object.fromEntries(['Q9a', 'Q9b', 'Q9c', 'Q9d', 'Q9e', 'Q9f'].map((q) => [q, results[q].pass]))));
process.exit(0);
