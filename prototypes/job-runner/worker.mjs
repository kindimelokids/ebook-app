// Q3's worker, run as its own process so it can be killed with SIGKILL.
// Each step's completion is a row; a step already done is skipped (the `jobs.step` idea).
import { newBoss, newPool, sleep, SETTINGS } from './common.mjs';

const pool = newPool();
const boss = newBoss({ schedule: false });
await boss.start();

async function step(jobId, name, fn) {
  const done = await pool.query('select 1 from q3_steps where job_id=$1 and step=$2', [jobId, name]);
  if (done.rowCount) return;
  await pool.query('insert into q3_step_runs(job_id, step, pid) values ($1,$2,$3)', [jobId, name, process.pid]);
  await fn();
  await pool.query('insert into q3_steps(job_id, step) values ($1,$2)', [jobId, name]);
}

await boss.work('q3', { pollingIntervalSeconds: SETTINGS.pollingIntervalSeconds }, async ([job]) => {
  await pool.query('insert into q3_attempts(job_id, pid) values ($1,$2)', [job.id, process.pid]);
  for (const s of ['write', 'images', 'render']) await step(job.id, s, () => sleep(4000));
});
process.send?.('ready');
