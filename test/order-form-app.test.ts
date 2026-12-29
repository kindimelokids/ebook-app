import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, type Server } from './helpers/server.ts';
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
  assert.deepEqual(valuesOf(form, 'tier'), ['basic', 'standard', 'premium']);
  assert.match(form, /<input[^>]*name="pages"[^>]*type="number"|<input[^>]*type="number"[^>]*name="pages"/);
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
