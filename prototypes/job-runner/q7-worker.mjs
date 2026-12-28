// Q7(c)'s worker: its own process, killed with SIGKILL while its job runs.
import { newBoss } from './common.mjs';
const boss = newBoss({ schedule: false });
await boss.start();
await boss.work('q7c', { pollingIntervalSeconds: 0.5 }, async () => { process.send?.('running'); await new Promise(() => {}); });
process.send?.('ready');
