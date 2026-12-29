// A worker process for worker-kill.test.ts: the jobs runner with every handler, as the app's worker entry would start it.
// F02_PAY_DB: the database. F02_HANG=1: a subscriber that never returns, registered before orders', so the process can
// be killed while it holds the confirmation. F02_RETRY_DELAY: the test-only retry delay. Tells its parent "ready", then "hung".
import { attach, onBillingEvent } from '../support.ts';

const url = process.env.F02_PAY_DB;
if (!url) throw new Error('F02_PAY_DB is not set');
const hang = process.env.F02_HANG === '1';
const { stack } = await attach(url, {
  role: 'worker',
  orders: true,
  seeded: true,
  jobs: process.env.F02_RETRY_DELAY ? { retryDelaySecondsForTests: Number(process.env.F02_RETRY_DELAY) } : {},
  before: hang ? (billing: any) => onBillingEvent(billing, 'PaymentConfirmed', async () => { process.send?.('hung'); await new Promise(() => {}); }) : undefined,
});
void stack;
process.send?.('ready');
setInterval(() => {}, 1 << 30);
