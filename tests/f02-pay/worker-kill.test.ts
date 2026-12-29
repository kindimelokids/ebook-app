// f02 AC26 fixtures: no worker when the capture comes, and a worker killed while it holds the confirmation.
// Run: node --import ./test/helpers/tsx-register.ts --test tests/f02-pay/worker-kill.test.ts
// Slow: it waits out ADR 0002 Decision 4's restart bound. The worker is a real child process, killed with SIGKILL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childExecArgv, deliver, drain, eventually, lazyWorld, shutdown, sleep, uid } from './support.ts';

const RETRY_DELAY_SECONDS = 1; // test-only (`retryDelaySecondsForTests`), set in every process, so a retry is not 60-120 s away
const world = lazyWorld(['orders', 'billing', 'jobs', 'catalog', 'db'], { orders: true, role: 'web', jobs: { retryDelaySecondsForTests: RETRY_DELAY_SECONDS } });
const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) c.kill('SIGKILL');
  await shutdown([world.peek()]);
});

function startWorker(url: string, hang: boolean): Promise<{ child: ChildProcess; messages: string[] }> {
  const child = spawn(process.execPath, [...childExecArgv(), fileURLToPath(new URL('./helpers/worker-entry.ts', import.meta.url))], {
    env: { ...process.env, F02_PAY_DB: url, F02_HANG: hang ? '1' : '0', F02_RETRY_DELAY: String(RETRY_DELAY_SECONDS) },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  children.push(child);
  const messages: string[] = [];
  child.on('message', (m) => messages.push(String(m)));
  return new Promise((resolve, reject) => {
    const t = setInterval(() => { if (messages.includes('ready')) { clearInterval(t); resolve({ child, messages }); } }, 100);
    child.once('exit', (code) => {
      clearInterval(t); // a worker that dies at start must not leave a timer that keeps the test run alive
      if (!messages.includes('ready')) reject(new Error(`the worker process exited with ${code} before it was ready`));
    });
  });
}

const FORM = { topic: 'Beekeeping for beginners', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [] };

async function openedOrder(w: any) {
  const userId = uid();
  const d = await w.orders.draft(FORM, { userId });
  assert.ok(d && !d.refused && d.orderId, `orders.draft refused: ${JSON.stringify(d)}`);
  const s = await w.orders.summary(d.orderId);
  const a = await w.orders.accept(d.orderId, 'money');
  assert.ok(a && a.paymentId, `orders.accept started no payment: ${JSON.stringify(a)} (price shown: ${JSON.stringify(s)})`);
  const po = w.fake.orders().find((x: any) => x.paymentId === a.paymentId);
  assert.ok(po, 'no payment was started at the provider');
  return { userId, orderId: d.orderId as string, paymentId: a.paymentId as string, providerOrderId: po.providerOrderId as string };
}

test('f02 AC26: a capture while no worker runs is held, and accepts the order once a worker starts: nothing lost, nothing twice', { timeout: 90_000 }, async () => {
  const w = await world.get(); // the web role: it enqueues and never runs a handler, and no other process works this database
  const o = await openedOrder(w);
  await deliver(w, o.providerOrderId, 'completed');
  await sleep(3000);
  assert.equal(await w.orders.order(o.orderId), null, 'the web process accepted the order: only a worker runs handlers');
  assert.equal((await w.billing.payment(o.paymentId)).state, 'unclaimed', 'a captured payment waits unclaimed');
  assert.ok((await w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events' and state = 'created'`))[0].n >= 1, 'the confirmation is waiting in the queue');
  const next = await w.stack({ role: 'worker', orders: true, jobs: { retryDelaySecondsForTests: RETRY_DELAY_SECONDS } });
  try {
    const view = await eventually('the waiting confirmation to accept the order', async () => next.orders.order(o.orderId), 45_000);
    assert.equal(view.paymentId, o.paymentId);
    await drain(next, ['billing.events'], 3000, 30_000);
    assert.equal((await next.orders.listFor(o.userId)).filter((x: any) => x.orderId === o.orderId).length, 1);
    assert.equal((await next.billing.payment(o.paymentId)).state, 'delivered');
  } finally {
    await next.stop(); // one worker per database at a time: this one is gone before the next test starts its own
  }
});

test('p6-f02-11 AC5 / f02 AC26: a worker killed while it holds the confirmation: a new worker accepts the order once, and the payment is claimed once', { timeout: 240_000 }, async () => {
  const w = await world.get();
  const o = await openedOrder(w);
  const doomed = await startWorker(w.pgUrl, true);
  await deliver(w, o.providerOrderId, 'completed'); // the capture is committed by the web process
  await eventually('the worker to take the confirmation and hang', () => doomed.messages.includes('hung'), 30_000);
  assert.ok((await w.billing.payment(o.paymentId)).capturedAt !== undefined, 'the capture is recorded');
  doomed.child.kill('SIGKILL'); // between the capture and the end of the handling
  await new Promise((r) => doomed.child.once('exit', r));

  // How long until the job is found again: the heartbeat lapses (10 s), the monitor and supervise passes (10 s each),
  // the poll (2 s), then the queue's own retry delay, which backoff doubles (known-issues-adr §ADR 0002 round 2, finding 2).
  const delay = (await w.db.query(`select retry_delay from pgboss.queue where name = 'billing.events'`))[0].retry_delay as number;
  const budgetMs = (10 + 10 + 10 + 2 + 3 * delay + 30) * 1000;

  // a new worker (this process) is the only one working this database now
  const next = await w.stack({ role: 'worker', orders: true, jobs: { retryDelaySecondsForTests: RETRY_DELAY_SECONDS } });
  try {
    const view = await eventually(`the confirmation to be handled by a new worker within ${budgetMs / 1000} s of the kill`, async () => next.orders.order(o.orderId), budgetMs, 500);
    assert.equal(view.state, 'accepted');
    assert.equal(view.paymentId, o.paymentId);
    await drain(next, ['billing.events'], 3000, 60_000);
    const mine = (await next.orders.listFor(o.userId)).filter((x: any) => x.orderId === o.orderId);
    assert.equal(mine.length, 1, 'the order was accepted ' + mine.length + ' times');
    assert.equal((await next.billing.payment(o.paymentId)).state, 'delivered');
    assert.equal(await next.billing.claim(o.paymentId), false, 'the payment was claimed once already');
    assert.equal((await w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events' and state in ('created','active','retry')`))[0].n, 0, 'the confirmation job is still waiting');
  } finally {
    await next.stop();
  }
});
