import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect, close, query } from '../src/modules/db/index.ts';
import { createAiText, settingsFromEnv, fakeAdapter } from '../src/modules/ai-text/index.ts';
import { createContentPolicy, guardDraftsAtStart, setup, type DraftInForce } from '../src/modules/content-policy/index.ts';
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
const clock = { ms: Date.parse('2027-01-01T00:00:00Z') };
const policy = createContentPolicy({ ai, now: () => clock.ms });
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

test('AC2: a later wording (from the future) is returned from its date; an earlier order keeps the old one', async () => {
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

test('AC2 (m1): no code path, not even raw SQL, updates, deletes or truncates a row (a trigger that a table owner can disable is not covered)', async () => {
  await assert.rejects(query("update policy_disclaimers set heading = 'x'"));
  await assert.rejects(query('delete from policy_disclaimers'));
  await assert.rejects(query('truncate policy_disclaimers'));
  assert.ok(Number((await query('select count(*)::int as n from policy_disclaimers'))[0].n) >= 6);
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

test('AC3 (m1): an at that is not an ISO date-time is refused with an error value, never thrown', async () => {
  for (const at of ['yesterday', '2027-02-29T23:00:00Z', '']) {
    assert.deepEqual(await policy.disclaimer('medical', 'en', at), { error: 'invalid-input', field: 'at' }, at);
  }
});

test('AC4 (m1): every RFC 3339 date-time is accepted, lowercase t and z included', async () => {
  const upper = await policy.disclaimer('medical', 'en', '2026-03-01T00:00:00Z');
  assert.deepEqual(await policy.disclaimer('medical', 'en', '2026-03-01t00:00:00z'), upper);
  assert.deepEqual(await policy.disclaimer('medical', 'en', '2026-03-01t05:30:00+05:30'), upper);
  const r = await policy.setDisclaimer('legal', 'hi', { heading: 'सूचना', paragraphs: ['सूचना।'] }, '2031-01-01t00:00:00z');
  assert.ok('wordingRef' in r);
});

test('AC1 (m1): the module reports every kind and language whose wording in force is still a draft', async () => {
  const at = '2026-12-29T10:00:00Z';
  const drafts = (await policy.draftsInForce(at)) as DraftInForce[];
  const key = (d: { kind: string; lang: string }) => `${d.kind}/${d.lang}`;
  assert.deepEqual(drafts.map(key), ['financial/en', 'financial/hi', 'legal/en', 'legal/hi', 'medical/en', 'medical/hi']);
  for (const d of drafts) assert.equal(d.wordingRef, ((await policy.disclaimer(d.kind, d.lang, at)) as { wordingRef: string }).wordingRef);
  // an approved wording takes a pair off the list
  clock.ms = Date.parse('2027-01-01T00:00:00Z');
  await policy.setDisclaimer('medical', 'hi', { heading: 'चिकित्सा', paragraphs: ['सूचना।'] }, '2027-01-01T00:00:00Z');
  const later = (await policy.draftsInForce('2027-01-02T00:00:00Z')) as DraftInForce[];
  assert.ok(!later.map(key).includes('medical/hi') && later.map(key).includes('medical/en'));
  assert.ok(((await policy.draftsInForce(at)) as DraftInForce[]).map(key).includes('medical/hi'), 'an earlier date still sees the draft');
  assert.deepEqual(await policy.draftsInForce('nonsense'), { error: 'invalid-input', field: 'at' });
});

test('D2: setDisclaimer refuses an effectiveFrom earlier than now, so a past order keeps its wording', async () => {
  const kept = await policy.disclaimer('financial', 'en', '2026-06-01T00:00:00Z');
  clock.ms = Date.parse('2027-05-01T00:00:00Z');
  const before = (await query('select count(*)::int as n from policy_disclaimers'))[0].n;
  for (const from of ['2027-01-01T00:00:00Z', '1970-01-01T00:00:00Z', '2027-04-30T23:59:59Z']) {
    const r = await policy.setDisclaimer('financial', 'en', { heading: 'F2', paragraphs: ['p'] }, from);
    assert.deepEqual(r, { error: 'invalid-input', field: 'effectiveFrom' }, from);
  }
  assert.equal((await query('select count(*)::int as n from policy_disclaimers'))[0].n, before);
  assert.deepEqual(await policy.disclaimer('financial', 'en', '2026-06-01T00:00:00Z'), kept);
  const equal = await policy.setDisclaimer('financial', 'en', { heading: 'F2', paragraphs: ['p'] }, '2027-05-01T00:00:00Z');
  assert.ok('wordingRef' in equal, 'equal to now is allowed');
  const later = await policy.setDisclaimer('financial', 'en', { heading: 'F3', paragraphs: ['p'] }, '2027-06-01T00:00:00Z');
  assert.ok('wordingRef' in later);
  clock.ms = Date.parse('2027-01-01T00:00:00Z');
});

test('AC7 (m1): effectiveFrom is compared as an instant, not as text, whatever its offset', async () => {
  clock.ms = Date.parse('2027-05-01T00:00:00Z');
  const t = { heading: 'T', paragraphs: ['p'] };
  for (const from of ['2027-05-01T05:29:59+05:30', '2027-04-30T19:59:59-04:00', '2027-05-01T05:29:59.999+05:30']) {
    assert.deepEqual(await policy.setDisclaimer('financial', 'en', t, from), { error: 'invalid-input', field: 'effectiveFrom' }, from);
  }
  for (const from of ['2027-05-01T05:30:00+05:30', '2027-04-30T20:00:00-04:00']) {
    assert.ok('wordingRef' in (await policy.setDisclaimer('financial', 'en', t, from)), from);
  }
  clock.ms = Date.parse('2027-01-01T00:00:00Z');
});

test('AC8 (m1): the clock is read once per setDisclaimer, so the check and created_at agree', async () => {
  let reads = 0;
  const base = Date.parse('2032-01-01T00:00:00Z');
  const moving = createContentPolicy({ ai, now: () => base + 10_000 * reads++ });
  const r = (await moving.setDisclaimer('medical', 'en', { heading: 'M', paragraphs: ['p'] }, new Date(base).toISOString())) as { wordingRef: string };
  assert.ok('wordingRef' in r);
  assert.equal(reads, 1);
  const rows = await query('select effective_from, created_at from policy_disclaimers where wording_ref = $1', [r.wordingRef]);
  assert.equal((rows[0].created_at as Date).getTime(), base);
  assert.equal((rows[0].effective_from as Date).getTime(), base);
});

test('map rule 4: now is a number of milliseconds, so created_at is that instant', async () => {
  clock.ms = Date.parse('2030-01-01T00:00:00Z');
  const r = (await policy.setDisclaimer('legal', 'en', { heading: 'L', paragraphs: ['p'] }, '2030-01-02T00:00:00Z')) as { wordingRef: string };
  const rows = await query('select created_at from policy_disclaimers where wording_ref = $1', [r.wordingRef]);
  assert.equal((rows[0].created_at as Date).getTime(), Date.parse('2030-01-01T00:00:00Z'));
  clock.ms = Date.parse('2027-01-01T00:00:00Z');
});

test('an impossible date is refused, not rolled forward', async () => {
  const r = await policy.setDisclaimer('legal', 'en', { heading: 'L', paragraphs: ['p'] }, '2027-02-30T00:00:00Z');
  assert.deepEqual(r, { error: 'invalid-input', field: 'effectiveFrom' });
  assert.deepEqual(await policy.disclaimer('medical', 'en', '2027-02-29T23:00:00Z'), { error: 'invalid-input', field: 'at' });
});

test('AC2 (m2): a leap second is accepted at 23:59:60 UTC in any offset, as the schema checker accepts it, and is the instant after 23:59:59', async () => {
  const at = '2016-12-31T23:59:60Z';
  const next = await policy.disclaimer('medical', 'en', '2017-01-01T00:00:00Z');
  assert.ok(!('error' in next));
  for (const form of [at, '2016-12-31t23:59:60z', '2017-01-01T05:29:60+05:30', '2016-12-31T18:29:60-05:30', '2016-12-31T23:59:60.5Z']) {
    assert.deepEqual(await policy.disclaimer('medical', 'en', form), next, form);
  }
  clock.ms = Date.parse('2027-01-01T00:00:00Z');
  for (const [lang, form, stored] of [
    ['en', '2031-12-31T23:59:60Z', '2032-01-01T00:00:00.000Z'],
    ['hi', '2032-01-01T05:29:60+05:30', '2032-01-01T00:00:00.000Z'],
  ] as const) {
    const r = (await policy.setDisclaimer('financial', lang, { heading: 'F', paragraphs: ['p'] }, form)) as { wordingRef: string };
    assert.ok('wordingRef' in r, form);
    const rows = await query('select effective_from from policy_disclaimers where wording_ref = $1', [r.wordingRef]);
    assert.equal((rows[0].effective_from as Date).toISOString(), stored, form);
  }
  // a second of 60 is a leap second only at the end of a UTC day
  for (const form of ['2016-12-31T23:58:60Z', '2016-12-31T12:00:60Z', '2016-12-31T23:59:61Z', '2016-12-31T23:59:60+05:30']) {
    assert.deepEqual(await policy.disclaimer('medical', 'en', form), { error: 'invalid-input', field: 'at' }, form);
    assert.deepEqual(await policy.setDisclaimer('medical', 'en', { heading: 'M', paragraphs: ['p'] }, form), { error: 'invalid-input', field: 'effectiveFrom' }, form);
  }
});

const BEFORE_APPROVALS = Date.parse('2026-12-29T10:00:00Z');
const named = (message: string) => KINDS.flatMap((k) => LANGS.map((l) => `${k}/${l}`)).filter((pair) => message.includes(pair));

test('AC1, AC6 (m2): guardDraftsAtStart in local mode warns once, naming each draft in force, and does not throw', async () => {
  const drafts = (await policy.draftsInForce(new Date(BEFORE_APPROVALS).toISOString())) as DraftInForce[];
  assert.equal(drafts.length, 6);
  const warnings: string[] = [];
  await guardDraftsAtStart({ mode: 'local', now: () => BEFORE_APPROVALS, warn: (m) => warnings.push(m) });
  assert.equal(warnings.length, 1);
  assert.deepEqual(named(warnings[0]).sort(), drafts.map((d) => `${d.kind}/${d.lang}`).sort());
  for (const d of drafts) assert.ok(warnings[0].includes(d.wordingRef), d.wordingRef);
  assert.match(warnings[0], /draft/i);
});

test('AC1, AC6 (m2): guardDraftsAtStart refuses to start in any mode but local while a draft is in force, naming each draft', async () => {
  const drafts = (await policy.draftsInForce(new Date(BEFORE_APPROVALS).toISOString())) as DraftInForce[];
  for (const mode of ['production', 'staging', '', undefined]) {
    const warnings: string[] = [];
    await assert.rejects(
      guardDraftsAtStart({ mode, now: () => BEFORE_APPROVALS, warn: (m) => warnings.push(m) }),
      (e: Error) => {
        assert.deepEqual(named(e.message).sort(), drafts.map((d) => `${d.kind}/${d.lang}`).sort());
        for (const d of drafts) assert.ok(e.message.includes(d.wordingRef));
        return /draft/i.test(e.message);
      },
      `mode ${JSON.stringify(mode)}`,
    );
    assert.deepEqual(warnings, [], 'a refusal is not also a warning');
  }
});

test('AC1, AC6 (m2): guardDraftsAtStart is silent in every mode once each wording in force is approved, and reads the clock it is given', async () => {
  const after = Date.parse('2040-01-01T00:00:00Z');
  assert.deepEqual(await policy.draftsInForce(new Date(after).toISOString()), []);
  for (const mode of ['local', 'production']) {
    const warnings: string[] = [];
    await assert.doesNotReject(guardDraftsAtStart({ mode, now: () => after, warn: (m) => warnings.push(m) }));
    assert.deepEqual(warnings, [], mode);
  }
  // the same database at an earlier instant still has drafts: the instant is `now()`, not the real clock
  const earlier: string[] = [];
  await guardDraftsAtStart({ mode: 'local', now: () => BEFORE_APPROVALS, warn: (m) => earlier.push(m) });
  assert.equal(earlier.length, 1);
});

test('AC4 (m2): at the exact instant an approved wording takes effect, draftsInForce and disclaimer agree', async () => {
  const T = '1990-01-01T00:00:00Z';
  const wasNow = clock.ms;
  clock.ms = Date.parse(T);
  try {
    assert.ok(((await policy.draftsInForce(T)) as DraftInForce[]).some((d) => d.kind === 'legal' && d.lang === 'en'), 'a draft before the approval');
    const added = (await policy.setDisclaimer('legal', 'en', { heading: 'Approved', paragraphs: ['p'] }, T)) as { wordingRef: string };
    assert.ok('wordingRef' in added);
    const atT = (await policy.draftsInForce(T)) as DraftInForce[];
    assert.ok(!atT.some((d) => d.kind === 'legal' && d.lang === 'en'), 'the approved wording is in force at T, so no draft is');
    assert.equal(((await policy.disclaimer('legal', 'en', T)) as { wordingRef: string }).wordingRef, added.wordingRef);
    for (const kind of KINDS) {
      for (const lang of LANGS) {
        const listed = atT.find((d) => d.kind === kind && d.lang === lang);
        const w = (await policy.disclaimer(kind, lang, T)) as { wordingRef: string };
        if (listed) assert.equal(listed.wordingRef, w.wordingRef, `${kind}/${lang}`);
        else assert.equal(`${kind}/${lang}`, 'legal/en');
      }
    }
    assert.ok(((await policy.draftsInForce('1989-12-31T23:59:59Z')) as DraftInForce[]).some((d) => d.kind === 'legal' && d.lang === 'en'), 'one second earlier it is still a draft');
  } finally {
    clock.ms = wasNow;
  }
});
