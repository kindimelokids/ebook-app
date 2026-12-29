// f02 AC26 fixture: the worker is killed between the capture and the acceptance. Run: node --test tests/f02-pay/worker-kill.test.ts
// Slow (it waits out the heartbeat bound of ADR 0002 Decision 4: 22 s). The worker is a real child process, killed with SIGKILL.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { deliver, drain, eventually, lazyWorld, shutdown, sleep, uid } from './support.ts';

const world = lazyWorld(['orders', 'billing', 'jobs', 'catalog', 'db'], { orders: true, role: 'web' });
const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) c.kill('SIGKILL');
  await shutdown([world.peek()]);
});

function startWorker(url: string, hang: boolean): Promise<{ child: ChildProcess; messages: string[] }> {
  const child = spawn(process.execPath, [fileURLToPath(new URL('./helpers/worker-entry.ts', import.meta.url))], {
    env: { ...process.env, F02_PAY_DB: url, F02_HANG: hang ? '1' : '0' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  children.push(child);
  const messages: string[] = [];
  child.on('message', (m) => messages.push(String(m)));
  return new Promise((resolve, reject) => {
    child.once('exit', (code) => { if (!messages.includes('ready')) reject(new Error(`the worker process exited with ${code} before it was ready`)); });
    const t = setInterval(() => { if (messages.includes('ready')) { clearInterval(t); resolve({ child, messages }); } }, 100);
  });
}

test('f02 AC26: a capture while no worker runs is held, and accepts the order once a worker starts: nothing lost, nothing twice', { timeout: 90_000 }, async () => {
  const w = await world.get(); // the web role: it enqueues and never runs a handler
  const userId = uid();
  const d = await w.orders.draft({ topic: 'Beekeeping for beginners', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [] }, { userId });
  assert.ok(d && !d.refused && d.orderId, `orders.draft refused: ${JSON.stringify(d)}`);
  await w.orders.accept(d.orderId, 'money');
  const po = [...w.fake.orders()].reverse().find((x: any) => x.ref === d.orderId);
  assert.ok(po, 'no payment was started at the provider');
  await deliver(w, po.providerOrderId, 'completed');
  await sleep(3000);
  assert.equal(await w.orders.order(d.orderId), null, 'the web process accepted the order: only a worker runs handlers');
  assert.equal((await w.billing.payment(po.paymentId)).state, 'unclaimed', 'a captured payment waits unclaimed');
  assert.ok((await w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events' and state = 'created'`))[0].n >= 1, 'the confirmation is waiting in the queue');
  const next = await w.stack({ role: 'worker', orders: true });
  try {
    const view = await eventually('the waiting confirmation to accept the order', async () => next.orders.order(d.orderId), 45_000);
    assert.equal(view.paymentId, po.paymentId);
    await drain(next, ['billing.events'], 3000, 30_000);
    assert.equal((await next.orders.listFor(userId)).filter((x: any) => x.orderId === d.orderId).length, 1);
    assert.notEqual((await next.billing.payment(po.paymentId)).state, 'unclaimed');
  } finally {
    await next.stop();
  }
});

test('f02 AC26: a worker killed while it holds the confirmation: a new worker accepts the order once, and the payment is claimed once', { timeout: 120_000 }, async () => {
  const w = await world.get();
  const userId = uid();
  const d = await w.orders.draft({ topic: 'Beekeeping for beginners', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [] }, { userId });
  assert.ok(d && !d.refused && d.orderId, `orders.draft refused: ${JSON.stringify(d)}`);
  await w.orders.accept(d.orderId, 'money');
  const po = [...w.fake.orders()].reverse().find((x: any) => x.ref === d.orderId);
  assert.ok(po, 'no payment was started at the provider');

  const doomed = await startWorker(w.pgUrl, true);
  await deliver(w, po.providerOrderId, 'completed'); // the capture is committed by the web process
  await eventually('the worker to take the confirmation and hang', () => doomed.messages.includes('hung'), 30_000);
  assert.equal((await w.billing.payment(po.paymentId)).capturedAt !== undefined, true, 'the capture is recorded');
  doomed.child.kill('SIGKILL'); // between the capture and the end of the handling

  // a new worker (this process, which has the same handlers) finds the job again once its heartbeat has lapsed
  const next = await w.stack({ role: 'worker', orders: true });
  try {
    const view = await eventually('the confirmation to be handled by a new worker after the kill', async () => next.orders.order(d.orderId), 90_000, 500);
    assert.equal(view.state, 'accepted');
    assert.equal(view.paymentId, po.paymentId);
    await drain(next, ['billing.events'], 3000, 60_000);
    const mine = (await next.orders.listFor(userId)).filter((x: any) => x.orderId === d.orderId);
    assert.equal(mine.length, 1, 'the order was accepted ' + mine.length + ' times');
    assert.notEqual((await next.billing.payment(po.paymentId)).state, 'unclaimed');
    assert.equal(await next.billing.claim(po.paymentId), false, 'the payment was claimed once already');
    assert.equal((await w.db.query(`select count(*)::int as n from pgboss.job where name = 'billing.events' and state in ('created','active','retry')`))[0].n, 0, 'the confirmation job is still waiting');
  } finally {
    await next.stop();
  }
});
