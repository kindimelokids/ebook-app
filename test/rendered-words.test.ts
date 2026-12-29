import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { OFFERED } from '../src/modules/languages/index.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { COLLECT_SEEN, LATIN_ALLOWED, latinWords, routes, type Seen } from './helpers/rendered.ts';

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

const other = OFFERED.filter((l) => l !== 'en');
const seen = (page: Page) => page.eval<Seen[]>(COLLECT_SEEN);
const click = (page: Page, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const go = (page: Page, step: string) =>
  page
    .eval(`document.querySelector('[data-go="${step}"]').click()`)
    .then(() => page.waitFor(`document.querySelector('[data-step="${step}"]') && !document.querySelector('[data-step="${step}"]').hidden`));

/** A page for a route, in a language, as a visitor or as the signed-in local user, once it has settled. */
async function openRoute(route: string, lang: string, visitor: boolean): Promise<Page> {
  const url = app.url;
  const page = await chrome.page({
    width: 1280,
    acceptLanguage: lang,
    cookies: visitor ? [{ name: 'local_visitor', value: '1', url }] : [],
  });
  await page.open(url + route);
  await page.waitFor(`document.readyState === 'complete'`);
  if (await page.eval<boolean>(`Boolean(document.querySelector('form[data-order-form]'))`)) {
    await page.waitFor(`document.querySelector('form[data-ready]')`);
  }
  return page;
}

/** Interactions that reach more of a screen than opening it does: every step, a picture book, the other types. */
const DRIVE: Record<string, (page: Page, collect: (state: string) => Promise<void>) => Promise<void>> = {
  '/new': async (page, collect) => {
    await collect('topic step');
    await go(page, 'shape');
    await collect('shape step');
    await click(page, 'input[name=type][value=course]');
    await click(page, 'input[name=tier][value=premium]');
    await click(page, 'input[name=level][value=teen]');
    await go(page, 'extras');
    await collect('extras step, a course');
    await go(page, 'shape');
    await click(page, 'input[name=type][value=picture]');
    await go(page, 'extras');
    await collect('extras step, a picture book');
  },
};

test('the routes are read from the filesystem, and none needs a sample address', () => {
  const found = routes();
  assert.ok(found.includes('/new') && found.includes('/sign-in'), `routes: ${found}`);
  for (const r of found) {
    assert.ok(!/\[/.test(r), `${r} has a dynamic segment: give it a sample address in this test`);
  }
});

test('the allow-list is small and every entry says why', () => {
  assert.ok(LATIN_ALLOWED.size <= 5, 'grow the allow-list only for a name that is not a word');
  for (const [word, why] of LATIN_ALLOWED) assert.ok(why.length > 20, `${word} has no reason`);
});

test('no English word on any page, in any state, in any other offered language', { timeout: 300_000 }, async () => {
  assert.ok(other.length > 0, 'no language but English is offered');
  const problems: string[] = [];
  for (const lang of other) {
    for (const route of routes()) {
      for (const visitor of [false, true]) {
        const page = await openRoute(route, lang, visitor);
        const states: [string, Seen[]][] = [];
        const collect = async (state: string) => void states.push([state, await seen(page)]);
        await collect('opened');
        if (!visitor && DRIVE[route]) await DRIVE[route](page, collect);
        for (const [state, strings] of states) {
          assert.ok(strings.some((x) => /[\u0900-\u097F]/.test(x.text)), `${route} ${state}: no Hindi on the page at all`);
          for (const w of latinWords(strings)) {
            problems.push(`${lang} ${route} ${visitor ? 'visitor' : 'signed in'}, ${state}: ${w}`);
          }
        }
      }
    }
  }
  assert.deepEqual(problems, [], 'English words reach the page');
});

test('the check collects every way text reaches a visitor, and finds each', { timeout: 60_000 }, async () => {
  const page = await chrome.page({ width: 800 });
  const html = `<!doctype html><html lang="hi"><head><title>Tt</title><meta name="description" content="Dd"><style>
    .a::after { content: " Aa"; } .b::before { content: "Bb"; }</style></head><body>
    <p class="a">देवनागरी</p><p class="b">देवनागरी</p><span aria-label="Ll"></span><span title="Ti"></span>
    <img alt="Al" src="data:,"><input placeholder="Ph"><input type="submit" value="Vv"><input type="radio" value="rr">
    <input type="checkbox" value="cc"><select><option value="oo">Oo</option></select><textarea>Xx</textarea>
    <svg width="40" height="40"><text y="20">Ss</text></svg><div hidden>Hh</div><b>Body</b></body></html>`;
  await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const words = latinWords(await seen(page)).map((w) => w.split(': ')[1]);
  for (const w of ['Tt', 'Dd', 'Aa', 'Bb', 'Ll', 'Ti', 'Al', 'Ph', 'Vv', 'Oo', 'Xx', 'Ss', 'Body']) {
    assert.ok(words.includes(w), `${w} not found; found ${words}`);
  }
  for (const w of ['rr', 'cc', 'oo', 'Hh']) assert.ok(!words.includes(w), `${w} is not shown but was found`);
  assert.deepEqual(latinWords([{ where: 'text', text: 'हिन्दी ₹ 24 pages English QnA' }]), ['text: pages']);
});
