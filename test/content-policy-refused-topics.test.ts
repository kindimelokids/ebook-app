import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { createContentPolicy, setup, refusedTopics } from '../src/modules/content-policy/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let pg: TestPg;
before(async () => {
  pg = await startTestPg();
  connect(pg.url);
  await setup();
});
after(async () => {
  await close();
  await pg.stop();
});

const ref = { orderRef: 'order-1' };
/** A policy whose fake text AI always answers with the given category: no network, no paid call. */
const policyAnswering = (category: string) =>
  createContentPolicy({
    ai: createAiText({
      settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }),
      adapter: fakeAdapter(() => ({ category, kind: 'none' })),
      record: async () => {},
    }),
    now: () => Date.now(),
  });

type Entry = { category: string; reason: string };
const asEntries = (x: unknown): Entry[] => {
  assert.ok(Array.isArray(x), 'an array, not a refusal');
  return x as Entry[];
};

test('AC1: refusedTopics(lang) answers one {category, reason} per row, ordered by category, reason in lang', async () => {
  const rows = await query('select category, reason_en, reason_hi from policy_refused_topics order by category');
  assert.ok(rows.length >= 4);
  for (const [lang, col] of [['en', 'reason_en'], ['hi', 'reason_hi']] as const) {
    const got = asEntries(await refusedTopics(lang));
    assert.deepEqual(
      got,
      rows.map((r) => ({ category: String(r.category), reason: String(r[col]) })),
    );
    assert.deepEqual(
      got.map((e) => e.category),
      [...got.map((e) => e.category)].sort(),
    );
  }
});

test('AC1: the entries hold exactly category and reason (no description), and Hindi is Devanagari', async () => {
  for (const e of asEntries(await refusedTopics('en'))) assert.deepEqual(Object.keys(e).sort(), ['category', 'reason']);
  for (const e of asEntries(await refusedTopics('hi'))) assert.match(e.reason, /[\u0900-\u097F]/);
  const descriptions = (await query('select description from policy_refused_topics')).map((r) => String(r.description));
  const shown = JSON.stringify([await refusedTopics('en'), await refusedTopics('hi')]);
  for (const d of descriptions) assert.ok(!shown.includes(d), 'the internal description is not returned');
});

test('AC2: any other lang is {error: invalid-input, field: lang}, and never throws', async () => {
  const bad: unknown[] = ['fr', 'ta', '', undefined, null, 'EN', ' en', 'en ', 7, {}, ['en']];
  for (const lang of bad) {
    let out: unknown;
    await assert.doesNotReject(async () => {
      out = await (refusedTopics as (l: unknown) => unknown)(lang);
    });
    assert.deepEqual(out, { error: 'invalid-input', field: 'lang' }, String(lang));
  }
});

test('AC3: every category checkTopic can refuse appears in both languages, with the reason checkTopic returns', async () => {
  const cats = (await query('select category from policy_refused_topics order by category')).map((r) => String(r.category));
  for (const lang of ['en', 'hi'] as const) {
    const listed = asEntries(await refusedTopics(lang));
    assert.deepEqual(listed.map((e) => e.category), cats);
    for (const category of cats) {
      const check = await policyAnswering(category).checkTopic('some topic', lang, ref);
      assert.ok('refused' in check && check.refused, category);
      if (!('refused' in check) || !check.refused) continue;
      assert.deepEqual(listed.find((e) => e.category === category), { category, reason: check.reason });
    }
  }
});

test('AC3: a row added to the table appears in both languages, and is refused by checkTopic, with no code change', async () => {
  await query("insert into policy_refused_topics (category, description, reason_en, reason_hi) values ('aaa-test-added', 'd', 'English added.', 'हिन्दी जोड़ा।')");
  try {
    const rows = await query('select category, reason_en, reason_hi from policy_refused_topics order by category');
    assert.ok(rows.length >= 5, 'the seeded rows and the added one');
    const en = asEntries(await refusedTopics('en'));
    const hi = asEntries(await refusedTopics('hi'));
    assert.deepEqual(en[0], { category: 'aaa-test-added', reason: 'English added.' });
    assert.deepEqual(hi[0], { category: 'aaa-test-added', reason: 'हिन्दी जोड़ा।' });
    for (const [lang, col, got] of [['en', 'reason_en', en], ['hi', 'reason_hi', hi]] as const) {
      assert.deepEqual(
        got,
        rows.map((r) => ({ category: String(r.category), reason: String(r[col]) })),
        `${lang}: the whole list equals the table, not only the first entry`,
      );
    }
    const check = await policyAnswering('aaa-test-added').checkTopic('t', 'hi', ref);
    assert.deepEqual(check, { refused: true, category: 'aaa-test-added', reason: 'हिन्दी जोड़ा।' });
  } finally {
    await query("delete from policy_refused_topics where category = 'aaa-test-added'");
  }
  assert.ok(!asEntries(await refusedTopics('en')).some((e) => e.category === 'aaa-test-added'));
});

test('AC1: it is a module-level export that makes no model call: it needs no instance', async () => {
  let calls = 0;
  const policy = createContentPolicy({
    ai: createAiText({
      settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }),
      adapter: fakeAdapter(() => (calls++, { category: 'none', kind: 'none' })),
      record: async () => {},
    }),
    now: () => Date.now(),
  });
  assert.ok(!('refusedTopics' in policy), 'not a function on the instance');
  asEntries(await refusedTopics('en'));
  assert.equal(calls, 0);
});
