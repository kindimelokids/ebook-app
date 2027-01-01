// p6-f02-08 AC1-AC5, written first: `orders.draft` refuses an incomplete form or an out-of-range page count with the field or the range
// named, before the topic check; the draft carries the type's default reader level; a stored draft is found as entered.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { setup, createOrders } from '../src/modules/orders/index.ts';
import { asKept, readPages, type FormState } from '../src/modules/orders/form-model.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let testPg: TestPg;
before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
});
after(async () => {
  await close();
  await testPg.stop();
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await setup();
});

const form = (o: Partial<FormState> = {}): FormState => ({
  topic: 'Beekeeping for beginners', author: 'Maya Rao', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: null, extras: [], ...o,
});
const now = () => Date.UTC(2026, 11, 30, 9, 0, 0);
const catalog = { tier: async (id: string) => (id === 'basic' ? { maxPages: 50 } : id === 'premium' ? { maxPages: 300 } : { refused: 'not-for-sale' as const }) };
const accounts = { isClosing: async () => false };

function makeOrders() {
  const asked: string[] = [];
  const contentPolicy = {
    checkTopic: async (topic: string) => {
      asked.push(topic);
      return { refused: false as const };
    },
  };
  return { orders: createOrders({ now, catalog, accounts, contentPolicy }), asked };
}
type Refusal = { refused: 'incomplete'; problems: { field: string; reason: string; tier?: string | null; range?: number[] | null }[]; orderId: string };
const rows = () => query('select * from orders_orders order by created_at, order_id') as Promise<Record<string, any>[]>;

test('AC1: an empty topic, or no type, language, tier or page count, is refused with the field named; the check is not run', async () => {
  const cases: [Partial<FormState>, string][] = [
    [{ topic: '' }, 'topic'],
    [{ topic: '   ' }, 'topic'],
    [{ author: '' }, 'author'],
    [{ author: '  \t ' }, 'author'],
    [{ type: null }, 'type'],
    [{ language: null }, 'language'],
    [{ tier: null }, 'tier'],
    [{ pages: '' }, 'pages'],
  ];
  for (const [change, field] of cases) {
    const { orders, asked } = makeOrders();
    const answer = (await orders.draft(form(change), { userId: 'u1' })) as unknown as Refusal;
    assert.equal(answer.refused, 'incomplete', field);
    assert.deepEqual(answer.problems, [{ field, reason: 'missing' }], field);
    assert.equal(typeof answer.orderId, 'string');
    assert.deepEqual(asked, [], `${field}: the topic check ran`);
  }
});

test('AC1: every missing field is named in one answer, in form order, and nothing is run or charged', async () => {
  const { orders, asked } = makeOrders();
  const answer = (await orders.draft(form({ topic: '', author: '', type: null, language: null, tier: null, pages: '' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual(answer.problems.map((p) => p.field), ['topic', 'author', 'type', 'language', 'tier', 'pages']);
  assert.deepEqual(asked, []);
  const [row] = await rows();
  assert.equal(row.topic_check, null, 'an outcome was kept for a check that never ran');
});

test('AC1: a refused form is kept as entered, as the user\'s open order; the next try on that order goes on once it is complete', async () => {
  const { orders, asked } = makeOrders();
  const entered = form({ topic: 'Half a form', tier: null });
  const a = (await orders.draft(entered, { userId: 'u1' })) as unknown as Refusal;
  const [row] = await rows();
  assert.equal(row.order_id, a.orderId);
  assert.deepEqual(row.form, entered);
  assert.equal(row.state, 'open');
  const b = await orders.draft(form({ topic: 'Half a form' }), { userId: 'u1', orderId: a.orderId });
  assert.deepEqual(b, { orderId: a.orderId });
  assert.equal((await rows()).length, 1);
  assert.deepEqual(asked, ['Half a form']);
});

test('AC1: a book language the core does not offer, sent by a crafted request, is refused with the language named; the check is not run', async () => {
  for (const language of ['fr', 'mr', 'ur', 'EN', '']) {
    const { orders, asked } = makeOrders();
    const answer = (await orders.draft(form({ language: language as never }), { userId: 'u1' })) as unknown as Refusal;
    assert.equal(answer.refused, 'incomplete', language);
    assert.deepEqual(answer.problems.map((p) => p.field), ['language'], language);
    assert.deepEqual(asked, [], language);
  }
});

test('AC1: without a content-policy the refusals are the same (the topic check is the last step either way)', async () => {
  const orders = createOrders({ now, catalog, accounts });
  const answer = (await orders.draft(form({ topic: '' }), { userId: 'u1' })) as unknown as Refusal;
  assert.equal(answer.refused, 'incomplete');
});

test('AC1: an order that is not the user\'s open one is not-found, not a refusal of its form', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form(), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(await orders.draft(form({ topic: '' }), { userId: 'u2', orderId: a.orderId }), { refused: 'not-found' });
});

test('AC2: 24 up to the tier\'s maximum is accepted', async () => {
  for (const [tier, pages] of [['basic', '24'], ['basic', '50'], ['premium', '24'], ['premium', '300']] as const) {
    const { orders } = makeOrders();
    const answer = await orders.draft(form({ tier, pages }), { userId: 'u1' });
    assert.deepEqual(Object.keys(answer), ['orderId'], `${tier} ${pages}`);
  }
});

test('AC2: below 24 or above the maximum is refused with the range, and the check is not run', async () => {
  const { orders, asked } = makeOrders();
  const low = (await orders.draft(form({ pages: '23' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual(low.problems, [{ field: 'pages', reason: 'too-few', tier: 'basic', range: [24, 50] }]);
  const high = (await orders.draft(form({ pages: '51' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual(high.problems, [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(asked, []);
});

test('AC2: the range is the one catalog gives now: a changed maximum is the new range', async () => {
  let max = 50;
  const orders = createOrders({ now, catalog: { tier: async () => ({ maxPages: max }) }, accounts });
  assert.equal(Object.keys(await orders.draft(form({ pages: '60' }), { userId: 'u1' }))[0], 'refused');
  max = 80;
  assert.deepEqual(Object.keys(await orders.draft(form({ pages: '60' }), { userId: 'u1' })), ['orderId']);
});

test('AC2: a change to a tier whose maximum is below the count is refused on the same order, and back to one that holds it is accepted', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form({ tier: 'premium', pages: '120' }), { userId: 'u1' })) as { orderId: string };
  const down = (await orders.draft(form({ tier: 'basic', pages: '120' }), { userId: 'u1', orderId: a.orderId })) as unknown as Refusal;
  assert.deepEqual(down.problems, [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(await orders.draft(form({ tier: 'premium', pages: '120' }), { userId: 'u1', orderId: a.orderId }), { orderId: a.orderId });
});

test('AC2/AC5: Standard is not for sale while catalog has no terms for it: a crafted form naming it is refused, the tier named', async () => {
  const { orders, asked } = makeOrders();
  const answer = (await orders.draft(form({ tier: 'standard' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual(answer.problems, [{ field: 'tier', reason: 'not-for-sale' }]);
  assert.deepEqual(asked, []);
});

test('AC3: a count that is not a whole number is refused as that, with the range', async () => {
  for (const pages of ['30.5', 'abc', '3 0']) {
    const { orders } = makeOrders();
    const answer = (await orders.draft(form({ pages }), { userId: 'u1' })) as unknown as Refusal;
    assert.deepEqual(answer.problems, [{ field: 'pages', reason: 'not-whole', tier: 'basic', range: [24, 50] }], pages);
  }
});

test('AC3: a whole number in a script\'s own digits is read as that number, checked against the range, and kept in 0-9', async () => {
  const { orders } = makeOrders();
  const ok = (await orders.draft(form({ pages: '३०' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(Object.keys(ok), ['orderId']);
  const [row] = await rows();
  assert.equal(row.form.pages, '30');
  const bad = (await orders.draft(form({ pages: '५१' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual(bad.problems, [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
  assert.equal((await rows()).find((r) => r.order_id === bad.orderId)?.form.pages, '51', 'a refused count was kept in a script\'s own digits');
});

test('m1 AC1: a count too long for a number is kept as the digits entered, not as "Infinity" or a rounded number', async () => {
  const { orders } = makeOrders();
  const cases: [string, string][] = [
    ['9'.repeat(400), '9'.repeat(400)],
    ['\u096F'.repeat(400), '9'.repeat(400)],
    ['12345678901234567890', '12345678901234567890'],
    [' 0012345678901234567890 ', '12345678901234567890'],
  ];
  for (const [typed, kept] of cases) {
    const answer = (await orders.draft(form({ pages: typed }), { userId: 'u1' })) as unknown as Refusal;
    assert.deepEqual(answer.problems, [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
    const stored = (await rows()).find((r) => r.order_id === answer.orderId)?.form.pages;
    assert.equal(stored, kept, `${typed.slice(0, 30)}: kept as ${String(stored).slice(0, 30)}`);
    assert.equal((await orders.draftOf(answer.orderId, { userId: 'u1' }))?.form.pages, kept);
  }
  const zero = (await orders.draft(form({ pages: '-0' }), { userId: 'u1' })) as unknown as Refusal;
  assert.equal((await rows()).find((r) => r.order_id === zero.orderId)?.form.pages, '0', 'a count of nothing');
});

/** Time of `reps` calls of `run`, in ms. */
function timed(run: () => void, reps: number): number {
  const started = performance.now();
  for (let i = 0; i < reps; i++) run();
  return performance.now() - started;
}

/** Median of several samples. */
function median(samples: number[]): number {
  const sorted = [...samples].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
}

/** How many times longer the big input took than the small one; a floor keeps a timer-sized small time from inflating it. */
function growthOf(small: number, big: number): number {
  return big / Math.max(small, 0.05);
}

const GROWTH_LIMIT = 20; // linear growth at 10x the input is about 10x; quadratic is about 100x

const SHAPE_BUDGET_MS = 10_000; // a check this slow is far past linear: fail with a message, not a hang

/** Growth in time of `run(n)` from n to 10n, over the median of several runs; throws when the runs take longer than the budget. */
function measuredGrowth(run: (n: number) => void, n: number, budgetMs = SHAPE_BUDGET_MS): number {
  const small: number[] = [];
  const big: number[] = [];
  const started = performance.now();
  const over = () => performance.now() - started > budgetMs;
  const tooLong = () => new Error(`took longer than ${budgetMs} ms to sample, so it does not grow linearly`);
  // One call at n, timed: a check that grows as n squared would take about 100 times as long at 10n, and one call cannot be
  // interrupted, so refuse it now if that would pass the budget.
  const warm = timed(() => run(n), 1);
  if (warm * 100 > budgetMs || over()) throw tooLong();
  for (let i = 0; i < 7; i++) {
    small.push(timed(() => run(n), 5));
    big.push(timed(() => run(n * 10), 5));
    if (over()) throw tooLong();
  }
  return growthOf(median(small), median(big));
}

test('m1 round 1 High: the growth rule judges a linear check fine, a quadratic one not, and a slower machine the same', () => {
  const linear = (n: number) => { let x = 0; for (let i = 0; i < n; i++) x += i; return x; };
  const quadratic = (n: number) => { let x = 0; for (let i = 0; i < n; i++) for (let j = 0; j < n / 40; j++) x += j; return x; };
  const lin = measuredGrowth((n) => void linear(n * 20), 2000);
  const quad = measuredGrowth((n) => void quadratic(n), 2000);
  assert.ok(lin <= GROWTH_LIMIT, `linear work grew ${lin.toFixed(1)}x`);
  assert.ok(quad > GROWTH_LIMIT, `quadratic work grew only ${quad.toFixed(1)}x`);
  const [small, big] = [1.2, 13];
  assert.ok(growthOf(small, big) <= GROWTH_LIMIT);
  assert.equal(growthOf(small * 3, big * 3), growthOf(small, big), 'a machine 3x slower scales both times alike');
  assert.ok(growthOf(small * 3, big * 3) <= GROWTH_LIMIT, 'a machine 3x slower must not fail it');
  assert.ok(growthOf(small, small * 100) > GROWTH_LIMIT, 'a quadratic check over 10x the input fails it');
});

test('m1 round 1 High: keeping a page count takes linear time on a long run of zeros, and reads as readPages does', () => {
  const shapes: [string, (n: number) => string][] = [
    ['zeros then x', (n) => '0'.repeat(n) + 'x'],
    ['minus, zeros, 5 and a dot', (n) => '-' + '0'.repeat(n) + '5.'],
    ['zeros then a script digit and x', (n) => '0'.repeat(n) + '\u0967x'],
    ['zeros then 30', (n) => '0'.repeat(n) + '30'],
    ['minus, zeros, then 30', (n) => '-' + '0'.repeat(n) + '30'],
  ];
  for (const [name, make] of shapes) {
    const growth = measuredGrowth((n) => void asKept(form({ pages: make(n) })), 20_000);
    assert.ok(growth <= GROWTH_LIMIT, `${name}: 10x the zeros took ${growth.toFixed(1)}x the time`);
  }
  for (const typed of ['0'.repeat(200_000) + 'x', '-' + '0'.repeat(200_000) + '5.', '0'.repeat(200_000) + '\u0967x']) {
    assert.equal(readPages(typed), null);
    assert.equal(asKept(form({ pages: typed })).pages, typed, 'what is not a whole number is kept as entered');
  }
  assert.equal(asKept(form({ pages: '0'.repeat(200_000) + '30' })).pages, '30');
  assert.equal(asKept(form({ pages: '-' + '0'.repeat(200_000) + '30' })).pages, '-30');
  for (const [typed, kept] of [['-0', '0'], ['-007', '-7'], ['000', '0'], ['0', '0'], ['\u0966\u0967\u0968', '12'], [' 30 ', '30'], ['30.5', '30.5'], ['', '']]) {
    assert.equal(asKept(form({ pages: typed })).pages, kept, JSON.stringify(typed));
    assert.ok(readPages(asKept(form({ pages: typed })).pages) === readPages(typed), `${JSON.stringify(typed)} reads differently once kept`);
  }
});

test('AC4: with no reader level chosen the draft carries the type\'s default; a chosen one stays; every extra is kept', async () => {
  const cases: [Partial<FormState>, string][] = [
    [{ type: 'picture' }, 'child'],
    [{ type: 'reference' }, 'expert'],
    [{ type: 'course' }, 'adult'],
    [{ type: 'howto' }, 'adult'],
    [{ type: 'course', level: 'teen' }, 'teen'],
  ];
  for (const [change, level] of cases) {
    const { orders } = makeOrders();
    const extras = ['mcq', 'qna', 'tips', 'worksheets'] as FormState['extras'];
    const a = (await orders.draft(form({ ...change, extras }), { userId: 'u1' })) as { orderId: string };
    const row = (await rows()).find((r) => r.order_id === a.orderId);
    assert.equal((await orders.draftOf(a.orderId, { userId: 'u1' }))?.level, level, JSON.stringify(change));
    assert.deepEqual(row?.form.extras, extras);
    assert.equal(row?.form.level ?? null, change.level ?? null, 'the form was not kept as entered');
  }
});

test('AC4: the default follows a change of type on the same order, and a form with no type carries none', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form({ type: 'course' }), { userId: 'u1' })) as { orderId: string };
  await orders.draft(form({ type: 'picture' }), { userId: 'u1', orderId: a.orderId });
  assert.equal((await orders.draftOf(a.orderId, { userId: 'u1' }))?.level, 'child');
  await orders.draft(form({ type: null }), { userId: 'u1', orderId: a.orderId });
  assert.equal((await orders.draftOf(a.orderId, { userId: 'u1' }))?.level, null);
});

test('AC5: a stored draft is found as entered, by its user; another user and an unknown id find none', async () => {
  const { orders } = makeOrders();
  const entered = form({ topic: '  A topic as typed  ', type: 'howto', language: 'hi', tier: 'premium', pages: '120', level: 'teen', extras: ['mcq', 'tips'], sensitive: true });
  const a = (await orders.draft(entered, { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(await orders.draftOf(a.orderId, { userId: 'u1' }), { orderId: a.orderId, form: entered, level: 'teen' });
  assert.equal(await orders.draftOf(a.orderId, { userId: 'u2' }), null);
  assert.equal(await orders.draftOf('no-such-order', { userId: 'u1' }), null);
  const half = (await orders.draft(form({ tier: null, pages: '' }), { userId: 'u1' })) as unknown as Refusal;
  assert.deepEqual((await orders.draftOf(half.orderId, { userId: 'u1' }))?.form, form({ tier: null, pages: '' }));
});

test('AC5: an order that is no longer open is not found as a draft', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form(), { userId: 'u1' })) as { orderId: string };
  await query("update orders_orders set state = 'accepted' where order_id = $1", [a.orderId]);
  assert.equal(await orders.draftOf(a.orderId, { userId: 'u1' }), null);
});

test('AC5: the tiers offered are those catalog sells, each with its maximum; Standard is not while it is not for sale', async () => {
  const { orders } = makeOrders();
  assert.deepEqual(await orders.tiers(), { basic: 50, premium: 300 });
  const withStandard = createOrders({ now, catalog: { tier: async (id: string) => ({ maxPages: id === 'standard' ? 120 : 50 }) }, accounts });
  assert.deepEqual(await withStandard.tiers(), { basic: 50, standard: 120, premium: 50 });
});

// p6-f02-18 AC1, AC3: the author name is kept with the draft, trimmed at both ends; a blank one is refused by `orders`, the field named.
test('p6-f02-18 AC1: the draft keeps the author name as entered, trimmed of spaces at both ends, and the reopened order shows it', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form({ author: '  Maya  Rao \n' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(Object.keys(a), ['orderId']);
  const [row] = await rows();
  assert.equal(row.form.author, 'Maya  Rao');
  assert.equal((await orders.draftOf(a.orderId, { userId: 'u1' }))?.form.author, 'Maya  Rao');
  await orders.draft(form({ author: 'प्रिया शर्मा ' }), { userId: 'u1', orderId: a.orderId });
  assert.equal((await orders.draftOf(a.orderId, { userId: 'u1' }))?.form.author, 'प्रिया शर्मा');
});

test('p6-f02-18 AC1: a draft stored before the author name, with none in its form, reads as an empty author name', async () => {
  const { orders } = makeOrders();
  const a = (await orders.draft(form(), { userId: 'u1' })) as { orderId: string };
  await query("update orders_orders set form = form - 'author' where order_id = $1", [a.orderId]);
  assert.equal('author' in (await rows())[0].form, false);
  const kept = await orders.draftOf(a.orderId, { userId: 'u1' });
  assert.equal(kept?.form.author, '');
  assert.deepEqual(kept?.form, form({ author: '' }));
});

test('p6-f02-18 AC3: an author name that is empty or only spaces is refused with the author named, the check not run, the form kept', async () => {
  for (const author of ['', '   ']) {
    const { orders, asked } = makeOrders();
    const answer = (await orders.draft(form({ author, topic: 'Kept as typed' }), { userId: 'u1' })) as unknown as Refusal;
    assert.equal(answer.refused, 'incomplete');
    assert.deepEqual(answer.problems, [{ field: 'author', reason: 'missing' }]);
    assert.deepEqual(asked, []);
    assert.equal((await orders.draftOf(answer.orderId, { userId: 'u1' }))?.form.topic, 'Kept as typed');
    const on = await orders.draft(form({ topic: 'Kept as typed' }), { userId: 'u1', orderId: answer.orderId });
    assert.deepEqual(on, { orderId: answer.orderId });
  }
});
