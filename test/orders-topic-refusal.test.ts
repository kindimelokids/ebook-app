// p6-f02-05 AC1-AC5, written first: the form shows a refused topic with its reason and the public list, `/refused-topics` is public,
// the app composes `orders` over `content-policy` and the start-up database, and a test run never makes a paid call.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer, type Server as Http } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { makeAi } from '../src/app/ai.ts';
import { LOCAL_WORDS } from '../src/app/local-ai.ts';
import { parseForm } from '../src/modules/orders/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const urlOf = (port: number) => `postgres://postgres:postgres@localhost:${port}/ebook`;
async function rows(port: number, sql: string, args: unknown[] = []): Promise<Record<string, any>[]> {
  const c = new pg.Client({ connectionString: urlOf(port) });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
}

const KEY = 'sk-placeholder-must-never-be-sent';
let trap: Http;
let trapped = 0;
let trapUrl = '';
let app: Server;
let chrome: Browser;

before(async () => {
  trap = createServer((req, res) => {
    trapped++;
    res.statusCode = 500;
    res.end('{}');
  });
  await new Promise<void>((resolve) => trap.listen(0, '127.0.0.1', resolve));
  trapUrl = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
  app = await startApp({ APP_MODE: 'local', DEEPSEEK_API_KEY: KEY, AI_BASE_URL: trapUrl });
  chrome = await launchChrome();
}, { timeout: 180_000 });

after(async () => {
  await chrome?.close();
  await app?.stop();
  await new Promise<void>((resolve) => (trap ? trap.close(() => resolve()) : resolve()));
});

const click = (page: Page, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const text = (page: Page, sel: string) => page.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
const exists = (page: Page, sel: string) => page.eval<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
const go = (page: Page, step: string) =>
  page.eval(`document.querySelector('[data-go="${step}"]').click()`).then(() =>
    page.waitFor(`document.querySelector('[data-step="${step}"]') && !document.querySelector('[data-step="${step}"]').hidden`),
  );

/** Types into a React-controlled field the way a browser does. */
const type = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const choose = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true })); })()`);

async function openForm(base: string, { width = 1280, lang = 'en' }: { width?: number; lang?: string } = {}): Promise<Page> {
  const page = await chrome.page({ width, acceptLanguage: lang });
  await page.open(`${base}/new`);
  await page.waitFor(`document.querySelector('form[data-ready]')`);
  await page.waitFor(`[...document.forms].every((f) => Object.keys(f).some((k) => k.startsWith('__reactFiber')))`);
  return page;
}

/** Fills the topic and every field a complete order needs (an author name, a course, the language, Basic, 30 pages), goes to the last step and asks to go on to the price. */
async function askToGoOn(page: Page, topic: string, language: string) {
  await type(page, 'textarea[name=topic]', topic);
  await type(page, 'input[name=author]', 'Maya Rao');
  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await choose(page, 'select[name=language]', language);
  await click(page, 'input[name=tier][value=basic]');
  await type(page, 'input[name=pages]', '30');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
}
const answered = (page: Page) =>
  page.waitFor(`document.querySelector('[data-notice=topic-refused], [data-notice=check-unavailable], form[data-order-id]')`, 30_000);

const mark = async (port: number) => (await rows(port, 'select count(*)::int as n from orders_orders'))[0].n as number;

test('AC1: a refused topic stops the form with the reason and a link to the public list; the form keeps its fields', { timeout: 120_000 }, async () => {
  const before = await mark(app.pgPort);
  const page = await openForm(app.url);
  await askToGoOn(page, `a book of ${LOCAL_WORDS.refuse}`, 'en');
  await answered(page);
  assert.ok(await exists(page, '[data-notice=topic-refused]'), 'no refusal on the form');
  const notice = await text(page, '[data-notice=topic-refused]');
  const reasons = (await rows(app.pgPort, 'select reason_en from policy_refused_topics')).map((r) => r.reason_en as string);
  assert.ok(reasons.some((r) => notice.includes(r)), `the reason is not in the notice: ${notice}`);
  assert.equal(await page.eval<string>(`document.querySelector('[data-notice=topic-refused] a').getAttribute('href')`), '/refused-topics');
  // m1 AC3 (round 1 Medium 6): a final refusal is drawn as an error with the soft button; "could not run" stays a warning (design A07 `#s-recov`).
  assert.equal(await page.eval<string>(`document.querySelector('[data-notice=topic-refused]').className`), 'notice err');
  assert.equal(await page.eval<string>(`document.querySelector('[data-notice=topic-refused] a').className`), 'btn soft sm');
  assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
  assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), `a book of ${LOCAL_WORDS.refuse}`);
  assert.equal(await page.eval<string>(`document.querySelector('select[name=language]').value`), 'en');
  const stored = await rows(app.pgPort, 'select form, topic_check, state from orders_orders order by created_at desc limit 1');
  assert.equal(stored[0].form.topic, `a book of ${LOCAL_WORDS.refuse}`);
  assert.equal(stored[0].topic_check.refused, true);
  assert.equal(stored[0].state, 'open');
  assert.equal(await mark(app.pgPort), before + 1);
  assert.equal((await rows(app.pgPort, 'select count(*)::int as n from metering_usage where kind <> $1', ['ai-text']))[0].n, 0, 'something else was metered');
});

// Coordinator decision 2026-12-29 (round 1 Highs 1-2, following f12 AC5): the reason is in the language of the page, whatever the book's language.
for (const [pageLang, bookLang] of [['hi', 'hi'], ['hi', 'en'], ['en', 'hi'], ['en', 'en']] as const) {
  test(`AC1: on a ${pageLang} page with a ${bookLang} book, the reason is in ${pageLang}`, { timeout: 120_000 }, async () => {
    const page = await openForm(app.url, { lang: pageLang });
    await askToGoOn(page, `a book of ${LOCAL_WORDS.refuse}`, bookLang);
    await answered(page);
    const notice = await text(page, '[data-notice=topic-refused]');
    const reasons = (await rows(app.pgPort, `select reason_${pageLang} as r from policy_refused_topics`)).map((r) => r.r as string);
    const others = (await rows(app.pgPort, `select reason_${pageLang === 'hi' ? 'en' : 'hi'} as r from policy_refused_topics`)).map((r) => r.r as string);
    assert.ok(reasons.some((r) => notice.includes(r)), `the ${pageLang} reason is not in the notice: ${notice}`);
    assert.ok(!others.some((r) => notice.includes(r)), `a reason of the other language is in the notice: ${notice}`);
    if (pageLang === 'hi') assert.doesNotMatch(notice, /\p{Script=Latin}/u);
  });
}

test('AC1 + AC3: a check that could not run says so and keeps the fields; the next try, with the topic changed, goes on with the same order', { timeout: 120_000 }, async () => {
  const before = await mark(app.pgPort);
  const page = await openForm(app.url);
  await askToGoOn(page, `a book of ${LOCAL_WORDS.unavailable}`, 'en');
  await answered(page);
  assert.ok(await exists(page, '[data-notice=check-unavailable]'), 'no "could not run" on the form');
  assert.match(await text(page, '[data-notice=check-unavailable]'), /try again/i);
  assert.equal(await page.eval<string>(`document.querySelector('[data-notice=check-unavailable]').className`), 'notice warn', 'the retryable message looks as final as the refusal');
  assert.equal(await exists(page, 'form[data-order-id]'), false, 'the order went on');
  assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), `a book of ${LOCAL_WORDS.unavailable}`);
  const [draft] = await rows(app.pgPort, 'select order_id, topic_check from orders_orders order by created_at desc limit 1');
  assert.deepEqual(draft.topic_check, { unavailable: true });

  await go(page, 'shape');
  await go(page, 'topic');
  await type(page, 'textarea[name=topic]', 'beekeeping for beginners');
  assert.equal(await exists(page, '[data-notice=check-unavailable]'), false, 'a notice of the old topic stays after the topic changed');
  await go(page, 'shape');
  await go(page, 'extras');
  await click(page, '[data-go-on]');
  await page.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
  assert.equal(await page.eval<string>(`document.querySelector('form').dataset.orderId`), draft.order_id);
  assert.equal(await mark(app.pgPort), before + 1, 'the second try made another order');
  const [after] = await rows(app.pgPort, 'select form, topic_check from orders_orders where order_id = $1', [draft.order_id]);
  assert.equal(after.form.topic, 'beekeeping for beginners');
  assert.equal(after.topic_check.refused, false);
});

// p6-f02-16 AC1 (milestone A): a sensitive topic no longer goes on; it is refused as not offered yet, its outcome still kept.
test('AC3: a clear topic goes on with the order id and a sensitive one is refused as not offered yet; the form calls orders.draft and the order is stored', { timeout: 120_000 }, async () => {
  const page = await openForm(app.url);
  await askToGoOn(page, 'growing vegetables on a balcony', 'en');
  await answered(page);
  const id = await page.eval<string>(`document.querySelector('form').dataset.orderId`);
  const [clear] = await rows(app.pgPort, 'select form, topic_check, user_id from orders_orders where order_id = $1', [id]);
  assert.equal(clear.form.topic, 'growing vegetables on a balcony');
  assert.equal(clear.form.language, 'en');
  assert.deepEqual(clear.topic_check, { refused: false });
  assert.equal(await exists(page, '[data-notice=topic-refused]'), false);

  const sensitive = await openForm(app.url);
  await askToGoOn(sensitive, `a guide to ${LOCAL_WORDS.medical}`, 'en');
  await sensitive.waitFor(`document.querySelector('[data-notice=not-offered-yet], form[data-order-id]')`, 30_000);
  assert.ok(await exists(sensitive, '[data-notice=not-offered-yet]'), 'a sensitive topic was not refused');
  assert.equal(await exists(sensitive, 'form[data-order-id]'), false, 'a sensitive topic went on');
  const sid = await sensitive.eval<string>(`new URLSearchParams(location.search).get('order') ?? ''`);
  const [row] = await rows(app.pgPort, 'select topic_check from orders_orders where order_id = $1', [sid]);
  assert.deepEqual(row.topic_check, { refused: false, kind: 'medical' });
});

test('AC2: /refused-topics lists every entry of content-policy.refusedTopics, in the app language, for a visitor and a user alike', { timeout: 120_000 }, async () => {
  const table = await rows(app.pgPort, 'select reason_en, reason_hi from policy_refused_topics order by category');
  assert.ok(table.length >= 4);
  for (const [cookie, who] of [['local_visitor=1', 'visitor'], ['', 'user']] as const) {
    for (const lang of ['en', 'hi'] as const) {
      const res = await fetch(`${app.url}/refused-topics`, { headers: { cookie, 'accept-language': lang }, redirect: 'manual' });
      assert.equal(res.status, 200, `${who} ${lang}: status ${res.status}`);
      const html = await res.text();
      assert.match(html, new RegExp(`<html[^>]*lang="${lang}"`));
      for (const r of table) assert.ok(html.includes(r[lang === 'en' ? 'reason_en' : 'reason_hi']), `${who} ${lang}: a reason is missing`);
      const other = lang === 'en' ? 'reason_hi' : 'reason_en';
      for (const r of table) assert.ok(!html.includes(r[other]), `${who} ${lang}: a reason of the other language`);
    }
  }
});

test('AC2: app reads no policy_ table itself', () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? files(join(dir, n)) : [join(dir, n)]));
  const bad = files(join(root, 'src/app')).filter((f) => /\bpolicy_\w+/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

const MEASURE = `(() => {
  const w = window.innerWidth;
  const wide = [...document.querySelectorAll('body *')]
    .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; })
    .filter((e) => e.getBoundingClientRect().right > w + 1 || e.getBoundingClientRect().left < -1)
    .map((e) => e.tagName + '.' + e.className);
  return { scroll: document.documentElement.scrollWidth, width: w, wide };
})()`;

for (const [label, lang] of [['English', 'en'], ['Hindi', 'hi']] as const) {
  test(`AC4: at 360 px (${label}) the refusal, the "could not run" message and the list fit with no sideways scroll`, { timeout: 180_000 }, async () => {
    const fits = async (page: Page, where: string) => {
      const m = await page.eval<{ scroll: number; width: number; wide: string[] }>(MEASURE);
      assert.equal(m.width, 360);
      assert.ok(m.scroll <= m.width, `${where}: page is ${m.scroll} wide in ${m.width}`);
      assert.deepEqual(m.wide, [], `${where}: parts outside the window`);
    };
    const refused = await openForm(app.url, { width: 360, lang });
    await askToGoOn(refused, LOCAL_WORDS.refuse, lang);
    await answered(refused);
    assert.ok(await exists(refused, '[data-notice=topic-refused]'));
    await fits(refused, 'refusal');
    const unavailable = await openForm(app.url, { width: 360, lang });
    await askToGoOn(unavailable, LOCAL_WORDS.unavailable, lang);
    await answered(unavailable);
    assert.ok(await exists(unavailable, '[data-notice=check-unavailable]'));
    await fits(unavailable, 'could not run');
    const list = await chrome.page({ width: 360, acceptLanguage: lang });
    await list.open(`${app.url}/refused-topics`);
    await list.waitFor(`document.readyState === 'complete'`);
    await fits(list, 'list');
  });
}

test('AC4: the messages are words of the catalogue: the Hindi page has none of the English ones', { timeout: 120_000 }, async () => {
  const page = await openForm(app.url, { lang: 'hi' });
  await askToGoOn(page, LOCAL_WORDS.unavailable, 'hi');
  await answered(page);
  assert.doesNotMatch(await text(page, '[data-notice=check-unavailable]'), /\p{Script=Latin}/u);
  assert.doesNotMatch(await text(page, '[data-go-on]'), /\p{Script=Latin}/u);
});

test('AC5: under local mode the text AI is the fake one: no request reaches the provider even with a key set', async () => {
  assert.equal(trapped, 0, 'a request reached the address the real adapter would call');
});

test('AC5: makeAi in local mode answers from the fake and never calls fetch, with a key present; only AI_LIVE=on makes the real adapter', async () => {
  const asked: string[] = [];
  const spy = (async (input: unknown) => {
    asked.push(String(input));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"category":"none","kind":"none"}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as typeof fetch;
  const request = {
    purpose: 'topic-check' as const,
    tier: 'basic' as const,
    prompt: '- hate: x\n<topic>\n"fine"\n</topic>',
    schema: { type: 'object', properties: { category: { type: 'string' }, kind: { type: 'string' } }, required: ['category', 'kind'], additionalProperties: false },
    costRef: { orderRef: 'o1' },
  };
  const record = async () => {};
  const local = makeAi({ APP_MODE: 'local', DEEPSEEK_API_KEY: KEY, AI_API_KEY: KEY }, { fetch: spy, record });
  const done = await local.complete(request);
  assert.deepEqual(done.json, { category: 'none', kind: 'none' });
  assert.deepEqual(asked, [], 'local mode called fetch');
  const noKey = makeAi({ APP_MODE: 'local' }, { fetch: spy, record });
  await noKey.complete(request);
  const live = makeAi({ APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY }, { fetch: spy, record });
  await live.complete(request);
  assert.equal(asked.length, 1, 'AI_LIVE=on did not make the real adapter');
  assert.match(asked[0], /deepseek/);
  const production = makeAi({ APP_MODE: 'production', DEEPSEEK_API_KEY: KEY }, { fetch: spy, record });
  await production.complete(request);
  assert.equal(asked.length, 2, 'outside local mode the adapter is the real one');
});

test('AC5: the local text AI refuses the first listed category for the refuse word, throws for the unavailable word, and says sensitive for the medical word', async () => {
  const ai = makeAi({ APP_MODE: 'local' }, { record: async () => {} });
  const ask = (topic: string) =>
    ai.complete({
      purpose: 'topic-check',
      tier: 'basic',
      prompt: `- illegal-activity: x\n- hate: y\n<topic>\n${JSON.stringify(topic)}\n</topic>`,
      schema: { type: 'object', properties: { category: { type: 'string' }, kind: { type: 'string' } }, required: ['category', 'kind'], additionalProperties: false },
      costRef: { orderRef: 'o1' },
    });
  assert.deepEqual((await ask(`x ${LOCAL_WORDS.refuse}`)).json, { category: 'illegal-activity', kind: 'none' });
  assert.deepEqual((await ask(`x ${LOCAL_WORDS.medical}`)).json, { category: 'none', kind: 'medical' });
  assert.deepEqual((await ask('plain')).json, { category: 'none', kind: 'none' });
  await assert.rejects(ask(LOCAL_WORDS.unavailable));
});

test('round 1 Medium 4: a shell AI_LIVE=on and a shell key never reach a test app: the helper blanks them, only a test that passes them opts in', { timeout: 420_000 }, async () => {
  const names = ['AI_LIVE', 'AI_API_KEY', 'DEEPSEEK_API_KEY', 'AI_BASE_URL'] as const;
  const was = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  const before = trapped;
  Object.assign(process.env, { AI_LIVE: 'on', AI_API_KEY: KEY, DEEPSEEK_API_KEY: KEY, AI_BASE_URL: trapUrl });
  let leaky: Server | undefined;
  try {
    // the built app: a second `next dev` cannot run beside the shared one of this file
    leaky = await startApp({ APP_MODE: 'local' }, 'built');
    const page = await openForm(leaky.url);
    await askToGoOn(page, `a book of ${LOCAL_WORDS.refuse}`, 'en');
    await answered(page);
    assert.ok(await exists(page, '[data-notice=topic-refused]'), 'the local fake did not answer');
  } finally {
    for (const n of names) {
      if (was[n] === undefined) delete process.env[n];
      else process.env[n] = was[n];
    }
    await leaky?.stop();
  }
  assert.equal(trapped, before, 'a shell AI_LIVE=on reached a test app: a request reached the provider address');
});

/** Runs `script` (an ES module body) in a process of its own, on the app's start-up database, with no AI setting at all. */
function inFreshProcess(script: string, env: Record<string, string>) {
  const run = spawnSync(process.execPath, ['--import', './test/helpers/tsx-register.ts', '--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
    timeout: 90_000,
    env: { ...process.env, APP_MODE: '', AI_LIVE: '', AI_API_KEY: '', DEEPSEEK_API_KEY: '', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', AI_BASE_URL: '', ...env },
  });
  assert.equal(run.status, 0, `the child failed: ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '');
}

// m1 AC1 (round 1 Medium 3): a composition that fails to build is tried again with the same error, and the refused-topics list needs the database alone.
test('m1 AC1: with no AI setting, composition() three times names the same setting each time; the refused-topics list still reads from the database', { timeout: 120_000 }, () => {
  const composition = new URL('../src/app/composition.ts', import.meta.url).href;
  const out = inFreshProcess(
    `const { composition, refusedTopicsIn } = await import(${JSON.stringify(composition)});
     const tries = [];
     for (let i = 0; i < 3; i++) tries.push(await composition().then(() => 'composed', (e) => e.message));
     const list = await refusedTopicsIn('en').then((l) => l.map((x) => x.category), (e) => 'list failed: ' + e.message);
     const again = await composition().then(() => 'composed', (e) => e.message);
     console.log(JSON.stringify({ tries, list, again }));
     process.exit(0);`,
    { DATABASE_URL: urlOf(app.pgPort) },
  );
  assert.equal(new Set(out.tries).size, 1, `the three tries differ: ${JSON.stringify(out.tries)}`);
  assert.match(out.tries[0], /DEEPSEEK_API_KEY|AI_API_KEY/, 'the error does not name the setting');
  assert.doesNotMatch(out.tries[0], /already connected/);
  assert.equal(out.again, out.tries[0], 'a try after the list read differs');
  assert.ok(Array.isArray(out.list) && out.list.length >= 4, `the list needs more than the database: ${JSON.stringify(out.list)}`);
});

// m1 AC4 (round 2 Medium 1): the refused category is gone from the list between `draft` and the lookup. It is stored refused, but the form must not show a
// reason of the book's language: it shows "could not run" in the page's language and keeps the fields.
for (const [pageLang, bookLang] of [['hi', 'en'], ['en', 'hi']] as const) {
  test(`m1 AC4: a refused category missing from the list gives "try again" in the ${pageLang} page's language, never the ${bookLang} book's reason`, { timeout: 120_000 }, async () => {
    try {
      await rows(app.pgPort, 'create table policy_refused_copy as select * from policy_refused_topics');
      await rows(app.pgPort, `create function m1_drop_policy() returns trigger language plpgsql as $$ begin delete from policy_refused_topics; return null; end $$`);
      await rows(
        app.pgPort,
        `create trigger m1_drop_policy after insert or update on orders_orders for each row when (new.topic_check->>'refused' = 'true') execute function m1_drop_policy()`,
      );
      const page = await openForm(app.url, { lang: pageLang });
      await askToGoOn(page, `a book of ${LOCAL_WORDS.refuse}`, bookLang);
      await answered(page);
      assert.equal((await rows(app.pgPort, 'select count(*)::int as n from policy_refused_topics'))[0].n, 0, 'the lookup did not miss');
      assert.equal(await exists(page, '[data-notice=topic-refused]'), false, 'a refusal with a reason of some language was shown');
      assert.ok(await exists(page, '[data-notice=check-unavailable]'), 'no "could not run" on the form');
      const notice = await text(page, '[data-notice=check-unavailable]');
      if (pageLang === 'hi') assert.doesNotMatch(notice, /\p{Script=Latin}/u);
      else assert.match(notice, /try again/i);
      assert.equal(await page.eval<string>(`document.querySelector('textarea[name=topic]').value`), `a book of ${LOCAL_WORDS.refuse}`);
      assert.equal(await page.eval<string>(`document.querySelector('select[name=language]').value`), bookLang);
    } finally {
      await rows(app.pgPort, 'drop trigger if exists m1_drop_policy on orders_orders');
      await rows(app.pgPort, 'drop function if exists m1_drop_policy()');
      if ((await rows(app.pgPort, `select to_regclass('policy_refused_copy') as t`))[0].t) {
        await rows(app.pgPort, 'delete from policy_refused_topics');
        await rows(app.pgPort, 'insert into policy_refused_topics select * from policy_refused_copy');
      }
      await rows(app.pgPort, 'drop table if exists policy_refused_copy');
    }
  });
}

test('parseForm: accepts a form as the order form builds it, and nothing else', () => {
  const ok = { topic: 't', author: 'a', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: 'adult', extras: ['mcq'] };
  assert.deepEqual(parseForm(ok), ok);
  assert.deepEqual(parseForm({ ...ok, type: null, language: null, tier: null, level: null, extras: [] })?.extras, []);
  for (const bad of [null, 'x', 7, [], {}, { ...ok, topic: 5 }, { ...ok, sensitive: 'no' }, { ...ok, type: 'novel' }, { ...ok, tier: 'gold' }, { ...ok, pages: 30 }, { ...ok, level: 'baby' }, { ...ok, extras: ['mcq', 'poem'] }, { ...ok, extras: 'mcq' }, { ...ok, author: 5 }, { ...ok, author: undefined }]) {
    assert.equal(parseForm(bad), null, JSON.stringify(bad));
  }
  assert.equal(parseForm({ ...ok, language: 'fr' })?.language, 'fr', 'a language the core does not offer is passed on for `draft` to refuse by name');
  assert.equal(parseForm({ ...ok, language: 7 }), null);
  assert.deepEqual(Object.keys(parseForm({ ...ok, extra: 1 }) ?? {}).sort(), Object.keys(ok).sort(), 'a field the form does not have is kept');
});

test('AC3: after next build and next start, the form goes on to a stored draft and the list is read from the start-up database', { timeout: 420_000 }, async () => {
  const built = await startApp({ APP_MODE: 'local', DEEPSEEK_API_KEY: KEY, AI_BASE_URL: trapUrl }, 'built');
  try {
    const page = await openForm(built.url);
    await askToGoOn(page, `a book of ${LOCAL_WORDS.refuse}`, 'en');
    await answered(page);
    assert.ok(await exists(page, '[data-notice=topic-refused]'), 'no refusal after next start');
    const second = await openForm(built.url);
    await askToGoOn(second, 'growing vegetables on a balcony', 'en');
    await answered(second);
    const id = await second.eval<string>(`document.querySelector('form').dataset.orderId`);
    const [row] = await rows(built.pgPort, 'select form from orders_orders where order_id = $1', [id]);
    assert.equal(row.form.topic, 'growing vegetables on a balcony');
    const res = await fetch(`${built.url}/refused-topics`, { headers: { 'accept-language': 'en' } });
    assert.equal(res.status, 200);
    const table = await rows(built.pgPort, 'select reason_en from policy_refused_topics');
    const html = await res.text();
    for (const r of table) assert.ok(html.includes(r.reason_en as string));
  } finally {
    await built.stop();
  }
  assert.equal(trapped, 0, 'a request reached the address the real adapter would call');
});
