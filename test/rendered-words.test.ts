import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dir, OFFERED, t, type Key } from '../src/modules/languages/index.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { explore } from './helpers/explore.ts';
import { KNOWN, READS_AS_ALWAYS_DRAWN, SHOWN_AS, type Say } from './helpers/conditionals.ts';
import {
  COLLECT_SEEN,
  LATIN_ALLOWED,
  WIDTHS,
  latinWords,
  noscriptText,
  routes,
  seedLibrary,
  seedOrders,
  specialFiles,
  unknownAddresses,
  type Seen,
} from './helpers/rendered.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

let app: Server;
let chrome: Browser;
/** The addresses each route with a dynamic segment is read at: one per state its page shows (p6-f02-17: the order's page). */
let samples: Record<string, string[]> = {};

before(async () => {
  app = await startApp();
  chrome = await launchChrome();
  const orders = await seedOrders(app.pgPort);
  // p6-f03-15: My Library lists the books of those orders, one being made and one made.
  const books = await seedLibrary(app.pgPort, orders);
  samples = {
    '/orders/[orderId]': [orders.running, orders.ready, orders.failed, orders.failedCover, orders.others].map((id) => `/orders/${id}`),
    // p6-f08-05: a book's page, made (its version, with no file kept here, so its download fails), being made, and another user's (not found).
    '/library/books/[bookId]': [books.ready, books.running, books.others].map((id) => `/library/books/${id}`),
  };
}, { timeout: 180_000 });

/** Every page's address: a route as it is, or a dynamic one at each of its sample addresses. */
const addresses = () => routes().flatMap((r) => samples[r] ?? [r]);

after(async () => {
  await chrome?.close();
  await app?.stop();
});

const other = OFFERED.filter((l) => l !== 'en');
const seen = (page: Page) => page.eval<Seen[]>(COLLECT_SEEN);
const DEVANAGARI = /[\u0900-\u097F]/;

/** One reading of a page in one state: what the visitor can see or hear, and the language the page says it is in. */
type Reading = { where: string; seen: Seen[]; htmlLang: string; htmlDir: string; expectLang: string };

type Read = { readings: Reading[]; steps: string[]; reached: string[]; stuck: string[]; forms: number; status: number; route: string; lang: string; visitor: boolean; width: number };

/** A page for a route, in a language, as a visitor or as the signed-in local user, at a width, once it has settled. */
async function readPage(route: string, lang: string, visitor: boolean, width: number): Promise<Read> {
  const url = app.url;
  // Every page of one Chrome shares its cookies: a signed-in read sets the cookie to '0', or a visitor read before it would make it a
  // visitor too (p6-f02-17: the order's page, the first route after /new that a visitor cannot see).
  const page = await chrome.page({
    width,
    acceptLanguage: lang,
    cookies: [{ name: 'local_visitor', value: visitor ? '1' : '0', url }],
  });
  await page.open(url + route);
  await page.waitFor(`document.readyState === 'complete'`);
  const forms = await page.eval<number>('document.forms.length');
  if (forms > 0 && (await page.eval<boolean>('Boolean(window.next)'))) {
    await page.waitFor(`[...document.forms].every((f) => Object.keys(f).some((k) => k.startsWith('__reactFiber')))`);
  }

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
  const { reached, stuck } = await explore(page, collect, { pairs: width === WIDTHS[0] });
  return { readings, steps, reached, stuck, forms, status: res.status, route, lang, visitor, width };
}

let cache: Promise<Read[]> | undefined;
/** Every page of the app, and every address with no page, in every other offered language, signed in and not, at each width. */
function everything(): Promise<Read[]> {
  cache ??= (async () => {
    const reads: Read[] = [];
    for (const lang of other) {
      for (const route of [...addresses(), ...unknownAddresses()]) {
        for (const visitor of [false, true]) {
          for (const width of WIDTHS) reads.push(await readPage(route, lang, visitor, width));
        }
      }
    }
    return reads;
  })();
  return cache;
}

test('the routes are read from the filesystem, and each with a dynamic segment is given sample addresses', () => {
  const found = routes();
  assert.ok(found.includes('/new') && found.includes('/sign-in') && found.includes('/orders/[orderId]'), `routes: ${found}`);
  for (const r of found.filter((r) => /\[/.test(r))) {
    assert.ok((samples[r] ?? []).length > 0, `${r} has a dynamic segment: give it a sample address in this test`);
  }
  assert.ok(addresses().every((a) => !/\[/.test(a)), `an address still has a dynamic segment: ${addresses()}`);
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

test('AC15: every step of every form is reached, by a button, with a plausible value', { timeout: 900_000 }, async () => {
  const all = await everything();
  const withSteps = all.filter((r) => r.steps.length > 0 && !r.visitor);
  assert.ok(withSteps.length > 0, 'no page with a form was driven');
  for (const r of all) {
    const missed = r.steps.filter((s) => !r.reached.includes(s));
    assert.deepEqual(missed, [], `${r.route} (${r.width} px): step(s) ${missed} are on the page and no button opened them. ${r.stuck.join(' | ')}`);
    assert.deepEqual(r.stuck, []);
  }
  for (const r of withSteps) assert.ok(r.readings.length > r.steps.length * 3, `${r.route}: the drive changed almost nothing (${r.readings.length} readings)`);
});

test('AC15: every conditional that draws words is reached, and its words were seen in Hindi; one named as unreached is not seen', { timeout: 900_000 }, async () => {
  const readings = (await everything()).filter((r) => r.lang === 'hi').flatMap((r) => r.readings);
  const entries = KNOWN.filter((k) => k.unreached === undefined).flatMap((k) => k.reaches.map((key) => ({ where: `${k.file}: ${k.condition}`, key })));
  /**
   * The fixed parts of a key's Hindi words, a `{name}` in them standing for whatever was filled in (a tier's name, a number, a name typed
   * as is). Searched part by part, in order, in one pass, so a key never seen that starts with a `{name}` (p6-f02-17's "{total} of {done}"
   * order) does not make a pattern of lazy wildcards backtrack for hours.
   */
  const partsOf = (key: Key) => t(key, 'hi').split(/\{\w+\}/).map((p) => p.trim()).filter(Boolean);
  const inOrder = (text: string, parts: string[]) => {
    let at = 0;
    for (const part of parts) {
      const found = text.indexOf(part, at);
      if (found < 0) return false;
      at = found + part.length;
    }
    return true;
  };
  /** How often the key's words stand on a page: its parts in order, on one line, a filled-in value between them, in the text shown and in the text of a step not shown. */
  const timesOnPage = (key: Key, seen: Seen[]) => {
    const parts = partsOf(key).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const words = new RegExp(parts.join('[^\\n]*?'), 'g');
    return seen.filter((s) => s.where === 'text' || s.where === 'not shown').reduce((n, s) => n + [...s.text.matchAll(words)].length, 0);
  };
  /**
   * Whether a key's Hindi words were seen on one reading of one page (a drive's reading is one state of one page, not the words of every
   * page joined). A key whose words read the same as an always-drawn key's is seen only when they stand there more often than that one's.
   */
  const wasSeen = (key: Key) =>
    readings.some((x) =>
      SHOWN_AS[key] !== undefined
        ? x.seen.some((s) => (s.where === 'text' || s.where === 'not shown') && SHOWN_AS[key]!((k, p) => t(k, 'hi', p)).test(s.text))
        : READS_AS_ALWAYS_DRAWN[key] === undefined
        ? inOrder(x.seen.map((s) => s.text).join('\n'), partsOf(key))
        : timesOnPage(key, x.seen) > 1,
    );
  const unseen = entries.filter((e) => !wasSeen(e.key)).map((e) => `${e.where} shows "${e.key}", never seen`);
  assert.deepEqual([...new Set(unseen)], [], 'a conditional the drive does not reach: drive it, or fix test/helpers/explore.ts');
  // p6-f02-01 m2: an entry named as one the drive cannot reach, whose words the drive does see after all, takes the mark off.
  const reachedAfterAll = KNOWN.filter((k) => k.unreached !== undefined && k.reaches.every(wasSeen)).map((k) => `${k.file}: ${k.condition}`);
  assert.deepEqual(reachedAfterAll, [], 'named as unreached, and the drive shows its words: take `unreached` off its entry');
});

test('AC15: a key listed as reading like an always-drawn key does read like it, in Hindi', () => {
  for (const [key, always] of Object.entries(READS_AS_ALWAYS_DRAWN) as [Key, Key][]) {
    const fill = (k: Key) => t(k, 'hi', { min: 24 });
    assert.equal(fill(key), fill(always), `${key} no longer reads like ${always}: take it off the list`);
  }
});

test('AC15: a key whose only fixed part is a short common word is reached only as the page draws it, not by the word in another sentence', () => {
  const say: Say = (key, params = {}) => t(key, 'hi', params);
  const drawn: Partial<Record<Key, string[]>> = {
    'order.part.chapter': ['यह इस चरण पर रुकी: जाँच। जो जाँच पास नहीं हुई: एआई जज। कहाँ: अध्याय 3। हम इसे ठीक करेंगे।'],
    'order.stage.contents': ['विषय-सूची हो गया'],
    'order.stage.chapters': ['लिखे गए अध्याय चल रहा है 8 में से 3'],
    'order.stage.images': ['बनी तस्वीरें आगे 5 में से 0'],
    'order.stage.checking': ['जाँच आगे'],
    'order.stage.files': ['फ़ाइल बनना आगे'],
    'order.stage.ready': ['तैयार आगे'],
    'order.mark.next': ['जाँच आगे'],
    'order.mark.done': ['विषय-सूची हो गया'],
    'order.mark.now': ['लिखे गए अध्याय चल रहा है 8 में से 3'],
    'order.count': ['लिखे गए अध्याय चल रहा है 8 में से 3', 'बनी तस्वीरें आगे 5 में से 0'],
  };
  const elsewhere = ['हर अध्याय में एक सवाल है।', 'अध्याय 3 में', 'कहाँ: हर अध्याय में', 'आपकी किताब तैयार है', 'जो जाँच पास नहीं हुई', 'आगे बढ़ें', 'काम हो गया', 'अभी चल रहा है', '10 में से 4 लोग', 'हर पन्ने पर तस्वीरें', 'फ़ाइल बनना शुरू'];
  assert.deepEqual(Object.keys(SHOWN_AS).sort(), Object.keys(drawn).sort(), 'a key of SHOWN_AS has no example of how it is drawn here');
  for (const [key, make] of Object.entries(SHOWN_AS) as [Key, (say: Say) => RegExp][]) {
    const pattern = make(say);
    for (const text of drawn[key] ?? []) assert.match(text, pattern, `${key}: the page draws it like "${text}"`);
    for (const text of elsewhere) assert.doesNotMatch(text, pattern, `${key}: "${text}" is another sentence and must not reach it`);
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
    <details><summary>देवनागरी</summary>Dx</details><noscript>Ns</noscript>
    <p><code translate="no">AI_LIVE=on</code> <code translate="no">.env.local</code> <span translate="no">Two words</span></p>
    <p><code translate="no">Plain</code> <code translate="no">Inside <b>Bold</b></code> <code>Un_marked</code></p>
    <p><code translate="no">e-book</code> <code translate="no">cover-page</code> <code translate="no">e.book</code> <code translate="no">book.</code> <code translate="no">/sign-in</code></p></body></html>`;
  await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  const words = latinWords(await seen(page)).map((w) => w.split(': ')[1]);
  for (const w of ['Tt', 'Dd', 'Aa', 'Bb', 'Ll', 'Ti', 'Al', 'Ph', 'Vv', 'Oo', 'Xx', 'Ss', 'Body', 'Hh', 'Rf', 'Lb', 'Dx', 'Ns']) {
    assert.ok(words.includes(w), `${w} not found; found ${words}`);
  }
  // p6-f02-17: a setting or a file marked translate="no" is a name to type, not a word; a phrase, a plain word, an element holding
  // more than its text, and a name not so marked are still read.
  for (const w of ['AI', 'LIVE', 'on', 'env', 'local']) assert.ok(!words.includes(w), `${w} of a name marked translate="no" was read as a word`);
  for (const w of ['Two', 'words', 'Plain', 'Inside', 'Bold', 'Un', 'marked']) assert.ok(words.includes(w), `${w} not found; found ${words}`);
  // p6-f02-17 m1 AC3: a word with a hyphen or a dot in it is still a word, though marked translate="no"; only a setting (`=`, `_`), a path
  // (`/`) or a dotfile (`.env`) passes.
  for (const w of ['e', 'book', 'cover', 'page']) assert.ok(words.includes(w), `${w} of a marked word was skipped; found ${words}`);
  assert.ok(!words.includes('sign') && !words.includes('in'), 'a path marked translate="no" was read as words');
  assert.equal(await page.eval<string>(`document.querySelector('code').textContent`), 'AI_LIVE=on', 'the name was not put back');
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
