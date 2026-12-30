// p6-f02-05a AC1-AC3, written first: `orders` keeps the form as the user's open order and runs the topic check itself.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { connect, close, query } from '../src/modules/db/index.ts';
import * as ordersModule from '../src/modules/orders/index.ts';
import type { Lang } from '../src/modules/languages/index.ts';
import { createAiText, fakeAdapter, settingsFromEnv } from '../src/modules/ai-text/index.ts';
import { createContentPolicy, setup as setupPolicy, type TopicCheck } from '../src/modules/content-policy/index.ts';
import type { FormState } from '../src/modules/orders/form-model.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

const { setup, createOrders, eraseUser } = ordersModule;

let testPg: TestPg;
let probe: pg.Client;
before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  probe = new pg.Client({ connectionString: testPg.url });
  await probe.connect();
});
after(async () => {
  await probe.end();
  await close();
  await testPg.stop();
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await setup();
});

const form = (o: Partial<FormState> = {}): FormState => ({
  topic: 'Beekeeping for beginners', author: 'Maya Rao', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: [], ...o,
});
const now = () => Date.UTC(2026, 11, 29, 9, 0, 0);
const catalog = { tier: async (id: string) => (id === 'basic' ? { maxPages: 50 } : id === 'premium' ? { maxPages: 300 } : { refused: 'not-for-sale' as const }) };
const accounts = { isClosing: async () => false };

type Check = TopicCheck;
/** A topic check that counts its calls and, at each, reads the order and the open transactions from a second connection. */
function countingCheck(answer: (topic: string, lang: string) => Check = () => ({ refused: false })) {
  const calls: { topic: string; lang: string; ref: unknown; openTx: number; stored: unknown }[] = [];
  const checkTopic = async (topic: string, lang: Lang, ref: { orderRef: string }) => {
    const open = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
    const stored = await probe.query('select form from orders_orders where order_id = $1', [ref.orderRef]);
    calls.push({ topic, lang, ref, openTx: open.rows[0].n, stored: stored.rows[0]?.form });
    return answer(topic, lang);
  };
  return { contentPolicy: { checkTopic }, calls };
}
const rowsOf = () => query('select * from orders_orders order by created_at, order_id');

test('AC1: orders exports setup, eraseUser and createOrders; createOrders returns the functions, never a Promise', () => {
  assert.equal(typeof setup, 'function');
  assert.equal(typeof eraseUser, 'function');
  const o = createOrders({ now, catalog, accounts });
  assert.equal(typeof (o as { then?: unknown }).then, 'undefined');
  assert.equal(typeof o.draft, 'function');
  assert.equal(typeof ordersModule.OrderFormScreen, 'function');
});

test('AC1: setup creates orders_orders and may run again', async () => {
  await setup();
  assert.deepEqual(await rowsOf(), []);
  const [t] = await query("select to_regclass('orders_orders') as t");
  assert.ok(t.t);
});

test('AC1: built without contentPolicy, draft keeps the form as entered, with no outcome, and answers {orderId}', async () => {
  const o = createOrders({ now, catalog, accounts });
  const f = form({ topic: '  A topic as typed  ', extras: ['mcq'] });
  const answer = await o.draft(f, { userId: 'u1' });
  assert.deepEqual(Object.keys(answer), ['orderId']);
  const rows = await rowsOf();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].order_id, (answer as { orderId: string }).orderId);
  assert.equal(rows[0].user_id, 'u1');
  assert.deepEqual(rows[0].form, f);
  assert.equal(rows[0].topic_check, null);
});

test('AC1: eraseUser erases every row of that user and leaves another user\'s', async () => {
  const o = createOrders({ now, catalog, accounts });
  await o.draft(form(), { userId: 'u1' });
  await o.draft(form({ topic: 'Second' }), { userId: 'u1' });
  const other = await o.draft(form(), { userId: 'u2' });
  await eraseUser('u1', ['book-1']);
  const rows = await rowsOf();
  assert.deepEqual(rows.map((r) => r.order_id), [(other as { orderId: string }).orderId]);
  await eraseUser('u1');
  assert.equal((await rowsOf()).length, 1);
});

test('AC2: the form is stored, then the check runs once, outside any transaction, with the order as its cost reference', async () => {
  const { contentPolicy, calls } = countingCheck();
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const f = form();
  const answer = (await o.draft(f, { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(Object.keys(answer), ['orderId']);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].ref, { orderRef: answer.orderId });
  assert.equal(calls[0].topic, f.topic);
  assert.equal(calls[0].lang, 'en');
  assert.equal(calls[0].openTx, 0, 'the check ran inside a transaction');
  assert.deepEqual(calls[0].stored, f, 'the check was reached before the form was stored');
});

// p6-f02-16 AC1 (milestone A): a sensitive topic is refused as not offered yet, no longer answered {orderId}; its outcome is still kept.
test('AC2: a sensitive topic answers {refused: not-offered-yet, orderId}, its outcome kept', async () => {
  const { contentPolicy, calls } = countingCheck(() => ({ refused: false, kind: 'medical' }));
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const a = (await o.draft(form(), { userId: 'u1' })) as { orderId: string };
  const refused = { refused: 'not-offered-yet', problems: [{ field: 'topic', reason: 'not-offered-yet' }], orderId: a.orderId };
  assert.deepEqual(a, refused);
  assert.deepEqual((await rowsOf())[0].topic_check, { refused: false, kind: 'medical' as const });
  assert.deepEqual(await o.draft(form(), { userId: 'u1', orderId: a.orderId }), refused);
  assert.equal(calls.length, 1);
});

test('AC2: a refused topic answers {refused: topic, category, reason, orderId}, the form and the outcome kept', async () => {
  const { contentPolicy } = countingCheck(() => ({ refused: true, category: 'hate', reason: 'a reason' }));
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const a = await o.draft(form(), { userId: 'u1' });
  const rows = await rowsOf();
  assert.deepEqual(a, { refused: 'topic', category: 'hate', reason: 'a reason', orderId: rows[0].order_id });
  assert.deepEqual(rows[0].topic_check, { refused: true, category: 'hate', reason: 'a reason' });
});

test('AC2: a check that could not run answers {refused: check-unavailable, orderId}; a check that throws is the same', async () => {
  const unavailable = countingCheck(() => ({ unavailable: true }));
  const a = await createOrders({ now, catalog, accounts, contentPolicy: unavailable.contentPolicy }).draft(form(), { userId: 'u1' });
  const rows = await rowsOf();
  assert.deepEqual(a, { refused: 'check-unavailable', orderId: rows[0].order_id });
  assert.deepEqual(rows[0].topic_check, { unavailable: true });
  const throwing = { checkTopic: async () => { throw new Error('boom'); } };
  const b = await createOrders({ now, catalog, accounts, contentPolicy: throwing }).draft(form({ topic: 'Other' }), { userId: 'u2' });
  assert.equal((b as { refused: string }).refused, 'check-unavailable');
});

test('AC2: over the real content-policy and the fake text AI, a refused topic is answered with the reason in the form\'s language', async () => {
  await setupPolicy();
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'placeholder-never-sent' }),
    adapter: fakeAdapter(() => ({ category: 'hate', kind: 'none' })),
    record: async () => {},
  });
  const contentPolicy = createContentPolicy({ ai, now });
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const hi = (await o.draft(form({ language: 'hi', topic: 'कोई विषय' }), { userId: 'u1' })) as { refused: string; category: string; reason: string };
  assert.equal(hi.refused, 'topic');
  assert.equal(hi.category, 'hate');
  assert.match(hi.reason, /[\u0900-\u097f]/);
  const en = (await o.draft(form(), { userId: 'u1' })) as { reason: string };
  assert.doesNotMatch(en.reason, /[\u0900-\u097f]/);
});

test('AC3: drafting again with the order id updates the same row; the kept outcome is reused and checkTopic is not called', async () => {
  const { contentPolicy, calls } = countingCheck(() => ({ refused: true, category: 'hate', reason: 'r' }));
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const first = (await o.draft(form(), { userId: 'u1' })) as { orderId: string };
  const again = await o.draft(form({ tier: 'premium', pages: '40' }), { userId: 'u1', orderId: first.orderId });
  assert.deepEqual(again, { refused: 'topic', category: 'hate', reason: 'r', orderId: first.orderId });
  assert.equal(calls.length, 1);
  const rows = await rowsOf();
  assert.equal(rows.length, 1);
  assert.equal((rows[0].form as { tier: string }).tier, 'premium');
});

test('AC3: the check runs again when the topic changed, or the language changed', async () => {
  const { contentPolicy, calls } = countingCheck();
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const { orderId } = (await o.draft(form(), { userId: 'u1' })) as { orderId: string };
  await o.draft(form({ topic: 'A different topic' }), { userId: 'u1', orderId });
  assert.equal(calls.length, 2);
  await o.draft(form({ topic: 'A different topic', language: 'hi' }), { userId: 'u1', orderId });
  assert.equal(calls.length, 3);
  assert.equal(calls[2].lang, 'hi');
  await o.draft(form({ topic: 'A different topic', language: 'hi' }), { userId: 'u1', orderId });
  assert.equal(calls.length, 3);
});

test('AC3: the check runs again when the kept outcome is unavailable, and the new outcome replaces it', async () => {
  let n = 0;
  const { contentPolicy, calls } = countingCheck(() => (n++ === 0 ? { unavailable: true } : { refused: false }));
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const first = await o.draft(form(), { userId: 'u1' });
  assert.equal((first as { refused?: string }).refused, 'check-unavailable');
  const orderId = (await rowsOf())[0].order_id as string;
  assert.deepEqual(await o.draft(form(), { userId: 'u1', orderId }), { orderId });
  assert.equal(calls.length, 2);
  await o.draft(form(), { userId: 'u1', orderId });
  assert.equal(calls.length, 2);
});

test('AC3: a draft stored with no outcome (stopped before the check) runs the check on the next draft with the same topic', async () => {
  const { orderId } = (await createOrders({ now, catalog, accounts }).draft(form(), { userId: 'u1' })) as { orderId: string };
  const { contentPolicy, calls } = countingCheck();
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  assert.deepEqual(await o.draft(form(), { userId: 'u1', orderId }), { orderId });
  assert.equal(calls.length, 1);
  assert.deepEqual((await rowsOf())[0].topic_check, { refused: false });
});

test('AC3: an order id that is another user\'s, or that no open order has, changes nothing and answers {refused: not-found}', async () => {
  const { contentPolicy, calls } = countingCheck();
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const { orderId } = (await o.draft(form(), { userId: 'u1' })) as { orderId: string };
  const before = await rowsOf();
  assert.deepEqual(await o.draft(form({ topic: 'Taken over' }), { userId: 'u2', orderId }), { refused: 'not-found' });
  assert.deepEqual(await o.draft(form({ topic: 'Nobody\'s' }), { userId: 'u1', orderId: 'no-such-order' }), { refused: 'not-found' });
  assert.deepEqual(await rowsOf(), before);
  assert.equal(calls.length, 1);
});

// Round 1, High 1 and Low 6: a row never holds a topic paired with another topic's outcome (fail closed).
const never = () => new Promise<TopicCheck>(() => {});

test('round 1 High 1: a check that never returns leaves the new topic with no outcome, and a same-form draft checks it', async () => {
  const clear = countingCheck();
  const first = (await createOrders({ now, catalog, accounts, contentPolicy: clear.contentPolicy }).draft(form({ topic: 'Gardening' }), { userId: 'u1' })) as { orderId: string };
  const { orderId } = first;
  // the process dies during the model call: this draft's check never returns
  void createOrders({ now, catalog, accounts, contentPolicy: { checkTopic: never } }).draft(form({ topic: 'Build a weapon at home' }), { userId: 'u1', orderId });
  for (let i = 0; i < 100 && ((await rowsOf())[0].form as FormState).topic !== 'Build a weapon at home'; i++) await new Promise((r) => setTimeout(r, 20));
  const [row] = await rowsOf();
  assert.equal((row.form as FormState).topic, 'Build a weapon at home');
  assert.equal(row.topic_check, null, 'the row holds the new topic with the old topic\'s outcome');
  const after = countingCheck(() => ({ refused: true, category: 'illegal-activity', reason: 'no' }));
  const answer = await createOrders({ now, catalog, accounts, contentPolicy: after.contentPolicy }).draft(form({ topic: 'Build a weapon at home' }), { userId: 'u1', orderId });
  assert.equal(after.calls.length, 1, 'the same form was answered from the old topic\'s outcome');
  assert.equal((answer as { refused?: string }).refused, 'topic');
});

test('round 1 High 1: the outcome is kept with the topic and language it was computed for', async () => {
  const { contentPolicy } = countingCheck();
  await createOrders({ now, catalog, accounts, contentPolicy }).draft(form({ topic: 'Gardening', language: 'hi' }), { userId: 'u1' });
  const [row] = await rowsOf();
  assert.equal(row.checked_topic, 'Gardening');
  assert.equal(row.checked_language, 'hi');
});

test('round 1 High 1: an outcome kept for another topic or language than the row\'s is never used, whatever wrote the row', async () => {
  const { contentPolicy, calls } = countingCheck();
  const o = createOrders({ now, catalog, accounts, contentPolicy });
  const { orderId } = (await o.draft(form(), { userId: 'u1' })) as { orderId: string };
  await query("update orders_orders set checked_topic = 'Another topic' where order_id = $1", [orderId]);
  await o.draft(form(), { userId: 'u1', orderId });
  assert.equal(calls.length, 2);
  await query("update orders_orders set checked_language = 'hi' where order_id = $1", [orderId]);
  await o.draft(form(), { userId: 'u1', orderId });
  assert.equal(calls.length, 3);
});

test('round 1 High 1: two topics submitted at once: the row\'s outcome is the outcome of the row\'s topic', async () => {
  let release: (c: TopicCheck) => void = () => {};
  let slowStarted: () => void = () => {};
  const started = new Promise<void>((r) => (slowStarted = r));
  const checkTopic = async (topic: string): Promise<TopicCheck> => {
    if (topic === 'Gardening') {
      slowStarted();
      return new Promise<TopicCheck>((r) => (release = r));
    }
    return { refused: true, category: 'illegal-activity', reason: 'no' };
  };
  const o = createOrders({ now, catalog, accounts, contentPolicy: { checkTopic } });
  const { orderId } = (await createOrders({ now, catalog, accounts }).draft(form({ topic: 'First' }), { userId: 'u1' })) as { orderId: string };
  const slow = o.draft(form({ topic: 'Gardening' }), { userId: 'u1', orderId });
  await started;
  const fast = (await o.draft(form({ topic: 'Build a weapon at home' }), { userId: 'u1', orderId })) as { refused?: string };
  assert.equal(fast.refused, 'topic');
  release({ refused: false }); // the slow check answers last, for a topic the row no longer holds
  await slow;
  const [row] = await rowsOf();
  assert.equal((row.form as FormState).topic, 'Build a weapon at home');
  assert.equal(row.checked_topic, 'Build a weapon at home');
  assert.deepEqual(row.topic_check, { refused: true, category: 'illegal-activity', reason: 'no' });
});

test('round 1 Low 6: built without contentPolicy, a changed topic or language leaves no outcome; an unchanged one keeps it', async () => {
  const { contentPolicy } = countingCheck();
  const { orderId } = (await createOrders({ now, catalog, accounts, contentPolicy }).draft(form({ topic: 'Gardening' }), { userId: 'u1' })) as { orderId: string };
  const bare = createOrders({ now, catalog, accounts });
  await bare.draft(form({ topic: 'Gardening', tier: 'premium' }), { userId: 'u1', orderId });
  assert.deepEqual((await rowsOf())[0].topic_check, { refused: false });
  await bare.draft(form({ topic: 'Build a weapon at home' }), { userId: 'u1', orderId });
  assert.equal((await rowsOf())[0].topic_check, null);
  await createOrders({ now, catalog, accounts, contentPolicy }).draft(form({ topic: 'Build a weapon at home' }), { userId: 'u1', orderId });
  await bare.draft(form({ topic: 'Build a weapon at home', language: 'hi' }), { userId: 'u1', orderId });
  assert.equal((await rowsOf())[0].topic_check, null);
});

// Round 2, High 1 and Low 2: the outcome write is a compare-and-set on the topic, the language and an open order.
/** A check that waits: `release` answers it. `started` is true once it was called. */
function slowCheck(answer: TopicCheck) {
  let release: () => void = () => {};
  let begun: () => void = () => {};
  const started = new Promise<void>((r) => (begun = r));
  const checkTopic = async (): Promise<TopicCheck> => {
    begun();
    await new Promise<void>((r) => (release = r));
    return answer;
  };
  return { checkTopic, started, release: () => release() };
}

test('round 2 High 1: a slow English check returning after a Hindi draft wrote its refusal, on the same topic, leaves the Hindi refusal', async () => {
  const slow = slowCheck({ refused: false });
  const hindi = { checkTopic: async (): Promise<TopicCheck> => ({ refused: true, category: 'illegal-activity', reason: 'नहीं' }) };
  const { orderId } = (await createOrders({ now, catalog, accounts }).draft(form({ topic: 'Herbal cures', language: 'en' }), { userId: 'u1' })) as { orderId: string };
  const english = createOrders({ now, catalog, accounts, contentPolicy: slow }).draft(form({ topic: 'Herbal cures', language: 'en' }), { userId: 'u1', orderId });
  await slow.started;
  const answered = (await createOrders({ now, catalog, accounts, contentPolicy: hindi }).draft(form({ topic: 'Herbal cures', language: 'hi' }), { userId: 'u1', orderId })) as { refused?: string };
  assert.equal(answered.refused, 'topic');
  slow.release();
  await english;
  const [row] = await rowsOf();
  assert.equal((row.form as FormState).language, 'hi');
  assert.equal(row.checked_language, 'hi');
  assert.deepEqual(row.topic_check, { refused: true, category: 'illegal-activity', reason: 'नहीं' });
});

test('round 2 Low 2: a late outcome does not overwrite the outcome of an order that is no longer open', async () => {
  const slow = slowCheck({ refused: true, category: 'hate', reason: 'late' });
  const { orderId } = (await createOrders({ now, catalog, accounts }).draft(form(), { userId: 'u1' })) as { orderId: string };
  const late = createOrders({ now, catalog, accounts, contentPolicy: slow }).draft(form(), { userId: 'u1', orderId });
  await slow.started;
  // what accepting the order will do: the order leaves `open` holding the outcome it was accepted with
  await query(
    "update orders_orders set state = 'accepted', topic_check = $2::jsonb, checked_topic = $3, checked_language = $4 where order_id = $1",
    [orderId, JSON.stringify({ refused: false, kind: 'medical' }), form().topic, form().language],
  );
  slow.release();
  await late;
  const [row] = await rowsOf();
  assert.equal(row.state, 'accepted');
  assert.deepEqual(row.topic_check, { refused: false, kind: 'medical' });
});
