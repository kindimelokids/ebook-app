import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { createContentPolicy, setup } from '../src/modules/content-policy/index.ts';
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

const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: 'k' }), adapter: fakeAdapter(() => ({})), record: async () => {} });
const clock = { value: new Date('2027-01-01T00:00:00Z') };
const policy = createContentPolicy({ ai, now: () => clock.value });
const KINDS = ['medical', 'legal', 'financial'] as const;
const LANGS = ['en', 'hi'] as const;

test('AC1: the migration creates policy_disclaimers with six draft wordings, each in force from 1970-01-01', async () => {
  const rows = await query("select kind, lang, effective_from, status from policy_disclaimers where effective_from = '1970-01-01T00:00:00Z' order by kind, lang");
  assert.deepEqual(
    rows.map((r) => `${r.kind}/${r.lang}`),
    ['financial/en', 'financial/hi', 'legal/en', 'legal/hi', 'medical/en', 'medical/hi'],
  );
  assert.ok(rows.every((r) => r.status === 'draft'));
});

test('AC1, AC5: every kind and language has a seeded wording at any date; Hindi is Devanagari, unchanged', async () => {
  for (const kind of KINDS) {
    for (const lang of LANGS) {
      const w = await policy.disclaimer(kind, lang, '2026-12-29T10:00:00Z');
      assert.ok(!('error' in w), `${kind}/${lang}`);
      if ('error' in w) continue;
      assert.ok(w.wordingRef.length > 0 && w.heading.length > 0 && w.paragraphs.length >= 1);
      for (const t of [w.heading, ...w.paragraphs]) assert.ok(!/[\r\n\u000b\u000c\u0085\u2028\u2029]/.test(t) && t.trim() !== '');
      if (lang === 'hi') {
        const text = [w.heading, ...w.paragraphs].join(' ');
        assert.match(text, /[\u0900-\u097F]/);
        assert.ok(!/[A-Za-z]/.test(text), 'Hindi wording holds no English word');
      }
    }
  }
});

test('AC2: a later wording is returned from its date; an earlier order keeps the old one', async () => {
  const t0 = (await policy.disclaimer('medical', 'en', '2026-01-01T00:00:00Z')) as { wordingRef: string; heading: string };
  const added = await policy.setDisclaimer('medical', 'en', { heading: 'Medical notice v2', paragraphs: ['New first.', 'New second.'] }, '2027-03-01T00:00:00Z');
  assert.ok('wordingRef' in added);
  const w2 = added as { wordingRef: string };
  assert.notEqual(w2.wordingRef, t0.wordingRef);
  assert.deepEqual(await policy.disclaimer('medical', 'en', '2027-02-28T23:59:59Z'), await policy.disclaimer('medical', 'en', '2026-01-01T00:00:00Z'));
  assert.equal(((await policy.disclaimer('medical', 'en', '2027-02-28T23:59:59Z')) as { wordingRef: string }).wordingRef, t0.wordingRef);
  assert.deepEqual(await policy.disclaimer('medical', 'en', '2027-03-01T00:00:00Z'), {
    wordingRef: w2.wordingRef,
    heading: 'Medical notice v2',
    paragraphs: ['New first.', 'New second.'],
  });
  assert.equal(((await policy.disclaimer('medical', 'en', '2030-01-01T00:00:00Z')) as { wordingRef: string }).wordingRef, w2.wordingRef);
  // another kind and another language are untouched
  assert.notEqual(((await policy.disclaimer('legal', 'en', '2030-01-01T00:00:00Z')) as { heading: string }).heading, 'Medical notice v2');
  assert.notEqual(((await policy.disclaimer('medical', 'hi', '2030-01-01T00:00:00Z')) as { heading: string }).heading, 'Medical notice v2');
});

test('AC3: setDisclaimer refuses empty or line-broken text with the rule broken, and adds nothing', async () => {
  const before = (await query('select count(*)::int as n from policy_disclaimers'))[0].n;
  const bad: [string, { heading: string; paragraphs: string[] }][] = [
    ['empty', { heading: '', paragraphs: ['ok'] }],
    ['empty', { heading: 'ok', paragraphs: [''] }],
    ['empty', { heading: 'ok', paragraphs: [] }],
    ['line-break', { heading: 'a\nb', paragraphs: ['ok'] }],
    ['line-break', { heading: 'ok', paragraphs: ['a\u2028b'] }],
    ['line-break', { heading: 'ok', paragraphs: ['fine', 'a\rb'] }],
  ];
  for (const [rule, text] of bad) {
    const r = await policy.setDisclaimer('legal', 'en', text, '2028-01-01T00:00:00Z');
    assert.deepEqual('rule' in r && [r.error, r.rule], ['invalid-text', rule], JSON.stringify(text));
  }
  assert.equal((await query('select count(*)::int as n from policy_disclaimers'))[0].n, before);
});

test('AC3: no code path, not even raw SQL, updates or deletes a row', async () => {
  await assert.rejects(query("update policy_disclaimers set heading = 'x'"));
  await assert.rejects(query('delete from policy_disclaimers'));
});

test('AC3: the row records when it was added, by the injected clock', async () => {
  const r = (await policy.setDisclaimer('financial', 'hi', { heading: 'सूचना', paragraphs: ['यह एक सूचना है।'] }, '2027-06-01T00:00:00Z')) as { wordingRef: string };
  const rows = await query('select created_at from policy_disclaimers where wording_ref = $1', [r.wordingRef]);
  assert.equal((rows[0].created_at as Date).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.deepEqual(await policy.disclaimer('financial', 'hi', '2027-07-01T00:00:00Z'), { wordingRef: r.wordingRef, heading: 'सूचना', paragraphs: ['यह एक सूचना है।'] });
});

test('AC4: a language with no wording gives no-wording, never another language or empty text', async () => {
  assert.deepEqual(await policy.disclaimer('medical', 'mr' as 'en', '2030-01-01T00:00:00Z'), { error: 'no-wording' });
  assert.deepEqual(await policy.disclaimer('medical', 'en', '1960-01-01T00:00:00Z'), { error: 'no-wording' });
});

test('AC2: an at that is not an ISO date-time is refused, not guessed', async () => {
  await assert.rejects(policy.disclaimer('medical', 'en', 'yesterday'));
});
