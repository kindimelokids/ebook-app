// p6-f02-16 AC1-AC5, written first: in milestone A the order form refuses what A cannot make yet: a topic the check calls medical,
// legal or financial, a ticked "sensitive" box, any book type but the course book and any book language but English. `orders.draft`
// decides it, after the topic check, and keeps the draft as entered.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { connect, close, query } from '../src/modules/db/index.ts';
import { setup, createOrders } from '../src/modules/orders/index.ts';
import type { TopicCheck } from '../src/modules/content-policy/index.ts';
import type { FormState } from '../src/modules/orders/form-model.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import { LOCAL_WORDS } from '../src/app/local-ai.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';

let testPg: TestPg;
let app: Server;
let chrome: Browser;
before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  app = await startApp();
  chrome = await launchChrome();
}, { timeout: 180_000 });
after(async () => {
  await chrome?.close();
  await app?.stop();
  await close();
  await testPg?.stop();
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

/** `orders` over a topic check that answers `answer` for every topic and counts its calls. */
function makeOrders(answer: (topic: string) => TopicCheck = () => ({ refused: false })) {
  const asked: string[] = [];
  const contentPolicy = {
    checkTopic: async (topic: string) => {
      asked.push(topic);
      return answer(topic);
    },
  };
  return { orders: createOrders({ now, catalog, accounts, contentPolicy }), asked };
}
const rows = () => query('select * from orders_orders order by created_at, order_id') as Promise<Record<string, any>[]>;
const notYet = (fields: string[], orderId: string) => ({
  refused: 'not-offered-yet',
  problems: fields.map((field) => ({ field, reason: 'not-offered-yet' })),
  orderId,
});

test('AC1: a topic the check calls medical, legal or financial is refused naming the topic; nothing is asked to tick or confirm', async () => {
  for (const kind of ['medical', 'legal', 'financial'] as const) {
    const { orders, asked } = makeOrders(() => ({ refused: false, kind }));
    const answer = (await orders.draft(form(), { userId: 'u1' })) as { orderId: string };
    assert.deepEqual(answer, notYet(['topic'], answer.orderId), kind);
    assert.equal(asked.length, 1, `${kind}: the check ran ${asked.length} times`);
    const row = (await rows()).find((r) => r.order_id === answer.orderId);
    assert.deepEqual(row?.topic_check, { refused: false, kind }, `${kind}: the outcome was not kept`);
    assert.equal(row?.state, 'open');
  }
});

test('AC1: a ticked "sensitive" box is refused naming the box, for a topic the check calls none; the box stays ticked in the draft', async () => {
  const { orders } = makeOrders(() => ({ refused: false }));
  const answer = (await orders.draft(form({ sensitive: true }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(answer, notYet(['sensitive'], answer.orderId));
  assert.equal((await orders.draftOf(answer.orderId, { userId: 'u1' }))?.form.sensitive, true);
});

test('AC2: a how-to, case or picture book is refused naming the type; a Hindi book naming the language; an English course book goes on', async () => {
  const { orders } = makeOrders();
  for (const type of ['howto', 'reference', 'picture'] as const) {
    const answer = (await orders.draft(form({ type }), { userId: 'u1' })) as { orderId: string };
    assert.deepEqual(answer, notYet(['type'], answer.orderId), type);
  }
  const hi = (await orders.draft(form({ language: 'hi' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(hi, notYet(['language'], hi.orderId));
  const en = (await orders.draft(form(), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(Object.keys(en), ['orderId']);
});

test('AC2 (f05 finding 5): every reason shows at once, in the order of the form: a sensitive topic, the box, the type and the language', async () => {
  const { orders, asked } = makeOrders(() => ({ refused: false, kind: 'legal' }));
  const answer = (await orders.draft(form({ sensitive: true, type: 'picture', language: 'hi' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(answer, notYet(['topic', 'sensitive', 'type', 'language'], answer.orderId));
  assert.equal(asked.length, 1);
});

test('AC3: the draft is kept as entered; changing the type, the language, the box or the topic on the same order goes on', async () => {
  let kind: TopicCheck = { refused: false, kind: 'medical' };
  const { orders } = makeOrders(() => kind);
  const entered = form({ topic: 'Herbal cures', sensitive: true, type: 'howto', language: 'hi', tier: 'premium', pages: '120', extras: ['mcq'] });
  const first = (await orders.draft(entered, { userId: 'u1' })) as { orderId: string };
  const { orderId } = first;
  assert.deepEqual(first, notYet(['topic', 'sensitive', 'type', 'language'], orderId));
  assert.deepEqual((await orders.draftOf(orderId, { userId: 'u1' }))?.form, entered);
  assert.deepEqual(await orders.draft({ ...entered, type: 'course', language: 'en', sensitive: false }, { userId: 'u1', orderId }), notYet(['topic'], orderId));
  kind = { refused: false };
  assert.deepEqual(await orders.draft({ ...entered, topic: 'Beekeeping', type: 'course', language: 'en', sensitive: false }, { userId: 'u1', orderId }), { orderId });
  assert.equal((await rows()).length, 1, 'another order was made');
});

test('AC3: orders decides it with no content-policy too: the type, the language and the box are refused without a check', async () => {
  const orders = createOrders({ now, catalog, accounts });
  const answer = (await orders.draft(form({ sensitive: true, type: 'howto', language: 'hi' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(answer, notYet(['sensitive', 'type', 'language'], answer.orderId));
  assert.deepEqual(Object.keys(await orders.draft(form(), { userId: 'u1' })), ['orderId']);
});

test('AC3: an incomplete form is told what is missing first, as before', async () => {
  const { orders, asked } = makeOrders(() => ({ refused: false, kind: 'medical' }));
  const answer = (await orders.draft(form({ pages: '', type: 'howto' }), { userId: 'u1' })) as { refused: string; problems: unknown[] };
  assert.equal(answer.refused, 'incomplete');
  assert.deepEqual(answer.problems, [{ field: 'pages', reason: 'missing' }]);
  assert.deepEqual(asked, []);
});

test('AC4: a refused topic and a check that cannot run are answered as p6-f02-05 built, whatever the type, language or box', async () => {
  const refused = makeOrders(() => ({ refused: true, category: 'hate', reason: 'r' })).orders;
  const a = (await refused.draft(form({ sensitive: true, type: 'howto', language: 'hi' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(a, { refused: 'topic', category: 'hate', reason: 'r', orderId: a.orderId });
  const unavailable = makeOrders(() => ({ unavailable: true })).orders;
  const b = (await unavailable.draft(form({ type: 'picture', language: 'hi' }), { userId: 'u1' })) as { orderId: string };
  assert.deepEqual(b, { refused: 'check-unavailable', orderId: b.orderId });
});

// The form, in the browser: what `orders` answers is shown at each field and in one notice, in the page's language.

const pgRows = async (sql: string, args: unknown[] = []): Promise<Record<string, any>[]> => {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${app.pgPort}/ebook` });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
};
const click = (page: Page, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const textOf = (page: Page, sel: string) => page.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
const exists = (page: Page, sel: string) => page.eval<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
const go = (page: Page, step: string) =>
  page.eval(`document.querySelector('[data-go="${step}"]').click()`).then(() =>
    page.waitFor(`document.querySelector('[data-step="${step}"]') && !document.querySelector('[data-step="${step}"]').hidden`),
  );
const type = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const choose = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const answered = (page: Page) =>
  page.waitFor(`document.querySelector('[data-notice=not-offered-yet], [data-notice=form-incomplete], [data-notice=topic-refused], [data-notice=check-unavailable], form[data-order-id]')`, 30_000);

async function openForm({ width = 1280, lang = 'en' }: { width?: number; lang?: string } = {}): Promise<Page> {
  const page = await chrome.page({ width, acceptLanguage: lang });
  await page.open(`${app.url}/new`);
  await page.waitFor(`document.querySelector('form[data-ready]')`);
  await page.waitFor(`[...document.forms].every((f) => Object.keys(f).some((k) => k.startsWith('__reactFiber')))`);
  return page;
}

type Order = { topic?: string; sensitive?: boolean; bookType?: string; language?: string };
/** Fills a complete order (an author name, Basic, 30 pages), a course book in English unless told otherwise, and asks to go on to the price. */
async function askToGoOn(page: Page, { topic = 'beekeeping for beginners', sensitive = false, bookType = 'course', language = 'en' }: Order = {}) {
  await type(page, 'textarea[name=topic]', topic);
  await type(page, 'input[name=author]', 'Maya Rao');
  if (sensitive) await click(page, 'input[name=sensitive]');
  await go(page, 'shape');
  await click(page, `input[name=type][value=${bookType}]`);
  await choose(page, 'select[name=language]', language);
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '30');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await answered(page);
}
const orderIn = (page: Page) => page.eval<string>(`new URLSearchParams(location.search).get('order') ?? ''`);

test('AC1 (form): a medical topic is refused at the topic with the reason, no tick is asked, nothing goes on, the draft kept', { timeout: 120_000 }, async () => {
  const page = await openForm();
  await askToGoOn(page, { topic: `a guide to ${LOCAL_WORDS.medical}` });
  assert.ok(await exists(page, '[data-notice=not-offered-yet]'), 'no refusal on the form');
  assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
  assert.equal(await textOf(page, '[data-error=topic]'), t('form.notYet.topic', 'en'));
  assert.ok((await textOf(page, '[data-notice=not-offered-yet]')).includes(t('form.notYet.topic', 'en')));
  assert.equal(await exists(page, '[data-notice=not-offered-yet] input'), false, 'a tick or a confirmation is asked');
  assert.equal(await page.eval<number>(`document.querySelectorAll('input[type=checkbox][name=sensitive]').length`), 1);
  const [row] = await pgRows('select form, topic_check, state from orders_orders where order_id = $1', [await orderIn(page)]);
  assert.equal(row.form.topic, `a guide to ${LOCAL_WORDS.medical}`);
  assert.deepEqual(row.topic_check, { refused: false, kind: 'medical' });
  assert.equal(row.state, 'open');
});

test('AC1 (form): a ticked box is refused at the box for a clear topic; unticking it goes on with the same order', { timeout: 120_000 }, async () => {
  const page = await openForm();
  await askToGoOn(page, { sensitive: true });
  assert.equal(await textOf(page, '[data-error=sensitive]'), t('form.notYet.sensitive', 'en'));
  assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
  const id = await orderIn(page);
  await go(page, 'shape');
  await go(page, 'topic');
  await click(page, 'input[name=sensitive]');
  assert.equal(await exists(page, '[data-error=sensitive]'), false, 'the message stays after the box changed');
  await go(page, 'shape');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await page.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
  assert.equal(await page.eval<string>(`document.querySelector('form').dataset.orderId`), id);
});

test('AC2 (form): a how-to book is refused at the type, a Hindi book at the language; English goes on', { timeout: 120_000 }, async () => {
  const howto = await openForm();
  await askToGoOn(howto, { bookType: 'howto' });
  assert.equal(await textOf(howto, '[data-step=shape] [data-error=type]'), t('form.notYet.type', 'en'));
  assert.equal(await exists(howto, 'form[data-order-id]'), false);
  const hindi = await openForm();
  await askToGoOn(hindi, { language: 'hi' });
  assert.equal(await textOf(hindi, '[data-error=language]'), t('form.notYet.language', 'en'));
  assert.equal(await exists(hindi, 'form[data-order-id]'), false);
  const english = await openForm();
  await askToGoOn(english);
  assert.ok(await exists(english, 'form[data-order-id]'), 'an English course book did not go on');
});

const MEASURE = `(() => {
  const w = window.innerWidth;
  const wide = [...document.querySelectorAll('body *')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
    .filter((e) => e.getBoundingClientRect().right > w + 1 || e.getBoundingClientRect().left < -1)
    .map((e) => e.tagName + '.' + e.className);
  return { scroll: document.documentElement.scrollWidth, width: w, wide };
})()`;

const REASONS: Key[] = ['form.notYet.topic', 'form.notYet.sensitive', 'form.notYet.type', 'form.notYet.language'];
for (const lang of ['en', 'hi'] as const) {
  test(`AC5 (${lang}): at 360 px every reason comes from languages, in the page's language, with no sideways scroll`, { timeout: 120_000 }, async () => {
    const page = await openForm({ width: 360, lang });
    await askToGoOn(page, { topic: LOCAL_WORDS.medical, sensitive: true, bookType: 'picture', language: 'hi' });
    const notice = await textOf(page, '[data-notice=not-offered-yet]');
    for (const key of [...REASONS, 'form.notYet.title', 'form.notYet.note'] as Key[]) assert.ok(notice.includes(t(key, lang)), `${key} is not in the notice: ${notice}`);
    if (lang === 'hi') assert.doesNotMatch(notice, /\p{Script=Latin}/u);
    for (const field of ['topic', 'sensitive', 'language']) {
      await go(page, field === 'language' ? 'shape' : 'topic');
      const m = await page.eval<{ scroll: number; width: number; wide: string[] }>(MEASURE);
      assert.equal(m.width, 360);
      assert.ok(m.scroll <= m.width, `${field}: the page is ${m.scroll} wide in ${m.width}`);
      assert.deepEqual(m.wide, [], `${field}: parts outside the window`);
    }
    await go(page, 'extras');
    const m = await page.eval<{ scroll: number; width: number; wide: string[] }>(MEASURE);
    assert.ok(m.scroll <= m.width && m.wide.length === 0, `the notice does not fit: ${m.scroll} ${m.wide}`);
  });
}
