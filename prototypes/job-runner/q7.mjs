// p4-06 round 1: Q7 (dead letter on every last-try path) and Q8 (retry limits), QUESTION.md addendum.
// Usage: JR_SUPERVISE=10 node q7.mjs <empty-data-dir> <results-file>
import EmbeddedPostgres from 'embedded-postgres';
import { fork } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { PORT, SETTINGS, newBoss, newPool, sleep } from './common.mjs';

const [dataDir, outFile] = process.argv.slice(2);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const results = { date: new Date().toISOString(), settings: SETTINGS,
  pgboss: JSON.parse(readFileSync('node_modules/pg-boss/package.json', 'utf8')).version };
const pgServer = new EmbeddedPostgres({ databaseDir: dataDir, user: 'jr', password: 'jr', port: PORT, persistent: true });
await pgServer.initialise(); await pgServer.start(); await pgServer.createDatabase('jr');
const pool = newPool();
const boss = newBoss({ schedule: false }); boss.on('error', (e) => log('boss error', e.message)); await boss.start();
const count = async (sql, a = []) => Number((await pool.query(sql, a)).rows[0].n);

// ---------- Q8: default retry limit, and ADR 0002's exact settings ----------
await boss.createQueue('jobs.giveup', { retryLimit: 5000, retryDelay: 60, retryBackoff: true, retryDelayMax: 540,
  retentionSeconds: 2592000, expireInSeconds: 900, heartbeatSeconds: 10, deleteAfterSeconds: 0 });
const LONG = { retryLimit: 5000, retryDelay: 60, retryBackoff: true, retryDelayMax: 540, retentionSeconds: 2592000,
  expireInSeconds: 900, heartbeatSeconds: 10, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' };
const ADR = {
  'messaging.signin': { retryLimit: 240, retryDelay: 15, retryBackoff: false, retentionSeconds: 7200, expireInSeconds: 60, heartbeatSeconds: 10, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' },
  'messaging.send': { retryLimit: 1000, retryDelay: 60, retryBackoff: true, retryDelayMax: 540, retentionSeconds: 345600, expireInSeconds: 300, heartbeatSeconds: 10, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' },
  'billing.events': LONG, 'closure.steps': LONG, 'billing.mandates': LONG,
  'billing.refunds': { ...LONG, retryLimit: 20 },
  'generation.attempts': { retryLimit: 2, retryDelay: 0, retryBackoff: false, retentionSeconds: 86400, expireInSeconds: 3600, heartbeatSeconds: 10, deleteAfterSeconds: 0, deadLetter: 'jobs.giveup' },
};
await boss.createQueue('no.limit.set');
const keys = ['retryLimit', 'retryDelay', 'retryBackoff', 'retryDelayMax', 'retentionSeconds', 'expireInSeconds', 'heartbeatSeconds', 'deleteAfterSeconds', 'deadLetter'];
const readBack = {}; let allMatch = true;
for (const [name, opt] of Object.entries(ADR)) {
  await boss.createQueue(name, opt);
  const q = await boss.getQueue(name);
  const mism = keys.filter((k) => k in opt && q[k] !== opt[k]).map((k) => `${k}: set ${opt[k]}, read ${q[k]}`);
  readBack[name] = mism.length ? mism : 'all as set'; if (mism.length) allMatch = false;
}
const dflt = await boss.getQueue('no.limit.set');
results.Q8 = { defaultRetryLimit: dflt.retryLimit, defaultRetentionSeconds: dflt.retentionSeconds, readBack, allMatch };
results.Q8.pass = dflt.retryLimit === 2 && allMatch;
log('Q8', JSON.stringify(results.Q8));

// ---------- Q7: dead letter on every last-try path ----------
const giveUps = []; // what the jobs.giveup worker ran
const lastSteps = { q7a: (d) => giveUps.push(['q7a', d.k]), q7b: (d) => giveUps.push(['q7b', d.k]), q7c: (d) => giveUps.push(['q7c', d.k]) };
const copies = [];
await boss.work('jobs.giveup', { pollingIntervalSeconds: 0.5, includeMetadata: true }, async ([j]) => {
  copies.push({ sourceName: j.sourceName, sourceId: j.sourceId, data: j.data });
  await lastSteps[j.sourceName](j.data);        // the source queue's last step, once
  await boss.deleteJob(j.sourceName, j.sourceId); // the original failed row
  setTimeout(() => boss.deleteJob('jobs.giveup', j.id).catch(() => {}), 500); // the copy, once completed
});
const base = { retryLimit: 0, deadLetter: 'jobs.giveup', deleteAfterSeconds: 0 };
await boss.createQueue('q7a', base);
await boss.createQueue('q7b', { ...base, expireInSeconds: 2 });
await boss.createQueue('q7c', { ...base, heartbeatSeconds: 10 });
await boss.work('q7a', { pollingIntervalSeconds: 0.5 }, async () => { throw new Error('provider refused'); });
await boss.work('q7b', { pollingIntervalSeconds: 0.5 }, async () => { await sleep(30000); });
const ids = { q7a: await boss.send('q7a', { k: 'a' }), q7b: await boss.send('q7b', { k: 'b' }), q7c: await boss.send('q7c', { k: 'c' }) };
const w = await new Promise((res) => { const p = fork('./q7-worker.mjs', [], { env: { ...process.env, JR_PORT: String(PORT) } });
  p.on('message', (m) => { if (m === 'running') res(p); }); });
const killedAt = Date.now(); w.kill('SIGKILL'); log('Q7 killed q7c worker');
for (let t = 0; t < 180 && copies.length < 3; t++) await sleep(500);
await sleep(2000);
const per = {};
for (const q of ['q7a', 'q7b', 'q7c']) {
  const c = copies.filter((x) => x.sourceName === q);
  per[q] = { copies: c.length, sourceIdMatches: c.length === 1 && c[0].sourceId === ids[q], dataKept: c.length === 1 && c[0].data.k === q.slice(2),
    lastStepRuns: giveUps.filter((g) => g[0] === q).length,
    originalRowsLeft: await count('select count(*) n from pgboss.job where id=$1', [ids[q]]) };
}
per.q7c.killToGiveUpSeconds = +((Date.now() - killedAt) / 1000).toFixed(1); // upper bound: measured after all three
const copiesLeft = await count(`select count(*) n from pgboss.job where name='jobs.giveup'`);
results.Q7 = { per, giveupCopiesLeft: copiesLeft };
results.Q7.pass = ['q7a', 'q7b', 'q7c'].every((q) => per[q].copies === 1 && per[q].sourceIdMatches && per[q].dataKept && per[q].lastStepRuns === 1 && per[q].originalRowsLeft === 0) && copiesLeft === 0;
log('Q7', JSON.stringify(results.Q7));

writeFileSync(outFile, JSON.stringify(results, null, 1) + '\n');
await boss.stop({ graceful: false }).catch(() => {}); await pool.end(); await pgServer.stop();
process.exit(0);
