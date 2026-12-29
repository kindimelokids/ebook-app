// A second process for jobs.test.ts: starts jobs on the empty database in F02_PAY_DB, twice, and exits 0 only if both
// starts worked and jobs_lost and its guard trigger on pgboss.job exist afterwards.
import { attach } from '../support.ts';

const url = process.env.F02_PAY_DB;
if (!url) throw new Error('F02_PAY_DB is not set');
const first = await attach(url, { role: 'worker', jobsOnly: true });
const second = await attach(url, { role: 'web', jobsOnly: true });
const { db } = first;
const table = await db.query(`select to_regclass('jobs_lost') as t`);
const triggers = await db.query(`select count(*)::int as n from pg_trigger where tgrelid = 'pgboss.job'::regclass and not tgisinternal`);
await second.stack.stop();
await first.stack.stop();
await db.close();
if (!table[0].t) { console.error('jobs_lost does not exist'); process.exit(2); }
if (triggers[0].n < 1) { console.error('no guard trigger on pgboss.job'); process.exit(3); }
process.exit(0);
