// Q9b's worker: its own process, killed with SIGKILL while its job runs. It does not supervise.
import { PgBoss } from 'pg-boss';
const boss = new PgBoss({ connectionString: process.env.JR_URL, supervise: false, schedule: false });
await boss.start();
await boss.work('q9b', { pollingIntervalSeconds: 0.5 }, async () => { process.send?.('running'); await new Promise(() => {}); });
process.send?.('ready');
