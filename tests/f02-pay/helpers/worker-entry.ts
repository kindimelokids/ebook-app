// A worker process for worker-kill.test.ts: the jobs runner with every handler, as the app's worker entry would start it.
// F02_PAY_DB: the database. F02_HANG=1: a subscriber that never returns, registered before orders', so the process can
// be killed while it holds the confirmation. Tells its parent "ready", then "hung".
import { attach } from '../support.ts';

const url = process.env.F02_PAY_DB;
if (!url) throw new Error('F02_PAY_DB is not set');
const hang = process.env.F02_HANG === '1';
const { stack } = await attach(url, {
  role: 'worker',
  orders: true,
  seeded: true,
  before: hang ? (billing: any) => billing.subscribe('PaymentConfirmed', async () => { process.send?.('hung'); await new Promise(() => {}); }) : undefined,
});
void stack;
process.send?.('ready');
setInterval(() => {}, 1 << 30);
