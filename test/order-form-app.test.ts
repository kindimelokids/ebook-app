import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Server } from './helpers/server.ts';
import { t } from '../src/modules/languages/index.ts';
import pg from 'pg';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';

let app: Server;
let chrome: Browser;

before(async () => {
  app = await startApp();
  chrome = await launchChrome();
}, { timeout: 180_000 });

after(async () => {
  await chrome?.close();
  await app?.stop();
});

const get = (path: string, headers: Record<string, string> = {}) =>
  fetch(app.url + path, { headers, redirect: 'manual' });

const formOf = (html: string) => /<form[\s\S]*?<\/form>/.exec(html)?.[0] ?? '';
const valuesOf = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`<input[^>]*name="${name}"[^>]*>`, 'g'))].map((m) => /value="([^"]*)"/.exec(m[0])?.[1]);

test('AC1: a signed-in user sees topic, type, language, tier and pages, no upload and no price', async () => {
  const res = await get('/new');
  assert.equal(res.status, 200);
  const html = await res.text();
  const form = formOf(html);
  assert.ok(form, 'no form on the page');
  assert.match(form, /<textarea[^>]*name="topic"/);
  assert.deepEqual(valuesOf(form, 'type'), ['course', 'reference', 'howto', 'picture']);
  assert.deepEqual(valuesOf(form, 'tier'), ['basic', 'premium'], 'Standard is offered while catalog does not sell it');
  const pagesBox = /<input[^>]*name="pages"[^>]*>/.exec(form)?.[0] ?? '';
  assert.match(pagesBox, /type="text"/, 'a number box cannot hold "abc" or a script\'s own digits');
  assert.match(pagesBox, /inputMode="numeric"|inputmode="numeric"/i);
  const select = /<select[^>]*name="language"[\s\S]*?<\/select>/.exec(form)?.[0] ?? '';
  const options = [...select.matchAll(/<option[^>]*value="([^"]*)"/g)].map((m) => m[1]).filter(Boolean);
  assert.deepEqual(options, ['en', 'hi'], 'book language is English and Hindi only');
  assert.doesNotMatch(form, /type="file"/, 'an upload control');
  assert.doesNotMatch(form, /[₹$]|\bINR\b|\bUSD\b|\bRs\.?\s?\d/, 'a price');
});

test('AC2: reader level, the five extras and the medical, legal or financial tick are offered', async () => {
  const form = formOf(await (await get('/new')).text());
  assert.deepEqual(valuesOf(form, 'level'), ['child', 'teen', 'adult', 'expert']);
  assert.deepEqual(valuesOf(form, 'extras'), ['mcq', 'qna', 'checklist', 'tips', 'worksheets']);
  assert.match(form, /<input[^>]*name="sensitive"[^>]*type="checkbox"|<input[^>]*type="checkbox"[^>]*name="sensitive"/);
});

test('AC3: a visitor is sent to sign in, shown no form, and nothing is set', async () => {
  const visitor = { cookie: 'local_visitor=1' };
  const res = await get('/new', visitor);
  assert.ok([302, 303, 307, 308].includes(res.status), `status ${res.status}`);
  const to = res.headers.get('location') ?? '';
  assert.match(to, /^\/sign-in|^https?:\/\/[^/]+\/sign-in/);
  assert.equal(res.headers.get('set-cookie'), null, 'a cookie was written');
  assert.doesNotMatch(await res.text(), /<form/);

  const page = await get('/sign-in', visitor);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Please sign in to start your book/);
  assert.match(html, /Nothing has been made and nothing charged/);
  assert.doesNotMatch(html, /<form|<textarea/);
  assert.equal(page.headers.get('set-cookie'), null);
});

test('m1 AC2: a visitor who follows the address of a kept order is sent to sign in, and the way back keeps the order', async () => {
  const visitor = { cookie: 'local_visitor=1' };
  const back = async (path: string) => {
    const res = await get(path, visitor);
    assert.ok([302, 303, 307, 308].includes(res.status), `${path}: status ${res.status}`);
    const url = new URL(res.headers.get('location') ?? '', app.url);
    assert.equal(url.pathname, '/sign-in');
    return url.searchParams.get('next');
  };
  assert.equal(await back('/new?order=abc-123'), '/new?order=abc-123');
  assert.equal(await back('/new?order=a%26b%3Dc%20d'), '/new?order=a%26b%3Dc%20d', 'the id is passed on whole');
  assert.equal(await back('/new'), '/new');
  assert.equal(await back('/new?order=x&order=y'), '/new', 'two ids are no address of one order');
});

test('AC4: the page is in the first language of the browser list that the app offers, else English', async () => {
  const hi = await (await get('/new', { 'accept-language': 'fr,hi;q=0.8,en;q=0.5' })).text();
  assert.match(hi, /<html[^>]*lang="hi"/);
  assert.match(hi, /नई किताब/);
  assert.doesNotMatch(formOf(hi), /What is your book about\?/);

  const en = await (await get('/new', { 'accept-language': 'fr,de;q=0.8' })).text();
  assert.match(en, /<html[^>]*lang="en"/);
  assert.match(en, /What is your book about\?/);

  const none = await (await get('/new')).text();
  assert.match(none, /<html[^>]*lang="en"/);

  const chosen = await (await get('/new', { cookie: 'lang=hi', 'accept-language': 'en' })).text();
  assert.match(chosen, /<html[^>]*lang="hi"/);
});

test('AC4: a visitor sees the sign-in prompt in the browser language too', async () => {
  const html = await (await get('/sign-in', { cookie: 'local_visitor=1', 'accept-language': 'hi-IN' })).text();
  assert.match(html, /<html[^>]*lang="hi"/);
  assert.match(html, /साइन इन/);
});

const MEASURE = `(() => {
  const w = window.innerWidth;
  const wide = [...document.querySelectorAll('body *')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
    .filter((e) => e.getBoundingClientRect().right > w + 1 || e.getBoundingClientRect().left < -1)
    .map((e) => e.tagName + '.' + e.className);
  return { scroll: document.documentElement.scrollWidth, width: w, wide };
})()`;

async function openForm(opts: { width: number; acceptLanguage?: string }): Promise<Page> {
  const page = await chrome.page(opts);
  await page.open(`${app.url}/new`);
  await page.waitFor(`document.querySelector('form[data-ready]')`);
  return page;
}

const go = (page: Page, step: string) =>
  page.eval(`document.querySelector('[data-go="${step}"]').click()`).then(() =>
    page.waitFor(`document.querySelector('[data-step="${step}"]') && !document.querySelector('[data-step="${step}"]').hidden`),
  );
const click = (page: Page, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const count = (page: Page, sel: string) => page.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);

test('AC2: a checklist chosen before switching to a picture book is no longer chosen', async () => {
  const page = await openForm({ width: 1280 });
  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await go(page, 'extras');
  assert.equal(await count(page, 'input[name=extras]'), 5);
  await click(page, 'input[name=extras][value=checklist]');
  await click(page, 'input[name=extras][value=tips]');
  assert.equal(await count(page, 'input[name=extras]:checked'), 2);

  await go(page, 'shape');
  await click(page, 'input[name=type][value=picture]');
  await go(page, 'extras');
  assert.equal(await count(page, 'input[name=extras][value=checklist]'), 0, 'checklist still offered');
  assert.equal(await count(page, 'input[name=extras]'), 4);
  assert.equal(await count(page, 'input[name=extras][value=tips]:checked'), 1, 'another extra was dropped');
  assert.equal(await count(page, '[data-notice=picture-no-checklist]'), 1);

  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await go(page, 'extras');
  assert.equal(await count(page, 'input[name=extras][value=checklist]'), 1);
  assert.equal(await count(page, 'input[name=extras][value=checklist]:checked'), 0, 'the old choice came back');
});

for (const width of [360, 1280]) {
  for (const [label, acceptLanguage] of [['English', 'en'], ['Hindi', 'hi']] as const) {
    test(`AC5: at ${width} px (${label}) every step fits with no sideways scroll`, async () => {
      const page = await openForm({ width, acceptLanguage });
      for (const step of ['topic', 'shape', 'extras']) {
        await go(page, step);
        const m = await page.eval<{ scroll: number; width: number; wide: string[] }>(MEASURE);
        assert.equal(m.width, width);
        assert.ok(m.scroll <= m.width, `${step}: page is ${m.scroll} wide in ${m.width}`);
        assert.deepEqual(m.wide, [], `${step}: parts outside the window`);
      }
    });
  }
}

test('AC5: the phone view follows direction 2: only the current step is named on the rail; the wide view names all', async () => {
  const labels = (page: Page) =>
    page.eval<boolean[]>(`[...document.querySelectorAll('.rail li .lbl')].map((e) => getComputedStyle(e).display !== 'none')`);
  const phone = await openForm({ width: 360 });
  assert.deepEqual(await labels(phone), [true, false, false, false]);
  const wide = await openForm({ width: 1280 });
  assert.deepEqual(await labels(wide), [true, true, true, true]);
});

// p6-f02-08: the form is told of a missing field or a page count out of range, and finds the draft as entered.
const rowsOf = async (sql: string, args: unknown[] = []): Promise<Record<string, any>[]> => {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${app.pgPort}/ebook` });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
};
const exists = (page: Page, sel: string) => page.eval<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
const textOf = (page: Page, sel: string) => page.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
const type = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const choose = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const answered = (page: Page) =>
  page.waitFor(`document.querySelector('[data-notice=form-incomplete], [data-notice=topic-refused], [data-notice=check-unavailable], form[data-order-id]')`, 30_000);
const ready = async (page: Page) => {
  await page.waitFor(`document.querySelector('form[data-ready]')`);
  await page.waitFor(`[...document.forms].every((f) => Object.keys(f).some((k) => k.startsWith('__reactFiber')))`);
};
async function open(path: string, acceptLanguage = 'en'): Promise<Page> {
  const page = await chrome.page({ width: 1280, acceptLanguage });
  await page.open(`${app.url}${path}`);
  await ready(page);
  return page;
}
const goOnFromTheLastStep = async (page: Page) => {
  await go(page, 'shape');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
};

test('AC1: asking for the price with nothing filled in names every field, runs no check and stores nothing priced', { timeout: 120_000 }, async () => {
  const used = (await rowsOf('select count(*)::int as n from metering_usage'))[0].n;
  const page = await open('/new');
  await goOnFromTheLastStep(page);
  await answered(page);
  assert.ok(await exists(page, '[data-notice=form-incomplete]'), 'no refusal on the form');
  assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
  const notice = await textOf(page, '[data-notice=form-incomplete]');
  for (const words of [/what the book is about/i, /author/i, /kind of book/i, /language/i, /how big/i, /number of pages/i]) assert.match(notice, words);
  for (const field of ['topic', 'author', 'language', 'pages']) assert.ok(await exists(page, `[data-error=${field}]`), `no message at the ${field}`);
  assert.equal((await rowsOf('select count(*)::int as n from metering_usage'))[0].n, used, 'a check was metered');
});

test('AC1: with only the topic missing, only the topic is named; typing it and asking again goes on with the same order', { timeout: 120_000 }, async () => {
  const page = await open('/new');
  await type(page, 'input[name=author]', 'Maya Rao');
  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await choose(page, 'select[name=language]', 'en');
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '30');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await answered(page);
  assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('[data-error]')].map((e) => e.dataset.error)`), ['topic']);
  await go(page, 'shape');
  await go(page, 'topic');
  await type(page, 'textarea[name=topic]', 'beekeeping for beginners');
  assert.equal(await exists(page, '[data-error=topic]'), false, 'a message of the old form stays after the field changed');
  await go(page, 'shape');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await page.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
  assert.equal((await rowsOf('select count(*)::int as n from orders_orders where form ->> $1 = $2', ['topic', 'beekeeping for beginners']))[0].n, 1);
});

test('AC2: the range is shown at the pages as soon as the count is out of it, and goes when the count or the tier fits', { timeout: 120_000 }, async () => {
  const page = await open('/new');
  await go(page, 'shape');
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '60');
  assert.match(await textOf(page, '[data-error=pages]'), /Basic: 24 to 50 pages/);
  await type(page, 'input[name=pages]', '23');
  assert.match(await textOf(page, '[data-error=pages]'), /Basic: 24 to 50 pages/);
  await type(page, 'input[name=pages]', '50');
  assert.equal(await exists(page, '[data-error=pages]'), false);
  await click(page, 'input[name=tier][value=premium]');
  await type(page, 'input[name=pages]', '300');
  assert.equal(await exists(page, '[data-error=pages]'), false);
  await click(page, 'input[name=tier][value=basic]');
  assert.match(await textOf(page, '[data-error=pages]'), /Basic: 24 to 50 pages/, 'a change to a tier whose maximum is below the count');
  await click(page, 'input[name=tier][value=premium]');
  assert.equal(await exists(page, '[data-error=pages]'), false);
  assert.equal(await page.eval<number>(`document.querySelectorAll('input[name=tier]').length`), 2, 'a tier that is not for sale is offered');
});

test('AC2: an out-of-range count stops the form at go-on: no price is offered and nothing is checked', { timeout: 120_000 }, async () => {
  const used = (await rowsOf('select count(*)::int as n from metering_usage'))[0].n;
  const page = await open('/new');
  await type(page, 'textarea[name=topic]', 'beekeeping for beginners');
  await type(page, 'input[name=author]', 'Maya Rao');
  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await choose(page, 'select[name=language]', 'en');
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '60');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await answered(page);
  assert.ok(await exists(page, '[data-notice=form-incomplete]'));
  assert.match(await textOf(page, '[data-notice=form-incomplete]'), /Basic: 24 to 50 pages/);
  assert.equal(await exists(page, 'form[data-order-id]'), false);
  assert.equal((await rowsOf('select count(*)::int as n from metering_usage'))[0].n, used);
});

test('AC3: "30.5" and "abc" are refused as not whole numbers, with the range', { timeout: 120_000 }, async () => {
  const page = await open('/new');
  await go(page, 'shape');
  await click(page, 'input[name=tier][value=basic]');
  for (const pages of ['30.5', 'abc']) {
    await type(page, 'input[name=pages]', pages);
    const message = await textOf(page, '[data-error=pages]');
    assert.match(message, /whole number/i, pages);
    assert.match(message, /Basic: 24 to 50 pages/, pages);
  }
});

test('AC3: a count typed in a script\'s own digits is read as that number and shown back in 0-9, on a Hindi page, with no English word', { timeout: 120_000 }, async () => {
  const page = await open('/new', 'hi');
  await go(page, 'shape');
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '३०');
  assert.equal(await page.eval<string>(`document.querySelector('input[name=pages]').value`), '30');
  assert.equal(await exists(page, '[data-error=pages]'), false);
  await type(page, 'input[name=pages]', '६०');
  assert.equal(await page.eval<string>(`document.querySelector('input[name=pages]').value`), '60');
  const message = await textOf(page, '[data-error=pages]');
  assert.match(message, /24/);
  assert.match(message, /50/);
  assert.match(message, /बेसिक/);
  assert.doesNotMatch(message, /\p{Script=Latin}|[\u0966-\u096F]/u, 'an English word or a Devanagari digit in the message');
  await type(page, 'input[name=pages]', 'क');
  assert.doesNotMatch(await textOf(page, '[data-error=pages]'), /\p{Script=Latin}/u);
});

// p6-f02-16 AC1, AC2 (milestone A): this draft (the box ticked, a case book, in Hindi) is refused as not offered yet, so it never goes on:
// its id is read from the address, and asking again on the opened order is refused again on the same order.
test('AC4 + AC5: a draft is found as entered when the order is opened again; the address names the order', { timeout: 180_000 }, async () => {
  const page = await open('/new');
  await type(page, 'textarea[name=topic]', 'growing vegetables on a balcony');
  await type(page, 'input[name=author]', '  Maya Rao  ');
  await click(page, 'input[name=sensitive]');
  await go(page, 'shape');
  await click(page, 'input[name=type][value=reference]');
  await choose(page, 'select[name=language]', 'hi');
  await click(page, 'input[name=tier][value=premium]');
  await type(page, 'input[name=pages]', '120');
  await go(page, 'extras');
  await click(page, 'input[name=extras][value=mcq]');
  await click(page, 'input[name=extras][value=tips]');
  await click(page, '[data-go-on]');
  await page.waitFor(`document.querySelector('[data-notice=not-offered-yet]')`, 30_000);
  const id = await page.eval<string>(`new URLSearchParams(location.search).get('order') ?? ''`);
  assert.ok(id, 'the address does not name the order');
  const [row] = await rowsOf('select form from orders_orders where order_id = $1', [id]);
  assert.equal(row.form.level, null, 'a level nobody chose was kept as chosen');

  const again = await open(`/new?order=${id}`);
  const value = (sel: string) => again.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.value ?? null`);
  assert.equal(await value('textarea[name=topic]'), 'growing vegetables on a balcony');
  assert.equal(await value('input[name=author]'), 'Maya Rao', 'p6-f02-18 AC1: the reopened order shows the author name, trimmed');
  assert.equal(await again.eval<boolean>(`document.querySelector('input[name=sensitive]').checked`), true);
  assert.equal(await value('input[name=type]:checked'), 'reference');
  assert.equal(await value('select[name=language]'), 'hi');
  assert.equal(await value('input[name=tier]:checked'), 'premium');
  assert.equal(await value('input[name=pages]'), '120');
  assert.equal(await exists(again, 'input[name=level]:checked'), false, 'a level nobody chose is shown as chosen');
  assert.deepEqual(await again.eval<string[]>(`[...document.querySelectorAll('input[name=extras]:checked')].map((e) => e.value)`), ['mcq', 'tips']);
  await go(again, 'shape');
  await go(again, 'extras');
  await click(again, '[data-go-on]');
  await again.waitFor(`document.querySelector('[data-notice=not-offered-yet]')`, 30_000);
  assert.equal(await again.eval<string>(`new URLSearchParams(location.search).get('order') ?? ''`), id, 'asking again made another order');
});

test('AC5: an address naming an order that is no one\'s, or unknown, opens an empty form', { timeout: 120_000 }, async () => {
  const page = await open('/new?order=no-such-order');
  assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), '');
  assert.equal(await page.eval<string>(`document.querySelector('input[name=author]').value`), '');
  assert.equal(await exists(page, 'input[name=type]:checked'), false);
});

// round 1 High 1: a count typed where the tier gives no range (none chosen, or the kept one off sale) is told "at least 24 pages".
const MIN_WORDS = { en: 'At least 24 pages.', hi: 'कम से कम 24 पन्ने।' } as const;
for (const lang of ['en', 'hi'] as const) {
  test(`round 1 High 1 (${lang}): a count typed before any tier is chosen shows "at least 24 pages" and the form stays`, { timeout: 120_000 }, async () => {
    const page = await open('/new', lang);
    await type(page, 'textarea[name=topic]', lang === 'hi' ? 'कोई विषय' : 'bees');
    await go(page, 'shape');
    await type(page, 'input[name=pages]', '5');
    assert.equal(await textOf(page, '[data-error=pages]'), MIN_WORDS[lang]);
    assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), lang === 'hi' ? 'कोई विषय' : 'bees', 'the answers were lost');
    assert.equal(await exists(page, '[data-order-form]'), true);
    await type(page, 'input[name=pages]', '30.5');
    assert.match(await textOf(page, '[data-error=pages]'), new RegExp(MIN_WORDS[lang].replace('.', '\\.')));
    await type(page, 'input[name=pages]', '30');
    assert.equal(await exists(page, '[data-error=pages]'), false);
    if (lang === 'hi') {
      await type(page, 'input[name=pages]', '5');
      assert.doesNotMatch(await textOf(page, '[data-error=pages]'), /\p{Script=Latin}/u);
    }
  });

  test(`round 1 High 1 (${lang}): a kept order whose tier is no longer for sale opens with the same message, and the form stays`, { timeout: 120_000 }, async () => {
    const first = await open('/new', lang);
    await type(first, 'textarea[name=topic]', lang === 'hi' ? 'कोई विषय' : 'bees');
    await type(first, 'input[name=author]', lang === 'hi' ? 'प्रिया शर्मा' : 'Maya Rao');
    await go(first, 'shape');
    await click(first, 'input[name=type][value=course]');
    await choose(first, 'select[name=language]', 'en');
    await click(first, 'input[name=tier][value=basic]');
    await type(first, 'input[name=pages]', '30');
    await go(first, 'extras');
    await click(first, '[data-go-on]');
    await first.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
    const id = await first.eval<string>(`document.querySelector('form').dataset.orderId`);
    await rowsOf(`update orders_orders set form = jsonb_set(jsonb_set(form, '{tier}', '"standard"'), '{pages}', '"5"') where order_id = $1`, [id]);
    const page = await open(`/new?order=${id}`, lang);
    await go(page, 'shape');
    assert.equal(await textOf(page, '[data-error=pages]'), MIN_WORDS[lang]);
    assert.equal(await exists(page, 'input[name=tier]:checked'), false, 'a tier not for sale was shown as chosen');
  });
}

test('round 1 Medium 2: a type or a tier left out is named next to its tiles, in English and in Hindi', { timeout: 120_000 }, async () => {
  for (const lang of ['en', 'hi'] as const) {
    const page = await open('/new', lang);
    await goOnFromTheLastStep(page);
    await answered(page);
    for (const field of ['type', 'tier'] as const) {
      const where = `[data-step=shape] [data-error=${field}]`;
      assert.ok(await exists(page, where), `${lang}: no message by the ${field} tiles`);
      const message = await textOf(page, where);
      assert.equal(message, t(`form.error.${field}`, lang), `${lang}: the ${field} tiles say another field's words`);
      assert.ok((await textOf(page, '[data-notice=form-incomplete]')).includes(message), `${lang}: the notice and the tiles say different things`);
      if (lang === 'hi') assert.doesNotMatch(message, /\p{Script=Latin}/u, field);
    }
    await go(page, 'shape');
    await click(page, 'input[name=type][value=course]');
    assert.equal(await exists(page, '[data-error=type]'), false, `${lang}: the message stays after a type is chosen`);
    assert.ok(await exists(page, '[data-error=tier]') === false, `${lang}: a change of the form keeps every old message`);
  }
});

// p6-f02-18: the author name, asked on the form below the topic, kept with the draft; a blank one is refused with the field named.
test('p6-f02-18 AC1, AC2: the form offers an "Author name" text field below the topic, in its style, starting empty', async () => {
  const form = formOf(await (await get('/new')).text());
  const box = /<input[^>]*name="author"[^>]*>/.exec(form)?.[0] ?? '';
  assert.ok(box, 'no author field');
  assert.match(box, /type="text"/);
  assert.match(box, /class="in"/, 'not in the topic field\'s style');
  assert.match(box, /value=""/, 'the author name does not start empty');
  const at = (re: RegExp) => form.search(re);
  assert.ok(at(/name="topic"/) < at(/name="author"/), 'the author field is not below the topic');
  assert.ok(at(/name="author"/) < at(/name="sensitive"/), 'the author field is not next to the topic');
  const label = /<label class="field">((?:(?!<\/label>)[\s\S])*name="author"[\s\S]*?)<\/label>/.exec(form)?.[1] ?? '';
  assert.match(label, /<span class="lab">Author name<\/span>/);
});

test('p6-f02-18 AC4: the author field\'s words come from languages in Hindi', async () => {
  const form = formOf(await (await get('/new', { 'accept-language': 'hi' })).text());
  const label = /<label class="field">((?:(?!<\/label>)[\s\S])*name="author"[\s\S]*?)<\/label>/.exec(form)?.[1] ?? '';
  const words = /<span class="lab">([^<]*)<\/span>/.exec(label)?.[1] ?? '';
  assert.ok(words, 'no label at the author field');
  assert.doesNotMatch(words, /\p{Script=Latin}/u);
  assert.match(words, /[\u0900-\u097F]/);
});

for (const lang of ['en', 'hi'] as const) {
  test(`p6-f02-18 AC3 (${lang}): an author name of only spaces is refused at go-on with the author named, the fields kept`, { timeout: 120_000 }, async () => {
    const page = await open('/new', lang);
    await type(page, 'textarea[name=topic]', 'beekeeping for beginners');
    await type(page, 'input[name=author]', '   ');
    await go(page, 'shape');
    await click(page, 'input[name=type][value=course]');
    await choose(page, 'select[name=language]', 'en');
    await click(page, 'input[name=tier][value=basic]');
    await type(page, 'input[name=pages]', '30');
    await go(page, 'extras');
    await click(page, '[data-go-on]');
    await answered(page);
    assert.ok(await exists(page, '[data-notice=form-incomplete]'), 'no refusal on the form');
    assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('[data-error]')].map((e) => e.dataset.error)`), ['author']);
    const message = await textOf(page, '[data-step=topic] [data-error=author]');
    assert.ok(message, 'no message at the author field');
    assert.ok((await textOf(page, '[data-notice=form-incomplete]')).includes(message), 'the notice does not name the author');
    if (lang === 'hi') assert.doesNotMatch(message, /\p{Script=Latin}/u);
    assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), 'beekeeping for beginners', 'the topic was lost');
    assert.equal(await page.eval<string>(`document.querySelector('input[name=pages]').value`), '30', 'the pages were lost');
    await go(page, 'shape');
    await go(page, 'topic');
    await type(page, 'input[name=author]', 'Maya Rao');
    assert.equal(await exists(page, '[data-error=author]'), false, 'the message stays after the author changed');
    await go(page, 'shape');
    await go(page, 'extras');
    await click(page, '[data-go-on]');
    await page.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
    const id = await page.eval<string>(`document.querySelector('form').dataset.orderId`);
    const [row] = await rowsOf('select form from orders_orders where order_id = $1', [id]);
    assert.equal(row.form.author, 'Maya Rao');
  });
}
