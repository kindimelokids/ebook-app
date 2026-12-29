import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dir, OFFERED } from '../src/modules/languages/index.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import {
  COLLECT_SEEN,
  LATIN_ALLOWED,
  WIDTHS,
  latinWords,
  noscriptText,
  routes,
  specialFiles,
  unknownAddresses,
  type Seen,
} from './helpers/rendered.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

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
const DEVANAGARI = /[\u0900-\u097F]/;

/** One reading of a page in one state: what the visitor can see or hear, and the language the page says it is in. */
type Reading = { where: string; seen: Seen[]; htmlLang: string; htmlDir: string; expectLang: string };

const q = (s: string) => JSON.stringify(s);

/** In-page helpers for the controls of the visible step of the order form. */
const CONTROLS = `(() => {
  const step = document.querySelector('[data-step]:not([hidden])');
  if (!step) return [];
  const out = [];
  const done = new Set();
  for (const el of step.querySelectorAll('input, select, textarea')) {
    const name = el.name;
    if (el.type === 'radio') {
      if (done.has(name)) continue;
      done.add(name);
      out.push({ kind: 'radio', name, values: [...step.querySelectorAll('input[type=radio]')].filter((r) => r.name === name).map((r) => r.value) });
    } else if (el.type === 'checkbox') out.push({ kind: 'check', name, values: [el.value] });
    else if (el.tagName === 'SELECT') out.push({ kind: 'select', name, values: [...el.options].map((o) => o.value) });
    else if (el.type === 'number') out.push({ kind: 'number', name, values: [] });
    else out.push({ kind: 'text', name, values: [] });
  }
  return out;
})()`;

type Control = { kind: 'radio' | 'check' | 'select' | 'number' | 'text'; name: string; values: string[] };

const NUMBERS = ['', '0', '1', '23', '24', '25', '100', '499', '500', '501', '1000', '99999', '-5'];
// A visitor's own words are not the app's: the drive types Hindi, so that what it types is no Latin word to find.
const TEXTS = ['', 'क', 'क'.repeat(3000)];

const setValue = (kind: Control['kind'], name: string, value: string) => `(() => {
  const el = document.querySelector('[data-step]:not([hidden]) [name=${q(name)}]');
  if (!el) return false;
  ${
    kind === 'select'
      ? `el.value = ${q(value)}; el.dispatchEvent(new Event('change', { bubbles: true }));`
      : `const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
         Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${q(value)});
         el.dispatchEvent(new Event('input', { bubbles: true }));`
  }
  return true;
})()`;

const clickOption = (name: string, value: string) => `(() => {
  const el = document.querySelector('[data-step]:not([hidden]) input[name=${q(name)}][value=${q(value)}]');
  if (!el) return false;
  el.click();
  return true;
})()`;

/**
 * Drives the order form through everything its controls allow, reading after every change: each step reached through
 * its `[data-go]` buttons, each option of each choice, a number below, at and above each plausible limit, an empty and a
 * long text, each tick on and off. The text of steps and notices that are not shown yet is read too (COLLECT_SEEN). The
 * steps the drive reached are returned, to be set against the steps the page has.
 */
async function explore(page: Page, collect: (where: string) => Promise<void>): Promise<string[]> {
  const reached = new Set<string>();
  const visible = () => page.eval<string | null>(`document.querySelector('[data-step]:not([hidden])')?.dataset.step ?? null`);
  const visit = async (id: string): Promise<void> => {
    reached.add(id);
    await collect(`step ${id}`);
    for (const c of await page.eval<Control[]>(CONTROLS)) {
      if (c.kind === 'radio' || c.kind === 'select') {
        for (const v of c.values) {
          const ok = await page.eval<boolean>(c.kind === 'radio' ? clickOption(c.name, v) : setValue('select', c.name, v));
          if (ok) await collect(`step ${id}, ${c.name}=${v}`);
        }
      } else if (c.kind === 'check') {
        for (const turn of ['on', 'off']) {
          if (await page.eval<boolean>(clickOption(c.name, c.values[0]))) await collect(`step ${id}, ${c.name} ${turn}`);
        }
      } else {
        for (const v of c.kind === 'number' ? NUMBERS : TEXTS) {
          if (await page.eval<boolean>(setValue(c.kind, c.name, v))) await collect(`step ${id}, ${c.name}=${v.slice(0, 12)}`);
        }
      }
    }
    for (const target of await page.eval<string[]>(`[...document.querySelectorAll('[data-step]:not([hidden]) [data-go]')].map((b) => b.dataset.go)`)) {
      if (reached.has(target)) continue;
      await page.eval(`document.querySelector('[data-step]:not([hidden]) [data-go=${q(target)}]').click()`);
      await page.waitFor(`document.querySelector('[data-step=${q(target)}]') && !document.querySelector('[data-step=${q(target)}]').hidden`);
      await visit(target);
      const back = await page.eval<boolean>(`Boolean(document.querySelector('[data-step]:not([hidden]) [data-go=${q(id)}]'))`);
      if (!back) return;
      await page.eval(`document.querySelector('[data-step]:not([hidden]) [data-go=${q(id)}]').click()`);
      await page.waitFor(`document.querySelector('[data-step=${q(id)}]') && !document.querySelector('[data-step=${q(id)}]').hidden`);
    }
  };
  const first = await visible();
  if (first) await visit(first);
  return [...reached];
}

type Read = { readings: Reading[]; steps: string[]; reached: string[]; status: number; route: string; lang: string; visitor: boolean; width: number };

/** A page for a route, in a language, as a visitor or as the signed-in local user, at a width, once it has settled. */
async function readPage(route: string, lang: string, visitor: boolean, width: number): Promise<Read> {
  const url = app.url;
  const page = await chrome.page({
    width,
    acceptLanguage: lang,
    cookies: visitor ? [{ name: 'local_visitor', value: '1', url }] : [],
  });
  await page.open(url + route);
  await page.waitFor(`document.readyState === 'complete'`);
  const hasForm = await page.eval<boolean>(`Boolean(document.querySelector('form[data-order-form]'))`);
  if (hasForm) await page.waitFor(`document.querySelector('form[data-ready]')`);

  const res = await fetch(url + route, {
    headers: { 'accept-language': lang, ...(visitor ? { cookie: 'local_visitor=1' } : {}) },
    redirect: 'follow',
  });
  const served: Seen[] = noscriptText(await res.text()).map((text) => ({ where: 'noscript (served)', text }));

  const readings: Reading[] = [];
  const collect = async (where: string) => {
    const [htmlLang, htmlDir] = await page.eval<string[]>(`[document.documentElement.lang, document.documentElement.dir]`);
    readings.push({ where, seen: [...(await seen(page)), ...served], htmlLang, htmlDir, expectLang: lang });
  };
  await collect('opened');
  const steps = await page.eval<string[]>(`[...document.querySelectorAll('[data-step]')].map((e) => e.dataset.step)`);
  const reached = hasForm ? await explore(page, collect) : [];
  return { readings, steps, reached, status: res.status, route, lang, visitor, width };
}

let cache: Promise<Read[]> | undefined;
/** Every page of the app, and every address with no page, in every other offered language, signed in and not, at each width. */
function everything(): Promise<Read[]> {
  cache ??= (async () => {
    const reads: Read[] = [];
    for (const lang of other) {
      for (const route of [...routes(), ...unknownAddresses()]) {
        for (const visitor of [false, true]) {
          for (const width of WIDTHS) reads.push(await readPage(route, lang, visitor, width));
        }
      }
    }
    return reads;
  })();
  return cache;
}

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

test('no English word on any page, in any state, at any width, in any other offered language', { timeout: 600_000 }, async () => {
  assert.ok(other.length > 0, 'no language but English is offered');
  const problems = new Map<string, string>();
  for (const r of await everything()) {
    for (const reading of r.readings) {
      assert.ok(
        reading.seen.some((x) => DEVANAGARI.test(x.text)),
        `${r.route} (${r.width} px) ${reading.where}: no Hindi on the page at all`,
      );
      for (const w of latinWords(reading.seen)) {
        const key = `${r.lang} ${r.route} ${r.visitor ? 'visitor' : 'signed in'} ${r.width}px: ${w}`;
        if (!problems.has(key)) problems.set(key, `${key} (first seen in: ${reading.where})`);
      }
    }
  }
  assert.deepEqual([...problems.values()], [], 'English words reach the page');
});

test('AC14: an address with no page answers 404, in the language of the visitor, from the app and not from Next', { timeout: 600_000 }, async () => {
  const unknown = (await everything()).filter((r) => unknownAddresses().includes(r.route));
  assert.ok(unknown.length > 0);
  for (const r of unknown) assert.equal(r.status, 404, `${r.route} answered ${r.status}`);
  assert.ok(existsSync(root + 'src/app/not-found.tsx'), 'src/app/not-found.tsx is missing: Next would show its own English 404');
});

test('AC18: <html lang> and dir say the language of the page, in every offered language, on every page and state', { timeout: 600_000 }, async () => {
  const wrong: string[] = [];
  for (const r of await everything()) {
    for (const x of r.readings) {
      if (x.htmlLang !== x.expectLang || x.htmlDir !== dir(x.expectLang)) {
        wrong.push(`${r.route} ${x.where}: lang="${x.htmlLang}" dir="${x.htmlDir}", wanted ${x.expectLang} ${dir(x.expectLang)}`);
      }
    }
  }
  assert.deepEqual([...new Set(wrong)], []);
  const english = await fetch(app.url + '/no-such-page', { headers: { 'accept-language': 'en' } });
  assert.match(await english.text(), /<html[^>]*lang="en"[^>]*dir="ltr"|<html[^>]*dir="ltr"[^>]*lang="en"/);
});

test('AC15: every step of a form is reached by the drive, and every control of it was tried', { timeout: 600_000 }, async () => {
  const forms = (await everything()).filter((r) => r.steps.length > 0 && !r.visitor);
  assert.ok(forms.length > 0, 'no page with a form was driven');
  for (const r of forms) {
    const missed = r.steps.filter((s) => !r.reached.includes(s));
    assert.deepEqual(missed, [], `${r.route} (${r.width} px): step(s) ${missed} are on the page and no [data-go] button leads to them`);
    assert.ok(r.readings.length > r.steps.length * 3, `${r.route}: the drive changed almost nothing (${r.readings.length} readings)`);
  }
});

/**
 * A file Next shows in place of a page, drawn without the app: `error`, `global-error` and `loading` need a failure or a
 * slow page that no address gives, so the file is rendered here, in a language, and the HTML is read in Chrome.
 */
async function renderSpecial(path: string, lang: string): Promise<string> {
  const mod = await import(pathToFileURL(path).href);
  const g = globalThis as Record<string, unknown>;
  const before = g.document;
  g.document = { documentElement: { lang: '' }, cookie: `lang=${lang}` };
  try {
    const props = { error: Object.assign(new Error('boom'), { digest: 'x' }), reset: () => {} };
    const html = renderToStaticMarkup(createElement(mod.default as never, props as never));
    const css = readFileSync(root + 'src/modules/ui-kit/ui-kit.css', 'utf8');
    const style = `<style>${css}</style>`;
    return /^<html/i.test(html)
      ? `<!doctype html>${html.replace(/(<html[^>]*>)/i, `$1<head><meta charset="utf-8">${style}</head>`)}`
      : `<!doctype html><html lang="${lang}" dir="${dir(lang)}"><head><meta charset="utf-8">${style}</head><body>${html}</body></html>`;
  } finally {
    g.document = before;
  }
}

test('AC14: error, global-error and loading are read in every other offered language, at both widths', { timeout: 300_000 }, async () => {
  const files = specialFiles();
  const names = files.map((f) => f.path.replace(root + 'src/app/', ''));
  for (const need of ['not-found', 'error', 'global-error']) {
    assert.ok(names.some((n) => n.split('/').pop()?.startsWith(need + '.')), `src/app/${need}.tsx is missing: Next would show its own English page`);
  }
  const problems: string[] = [];
  for (const f of files) {
    const rel = f.path.replace(root + 'src/app/', '');
    if (f.name === 'not-found') {
      if (rel !== 'not-found.tsx') problems.push(`${rel}: a nested not-found is reached only by notFound() from a page: give it a sample address in this test`);
      continue;
    }
    for (const lang of other) {
      const html = await renderSpecial(f.path, lang);
      for (const width of WIDTHS) {
        const page = await chrome.page({ width });
        await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        const s = await seen(page);
        assert.ok(s.some((x) => DEVANAGARI.test(x.text)), `${rel} (${lang}): no Hindi on the page at all`);
        for (const w of latinWords(s)) problems.push(`${lang} ${rel} ${width}px: ${w}`);
        const [htmlLang, htmlDir] = await page.eval<string[]>(`[document.documentElement.lang, document.documentElement.dir]`);
        if (htmlLang !== lang || htmlDir !== dir(lang)) problems.push(`${lang} ${rel}: lang="${htmlLang}" dir="${htmlDir}"`);
      }
    }
  }
  assert.deepEqual([...new Set(problems)], []);
});

test('the check collects every way text reaches a visitor, and finds each', { timeout: 60_000 }, async () => {
  const page = await chrome.page({ width: 800 });
  const html = `<!doctype html><html lang="hi"><head><title>Tt</title><meta name="description" content="Dd"><style>
    .a::after { content: " Aa"; } .b::before { content: "Bb"; }</style></head><body>
    <p class="a">देवनागरी</p><p class="b">देवनागरी</p><span aria-label="Ll"></span><span title="Ti"></span>
    <img alt="Al" src="data:,"><input placeholder="Ph"><input type="submit" value="Vv"><input type="radio" value="rr">
    <input type="checkbox" value="cc"><select><option value="oo">Oo</option></select><textarea>Xx</textarea>
    <svg width="40" height="40"><text y="20">Ss</text></svg><div hidden>Hh</div><b>Body</b>
    <input aria-describedby="e1"><span id="e1" hidden>Rf</span>
    <input aria-labelledby="e2"><span id="e2" hidden>Lb</span>
    <details><summary>देवनागरी</summary>Dx</details><noscript>Ns</noscript></body></html>`;
  await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const words = latinWords(await seen(page)).map((w) => w.split(': ')[1]);
  for (const w of ['Tt', 'Dd', 'Aa', 'Bb', 'Ll', 'Ti', 'Al', 'Ph', 'Vv', 'Oo', 'Xx', 'Ss', 'Body', 'Hh', 'Rf', 'Lb', 'Dx', 'Ns']) {
    assert.ok(words.includes(w), `${w} not found; found ${words}`);
  }
  for (const w of ['rr', 'cc', 'oo']) assert.ok(!words.includes(w), `${w} is not shown but was found`);
  assert.deepEqual(latinWords([{ where: 'text', text: 'हिन्दी ₹ 24 pages English QnA' }]), ['text: pages']);
});

test('AC16: text that only the phone view shows is found at the phone width', { timeout: 60_000 }, async () => {
  assert.ok(WIDTHS.includes(360), 'the check does not read at the phone width');
  const html = `<!doctype html><html lang="hi"><head><meta charset="utf-8"><style>.only { display: none; }
    @media (max-width: 40rem) { .only { display: block; } }</style></head><body>देवनागरी<p class="only">Pp</p></body></html>`;
  const page = await chrome.page({ width: 360 });
  await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  assert.ok(latinWords(await seen(page)).includes('text: Pp'), 'the phone-only text was not found as shown text at 360 px');
});

test('AC17: the text of each <noscript> in served HTML is read', () => {
  assert.deepEqual(noscriptText('<body><noscript><p>Please turn on JavaScript</p></noscript><noscript>a &amp; b</noscript></body>').map((s) => s.trim()), [
    'Please turn on JavaScript',
    'a & b',
  ]);
});
