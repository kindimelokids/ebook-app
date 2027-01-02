// p6-f02-17, written first: in local mode a complete order goes straight to generation with no price and no payment ("Make my book"),
// refused outside local mode and on the local stand-in text AI; the order's page follows the book to ready or failed. The in-process
// tests run `orders` on a real database, library, catalog and `generation.start` (on a `web` jobs instance), with a fake topic check;
// the page tests run the app as `npm run dev` does, with Chrome. No paid call: every text AI here is a fake.
import { test, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import pg from 'pg';
import { connect, close, query, inTx } from '../src/modules/db/index.ts';
import * as library from '../src/modules/library/index.ts';
import * as validator from '../src/modules/validator/index.ts';
import * as generationModule from '../src/modules/generation/index.ts';
import { createCatalog } from '../src/modules/catalog/index.ts';
import * as jobsModule from '../src/modules/jobs/index.ts';
import { createJobs, type Jobs } from '../src/modules/jobs/index.ts';
import { createOrders, setup as setupOrders, OrderScreen, OrderFormScreen, type OrderView } from '../src/modules/orders/index.ts';
import type { FormState } from '../src/modules/orders/form-model.ts';
import type { TopicCheck } from '../src/modules/content-policy/index.ts';
import { t, type Lang } from '../src/modules/languages/index.ts';
import { makeAi, textAiOf } from '../src/app/ai.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { startApp, type Server } from './helpers/server.ts';
import { launchChrome, type Browser, type Page } from './helpers/chrome.ts';
import { seedOrders, type SeededOrders } from './helpers/rendered.ts';

type Json = Record<string, any>;
const root = fileURLToPath(new URL('..', import.meta.url));

const NOW = Date.UTC(2026, 11, 30, 9, 0, 0);
const USER = 'user-1';
const MINUTE = 60_000;

const form = (o: Partial<FormState> = {}): FormState => ({
  topic: 'Beekeeping for beginners', author: 'Maya Rao', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: null,
  extras: ['tips', 'mcq'], ...o,
});

/** What generation's `start` was asked, and whether it was asked inside a transaction. */
type Start = { spec: generationModule.JobSpec; policy: generationModule.Policy; inTx: boolean };

/** Attempts run in the worker: the web's generation is never asked to make one, so each of these throws. */
const noAttempt = (): never => {
  throw new Error('no attempt runs in this test');
};

let testPg: TestPg;
let jobs: Jobs | null = null;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
});
after(async () => {
  await close();
  await testPg.stop();
});

const savedMode = process.env.APP_MODE;
beforeEach(async () => {
  process.env.APP_MODE = 'local';
  await query('drop schema if exists pgboss cascade');
  await query('drop schema public cascade');
  await query('create schema public');
  await createCatalog({ now: () => NOW }).seedLocal();
  await validator.setup();
  await library.setup();
  await generationModule.setup();
  await setupOrders();
});
afterEach(async () => {
  if (savedMode === undefined) delete process.env.APP_MODE;
  else process.env.APP_MODE = savedMode;
  await jobs?.stop();
  jobs = null;
});

/**
 * `orders` as the web builds it in local mode: the real catalog, library and `generation` (on a `web` jobs instance), a topic check that
 * answers `check` and counts its calls, and the text AI `textAi`. `start` wraps generation's own, or replaces it; `catalog` replaces the
 * real one.
 */
async function world(o: { textAi?: 'live' | 'stand-in'; check?: (topic: string) => TopicCheck; checkTakes?: number; start?: (real: generationModule.Generation['start']) => generationModule.Generation['start']; catalog?: Parameters<typeof createOrders>[0]['catalog'] } = {}) {
  jobs = createJobs({ now: () => NOW, role: 'web' });
  const real = await generationModule.createGeneration({
    now: () => NOW,
    jobs,
    writer: { outline: noAttempt, writePart: noAttempt },
    images: { styleGuide: noAttempt, make: noAttempt },
    layout: { imagePlaces: noAttempt },
    render: noAttempt,
    validator: { judge: noAttempt },
    freeChecks: noAttempt,
  });
  await jobs.start();
  const starts: Start[] = [];
  const inner = o.start ? o.start(real.start) : real.start;
  const generation = {
    status: real.status,
    start: async (spec: generationModule.JobSpec, policy: generationModule.Policy) => {
      starts.push({ spec, policy, inTx: inTx() });
      return inner(spec, policy);
    },
  };
  const checks: string[] = [];
  const contentPolicy = {
    checkTopic: async (topic: string) => {
      checks.push(topic);
      if (o.checkTakes) await new Promise((r) => setTimeout(r, o.checkTakes));
      return (o.check ?? (() => ({ refused: false })))(topic);
    },
  };
  const orders = createOrders({ now: () => NOW, catalog: o.catalog ?? createCatalog({ now: () => NOW }), accounts: {}, contentPolicy, library, generation, textAi: o.textAi ?? 'live' });
  return { orders, starts, checks, generation };
}

const count = async (table: string, where = 'true', args: unknown[] = []) => Number((await query(`select count(*)::int as n from ${table} where ${where}`, args))[0].n);
const entries = async () => Number((await query(`select count(*)::int as n from pgboss.job where name = 'generation.attempts'`))[0].n);
const rowOf = async (orderId: string) => (await query('select * from orders_orders where order_id = $1', [orderId]))[0] as Json;

/** Nothing of a made book anywhere: the order still open, no book, no job, no queue entry, `start` never asked. */
async function nothingMade(orderId: string | null, starts: Start[]) {
  if (orderId !== null) assert.equal((await rowOf(orderId)).state, 'open', 'the order was accepted');
  assert.equal(await count('library_books'), 0, 'a book was made');
  assert.equal(await count('generation_jobs'), 0, 'a job was recorded');
  assert.equal(await entries(), 0, 'an attempt was enqueued');
  assert.deepEqual(starts, [], 'generation.start was called');
}

// ---- AC1 ------------------------------------------------------------------------------------------------------------------------

test('AC1: a complete, checked order is accepted as made locally and not paid, its book made and generation started, in one db.tx', async () => {
  const w = await world();
  const drafted = await w.orders.draft(form(), { userId: USER });
  assert.ok(!('refused' in drafted), JSON.stringify(drafted));
  const { orderId } = drafted as { orderId: string };

  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { orderId });

  const row = await rowOf(orderId);
  assert.equal(row.state, 'accepted');
  assert.equal(row.made_locally, true);
  assert.equal(Number(row.accepted_at), NOW);
  assert.equal(await count('library_books', 'book_id = $1 and user_id = $2', [row.book_id, USER]), 1, 'the book is the order\'s, made for its user');
  assert.equal(await count('generation_jobs', 'job_id::text = $1 and book_id = $2', [row.job_id, row.book_id]), 1, 'the job is the order\'s, for its book');
  assert.equal(await entries(), 1);

  assert.equal(w.starts.length, 1);
  const [{ spec, policy, inTx: inside }] = w.starts;
  assert.equal(inside, true, 'generation.start ran outside the db.tx');
  assert.deepEqual(policy, { maxAttempts: 1, lateAt: new Date(NOW + 30 * MINUTE), endAt: new Date(NOW + 24 * 60 * MINUTE) });
  assert.deepEqual(
    { owner: spec.owner, ownerRef: spec.ownerRef, userId: spec.userId, bookId: spec.bookId, imageCount: spec.imageCount, chapterCap: spec.chapterCap, author: spec.author },
    { owner: 'orders', ownerRef: orderId, userId: USER, bookId: row.book_id, imageCount: 5, chapterCap: 7, author: 'Maya Rao' },
    'T and K are the Basic tier\'s, from catalog',
  );
  assert.deepEqual(spec.profile, {
    type: 'course-workbook',
    language: { code: 'en', script: 'Latn', direction: 'ltr' },
    pagesOrdered: 30,
    tier: 'basic',
    readerLevel: 'adult',
    extrasOrdered: { tips: true, worksheet: false, mcqs: true, qna: false, checklist: false },
    topic: 'Beekeeping for beginners',
    orderedAt: new Date(NOW).toISOString(),
    sensitiveTick: false,
    confirmedNotSensitive: false,
    topicCheckKinds: [],
  });
  const [book] = await query('select profile from library_books where book_id = $1', [row.book_id]);
  assert.deepEqual(book.profile, spec.profile, 'the book is made with the same profile');
});

test('AC1: the Premium tier gives its own T and K; a chosen reader level and every extra are kept in the profile', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form({ tier: 'premium', pages: '120', level: 'teen', extras: ['mcq', 'qna', 'checklist', 'tips', 'worksheets'] }), { userId: USER })) as { orderId: string };
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { orderId });
  const [{ spec }] = w.starts;
  assert.equal(spec.imageCount, 10);
  assert.equal(spec.chapterCap, 45);
  assert.equal(spec.profile.readerLevel, 'teen');
  assert.equal(spec.profile.pagesOrdered, 120);
  assert.deepEqual(spec.profile.extrasOrdered, { tips: true, worksheet: true, mcqs: true, qna: true, checklist: true });
});

test('AC1: asking again for the same order starts nothing more, and answers the same order', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { orderId });
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { orderId });
  const both = await Promise.all([w.orders.makeLocally(orderId, { userId: USER }), w.orders.makeLocally(orderId, { userId: USER })]);
  assert.deepEqual(both, [{ orderId }, { orderId }]);
  assert.equal(w.starts.length, 1, 'started more than once');
  assert.equal(await count('library_books'), 1);
  assert.equal(await count('generation_jobs'), 1);
  assert.equal(await entries(), 1);
});

test('AC1: two asks at once for a fresh order start it once', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  const both = await Promise.all([w.orders.makeLocally(orderId, { userId: USER }), w.orders.makeLocally(orderId, { userId: USER })]);
  assert.deepEqual(both, [{ orderId }, { orderId }]);
  assert.equal(await count('library_books'), 1);
  assert.equal(await count('generation_jobs'), 1);
  assert.equal(await entries(), 1);
});

test('AC1: all or nothing: a start that fails leaves the order open, with no book, no job and no entry', async () => {
  const w = await world({
    start: (real) => async (spec, policy) => {
      await real(spec, policy);
      throw new Error('the start failed after it recorded the job');
    },
  });
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  await assert.rejects(w.orders.makeLocally(orderId, { userId: USER }), /start failed/);
  assert.equal((await rowOf(orderId)).state, 'open');
  assert.equal(await count('library_books'), 0);
  assert.equal(await count('generation_jobs'), 0);
  assert.equal(await entries(), 0);
});

test('AC1: a draft p6-f02-16 refused and kept starts nothing and answers that refusal, from the kept outcome', async () => {
  const cases: [string, Partial<FormState>, (topic: string) => TopicCheck, Json][] = [
    ['a refused topic', {}, () => ({ refused: true, category: 'weapons', reason: 'We do not make books on weapons.' }), { refused: 'topic', category: 'weapons', reason: 'We do not make books on weapons.' }],
    ['a sensitive kind', {}, () => ({ refused: false, kind: 'medical' }), { refused: 'not-offered-yet', problems: [{ field: 'topic', reason: 'not-offered-yet' }] }],
    ['a ticked box', { sensitive: true }, () => ({ refused: false }), { refused: 'not-offered-yet', problems: [{ field: 'sensitive', reason: 'not-offered-yet' }] }],
    ['another type', { type: 'howto' }, () => ({ refused: false }), { refused: 'not-offered-yet', problems: [{ field: 'type', reason: 'not-offered-yet' }] }],
    ['another language', { language: 'hi' }, () => ({ refused: false }), { refused: 'not-offered-yet', problems: [{ field: 'language', reason: 'not-offered-yet' }] }],
    ['a check that could not run', {}, () => ({ unavailable: true }), { refused: 'check-unavailable' }],
  ];
  for (const [what, change, check, refusal] of cases) {
    await query('truncate orders_orders');
    const w = await world({ check });
    const drafted = (await w.orders.draft(form(change), { userId: USER })) as Json;
    assert.equal(drafted.refused, refusal.refused, `${what}: the draft was not refused as expected`);
    const checksBefore = w.checks.length;
    assert.deepEqual(await w.orders.makeLocally(drafted.orderId, { userId: USER }), { ...refusal, orderId: drafted.orderId }, what);
    if (refusal.refused !== 'check-unavailable') assert.equal(w.checks.length, checksBefore, `${what}: the kept outcome was not used`);
    await nothingMade(drafted.orderId, w.starts);
    await jobs?.stop();
    jobs = null;
  }
});

test('AC1: a crafted request is refused too: orders reads the order as kept, whatever was sent to the form', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  // A row changed behind the form's back (a crafted write): another type and a ticked box, with the clear outcome still kept.
  await query(`update orders_orders set form = form || '{"type": "reference", "sensitive": true}'::jsonb where order_id = $1`, [orderId]);
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), {
    refused: 'not-offered-yet',
    problems: [{ field: 'sensitive', reason: 'not-offered-yet' }, { field: 'type', reason: 'not-offered-yet' }],
    orderId,
  });
  await nothingMade(orderId, w.starts);
});

test('AC1: a draft saved before the author name was asked reads as blank: the author field is named and nothing starts, no error', async () => {
  const w = await world();
  const { author: _author, ...older } = form();
  await query(
    `insert into orders_orders (order_id, user_id, form, topic_check, checked_topic, checked_language, created_at, updated_at)
     values ('old-order', $1, $2::jsonb, '{"refused": false}'::jsonb, $3, 'en', $4, $4)`,
    [USER, JSON.stringify(older), older.topic, NOW],
  );
  assert.deepEqual(await w.orders.makeLocally('old-order', { userId: USER }), { refused: 'incomplete', problems: [{ field: 'author', reason: 'missing' }], orderId: 'old-order' });
  await query(`update orders_orders set form = form || '{"author": "   "}'::jsonb where order_id = 'old-order'`);
  assert.deepEqual(await w.orders.makeLocally('old-order', { userId: USER }), { refused: 'incomplete', problems: [{ field: 'author', reason: 'missing' }], orderId: 'old-order' });
  await nothingMade('old-order', w.starts);
});

test('AC1: an incomplete draft, another user\'s order and an unknown one start nothing', async () => {
  const w = await world();
  const incomplete = (await w.orders.draft(form({ pages: '' }), { userId: USER })) as Json;
  assert.equal(incomplete.refused, 'incomplete');
  assert.deepEqual(await w.orders.makeLocally(incomplete.orderId, { userId: USER }), { refused: 'incomplete', problems: [{ field: 'pages', reason: 'missing' }], orderId: incomplete.orderId });
  const { orderId } = (await w.orders.draft(form(), { userId: 'someone-else' })) as { orderId: string };
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { refused: 'not-found' });
  assert.deepEqual(await w.orders.makeLocally('no-such-order', { userId: USER }), { refused: 'not-found' });
  assert.equal((await rowOf(orderId)).state, 'open');
  assert.equal(await count('library_books'), 0);
  assert.deepEqual(w.starts, []);
});

test('AC1: an accepted order is no open order: draft cannot change it, and draftOf no longer finds it', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  await w.orders.makeLocally(orderId, { userId: USER });
  assert.deepEqual(await w.orders.draft(form({ topic: 'Something else' }), { userId: USER, orderId }), { refused: 'not-found' });
  assert.equal(await w.orders.draftOf(orderId, { userId: USER }), null);
  assert.equal((await rowOf(orderId)).form.topic, 'Beekeeping for beginners');
});

// ---- AC2 ------------------------------------------------------------------------------------------------------------------------

test('AC2: in any mode but local (production, empty, unset) orders refuses to make a book and records nothing', async () => {
  for (const mode of ['production', '', undefined]) {
    process.env.APP_MODE = 'local';
    await query('truncate orders_orders');
    const w = await world();
    const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
    const checks = w.checks.length;
    const before = await rowOf(orderId);
    if (mode === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = mode;
    assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { refused: 'not-local' }, String(mode));
    assert.deepEqual(await rowOf(orderId), before, `${mode}: the order changed`);
    assert.equal(w.checks.length, checks, `${mode}: a check was run`);
    await nothingMade(orderId, w.starts);
    await jobs?.stop();
    jobs = null;
  }
});

test('AC2: on the local stand-in text AI, orders refuses to make a book and records nothing', async () => {
  const w = await world({ textAi: 'stand-in' });
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  const before = await rowOf(orderId);
  assert.deepEqual(await w.orders.makeLocally(orderId, { userId: USER }), { refused: 'stand-in-ai' });
  assert.deepEqual(await rowOf(orderId), before);
  await nothingMade(orderId, w.starts);
});

test('AC2: built with no text AI named, orders takes it for the stand-in and makes nothing', async () => {
  const orders = createOrders({ now: () => NOW, catalog: createCatalog({ now: () => NOW }), accounts: {} });
  const { orderId } = (await orders.draft(form(), { userId: USER })) as { orderId: string };
  assert.deepEqual(await orders.makeLocally(orderId, { userId: USER }), { refused: 'stand-in-ai' });
  assert.equal((await rowOf(orderId)).state, 'open');
});

test('AC2: the stand-in rule is makeAi\'s own: the fake in local mode unless AI_LIVE=on, the provider otherwise', async () => {
  const KEY = 'sk-test-not-a-real-key';
  for (const [env, want] of [
    [{ APP_MODE: 'local', DEEPSEEK_API_KEY: KEY }, 'stand-in'],
    [{ APP_MODE: 'local', AI_LIVE: 'off', DEEPSEEK_API_KEY: KEY }, 'stand-in'],
    [{ APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY }, 'live'],
    [{ APP_MODE: 'production', DEEPSEEK_API_KEY: KEY }, 'live'],
  ] as const) {
    assert.equal(textAiOf(env), want, JSON.stringify(env));
    const asked: string[] = [];
    const fetch = (async (input: unknown) => {
      asked.push(String(input));
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"category":"none","kind":"none"}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    }) as typeof globalThis.fetch;
    const topicCheck = {
      purpose: 'topic-check' as const,
      tier: 'basic' as const,
      prompt: '- hate: x\n<topic>\n"fine"\n</topic>',
      schema: { type: 'object', properties: { category: { type: 'string' }, kind: { type: 'string' } }, required: ['category', 'kind'], additionalProperties: false },
      costRef: { orderRef: 'o1' },
    };
    await makeAi(env, { fetch, record: async () => {} }).complete(topicCheck);
    assert.equal(asked.length > 0, want === 'live', `makeAi and textAiOf disagree for ${JSON.stringify(env)}`);
  }
});

test('AC2: an outcome the stand-in computed is checked again by the live AI before the book is started', async () => {
  // The topic was checked on the stand-in ({refused: false}); then the owner set AI_LIVE=on.
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  assert.equal((await rowOf(orderId)).checked_by, 'stand-in');
  await jobs?.stop();
  jobs = null;

  const live = await world({ textAi: 'live', check: () => ({ refused: true, category: 'weapons', reason: 'We do not make books on weapons.' }) });
  assert.deepEqual(await live.orders.makeLocally(orderId, { userId: USER }), { refused: 'topic', category: 'weapons', reason: 'We do not make books on weapons.', orderId });
  assert.deepEqual(live.checks, ['Beekeeping for beginners'], 'the kept stand-in outcome was used with no new check');
  const row = await rowOf(orderId);
  assert.equal(row.checked_by, 'live');
  assert.deepEqual(row.topic_check, { refused: true, category: 'weapons', reason: 'We do not make books on weapons.' });
  await nothingMade(orderId, live.starts);
});

test('AC2: a stand-in outcome that the live AI clears starts the book, checked once', async () => {
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  await jobs?.stop();
  jobs = null;
  const live = await world({ textAi: 'live' });
  assert.deepEqual(await live.orders.makeLocally(orderId, { userId: USER }), { orderId });
  assert.deepEqual(live.checks, ['Beekeeping for beginners']);
  assert.equal(live.starts.length, 1);
  assert.equal((await rowOf(orderId)).state, 'accepted');
});

test('AC2: an outcome kept by a draft from before this card (no AI named) is checked again; a live one is not', async () => {
  const live = await world({ textAi: 'live' });
  const { orderId } = (await live.orders.draft(form(), { userId: USER })) as { orderId: string };
  assert.deepEqual(live.checks, ['Beekeeping for beginners']);
  await query('update orders_orders set checked_by = null where order_id = $1', [orderId]);
  assert.deepEqual(await live.orders.makeLocally(orderId, { userId: USER }), { orderId });
  assert.equal(live.checks.length, 2, 'an outcome of unknown origin was used unchecked');

  await query('truncate orders_orders');
  const again = (await live.orders.draft(form({ topic: 'Growing tomatoes' }), { userId: USER })) as { orderId: string };
  await live.orders.makeLocally(again.orderId, { userId: USER });
  assert.equal(live.checks.length, 3, 'a live outcome was checked again');
});

test('AC2: a draft on the live AI checks again a topic the stand-in cleared', async () => {
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  await jobs?.stop();
  jobs = null;
  const live = await world({ textAi: 'live', check: () => ({ refused: false, kind: 'legal' }) });
  assert.deepEqual(await live.orders.draft(form(), { userId: USER, orderId }), { refused: 'not-offered-yet', problems: [{ field: 'topic', reason: 'not-offered-yet' }], orderId });
  assert.deepEqual(live.checks, ['Beekeeping for beginners']);
});

// ---- AC3, AC4: the order as its page reads it -------------------------------------------------------------------------------------

test('AC3: order(orderId) answers an accepted order with its job\'s status; an open or unknown order is null', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  assert.equal(await w.orders.order(orderId, { userId: USER }), null, 'an open order has no view');
  assert.equal(await w.orders.order('no-such-order', { userId: USER }), null);
  await w.orders.makeLocally(orderId, { userId: USER });
  const row = await rowOf(orderId);
  const view = (await w.orders.order(orderId, { userId: USER })) as OrderView;
  assert.equal(view.orderId, orderId);
  assert.equal(view.userId, USER);
  assert.equal(view.state, 'accepted');
  assert.equal(view.topic, 'Beekeeping for beginners');
  assert.equal(view.madeLocally, true);
  assert.equal(view.acceptedAt, NOW);
  assert.equal(view.bookId, row.book_id);
  assert.equal(view.jobId, row.job_id);
  assert.deepEqual(view.progress, await w.generation.status(row.job_id));
  assert.equal(view.progress?.state, 'running');

  await query(`update generation_jobs set state = 'succeeded', version_id = 'v-1', finished_at = now() where job_id::text = $1`, [row.job_id]);
  assert.equal(((await w.orders.order(orderId, { userId: USER })) as OrderView).state, 'delivered');
  await query(`update generation_jobs set state = 'ended', version_id = null, ended_reason = 'attempts-failed' where job_id::text = $1`, [row.job_id]);
  assert.equal(((await w.orders.order(orderId, { userId: USER })) as OrderView).state, 'failed');
});

// ---- AC3, AC5: the order's screen, drawn here in English and Hindi ----------------------------------------------------------------

const status = (o: Json): generationModule.JobStatus =>
  ({ state: 'running', attempt: 1, maxAttempts: 1, stage: 'chapters', chapters: { done: 3, total: 8 }, images: { done: 2, total: 5 }, late: false, ...o }) as generationModule.JobStatus;
const viewOf = (progress: generationModule.JobStatus, o: Json = {}): OrderView =>
  ({
    orderId: 'order-1', userId: USER, topic: 'Beekeeping for beginners', madeLocally: true, acceptedAt: NOW, bookId: 'book-1', jobId: 'job-1',
    state: progress.state === 'running' ? 'accepted' : progress.state === 'succeeded' ? 'delivered' : 'failed', progress, ...o,
  }) as OrderView;
const screen = (view: OrderView, lang: Lang = 'en') => renderToStaticMarkup(createElement(OrderScreen, { lang, view }));
/** The order's own part of the page: the app's frame around it (its nav links to /new) is not the order's. */
const sectionOf = (html: string) => /<section[^>]*data-order[\s\S]*<\/section>/.exec(html)?.[0] ?? '';
const textOf = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('AC3: a running order shows each stage marked, with the counts status gives ("3 of 8", "2 of 5"), and no control', () => {
  for (const lang of ['en', 'hi'] as const) {
    const html = screen(viewOf(status({})), lang);
    const marks = [...html.matchAll(/data-stage="(\w+)" data-mark="(\w+)"/g)].map((m) => `${m[1]}:${m[2]}`);
    assert.deepEqual(marks, ['contents:done', 'chapters:now', 'images:next', 'checking:next', 'files:next', 'ready:next'], lang);
    const text = textOf(html);
    assert.ok(text.includes(t('order.count', lang, { done: 3, total: 8 })), `${lang}: ${text}`);
    assert.ok(text.includes(t('order.count', lang, { done: 2, total: 5 })), `${lang}: ${text}`);
    for (const stage of ['contents', 'chapters', 'images', 'checking', 'files', 'ready'] as const) assert.ok(text.includes(t(`order.stage.${stage}`, lang)), `${lang}: ${stage}`);
    assert.doesNotMatch(sectionOf(html), /<button|<form|href=/, 'a control on the page of an order being made');
    assert.doesNotMatch(html, /data-notice="book-(ready|failed)"/);
  }
});

test('AC3: a count is shown once its total is known: before the outline the stages show no "0 of 0"', () => {
  const html = screen(viewOf(status({ stage: 'contents', chapters: { done: 0, total: 0 }, images: { done: 0, total: 0 } })));
  assert.doesNotMatch(textOf(html), /0 of 0/);
  assert.match(html, /data-stage="contents" data-mark="now"/);
});

test('AC3: a succeeded order says the book is ready and links to its version\'s PDF', () => {
  for (const lang of ['en', 'hi'] as const) {
    const view = viewOf(status({ state: 'succeeded', stage: 'ready', versionId: 'v-42' }));
    const html = screen(view, lang);
    assert.match(html, /data-notice="book-ready"/);
    assert.ok(textOf(html).includes(t('order.ready.title', lang)));
    // p6-f08-04.m1: the link goes to the book's page, whose button gets the PDF's 15-minute link; milestone A's local route is gone.
    assert.match(html, new RegExp(`<a[^>]*href="/library/books/${view.bookId}"`));
    assert.doesNotMatch(html, /screen\.pdf/);
    assert.doesNotMatch(html, /data-stages/);
  }
});

test('AC3: an ended order says the book could not be made, the stage, the check and the part, and offers no retry', () => {
  const failure = { stage: 'checking', kind: 'check', check: 'judge', partRef: { kind: 'chapter', chapter: 2 }, reason: 'the AI judge failed chapter 3: too hard' };
  for (const lang of ['en', 'hi'] as const) {
    const html = screen(viewOf(status({ state: 'ended', stage: 'checking', endedReason: 'attempts-failed', failure })), lang);
    const text = textOf(html);
    assert.match(html, /data-notice="book-failed"/);
    assert.ok(text.includes(t('order.failed.title', lang)), text);
    assert.ok(text.includes(t('order.failed.stage', lang, { stage: t('order.stage.checking', lang) })), text);
    assert.ok(text.includes(t('order.failed.check', lang, { check: t('order.check.judge', lang) })), text);
    assert.ok(text.includes(t('order.failed.part', lang, { part: t('order.part.chapter', lang, { n: 3 }) })), text);
    assert.doesNotMatch(text, /too hard/, 'the model\'s own words are not shown');
    assert.ok(sectionOf(html), 'no order section');
    assert.doesNotMatch(sectionOf(html), /<button|<form|href=/, 'a retry is offered');
  }
});

test('AC3: each kind of failure is told in plain words, the back cover and a sensitive topic included', () => {
  const told = (failure: Json, lang: Lang = 'en') => textOf(screen(viewOf(status({ state: 'ended', stage: failure.stage, endedReason: 'attempts-failed', failure })), lang));
  for (const kind of ['writer', 'picture', 'page-fit', 'check', 'crash', 'save'] as const) {
    for (const lang of ['en', 'hi'] as const) {
      const text = told({ stage: 'chapters', kind, reason: 'x' }, lang);
      assert.ok(text.includes(t(`order.failed.kind.${kind}`, lang)), `${kind} ${lang}: ${text}`);
    }
  }
  assert.ok(told({ stage: 'contents', kind: 'writer', partRef: { kind: 'back-cover' }, reason: 'x' }).includes(t('order.failed.part', 'en', { part: t('order.part.backCover', 'en') })));
  assert.ok(told({ stage: 'checking', kind: 'check', check: 'sensitive', partRef: { kind: 'chapter', chapter: 0 }, reason: 'x' }).includes(t('order.check.sensitive', 'en')));
  for (const check of ['schema', 'page-count', 'overflow', 'image-missing', 'some-new-check'] as const) {
    assert.ok(told({ stage: 'checking', kind: 'check', check, partRef: 'book', reason: 'x' }).includes(t('order.failed.check', 'en', { check: t(check === 'some-new-check' ? 'order.check.other' : `order.check.${check}`, 'en') })), check);
  }
});

// ---- AC2 on the form: "Make my book" where the price step will be -------------------------------------------------------------------

test('AC2: the form offers "Make my book" only when the page gives it the action: outside local mode no page does', () => {
  const page = (makeBook?: unknown) => renderToStaticMarkup(createElement(OrderFormScreen, { lang: 'en', tiers: { basic: 50 }, makeBook } as never));
  // Before the user goes on, no form shows it; the page decides whether the form may show it at all.
  assert.doesNotMatch(page(async () => ({ orderId: 'x' })), /data-make-book/);
  const source = readFileSync(join(root, 'src/app/new/page.tsx'), 'utf8');
  assert.match(source, /makeBook=\{process\.env\.APP_MODE === 'local' \? makeBook : undefined\}/, 'the new-book page passes the action in local mode only');
});

test('AC5: the web enqueues through a web jobs instance built by src/app\'s glue, never in src/instrumentation.ts', () => {
  const glue = readFileSync(join(root, 'src/app/composition.ts'), 'utf8');
  assert.match(glue, /createJobs\(\{[^}]*role: 'web'/);
  const instrumentation = readFileSync(join(root, 'src/instrumentation.ts'), 'utf8');
  assert.doesNotMatch(instrumentation, /createJobs|modules\/jobs/);
});

// ---- The web's own composition, end to end with a worker, on fakes ------------------------------------------------------------------

test('AC1, AC5: the web\'s composition with AI_LIVE=on takes the order to a kept book in a worker on fakes, and its page reads ready', { timeout: 240_000 }, async () => {
  // This test boots its own database: the worker entry connects `db` itself.
  await close();
  const db = await startTestPg();
  const blobDir = mkdtempSync(join(tmpdir(), 'ebook-local-make-blobs-'));
  const fonts = mkdtempSync(join(tmpdir(), 'ebook-local-make-fonts-'));
  writeFileSync(join(fonts, 'Charter.ttc'), '');
  writeFileSync(join(fonts, 'Avenir Next.ttc'), '');
  const { startWorker } = await import('../src/worker/index.ts');
  const { STUB_TYPST, stubTypstSha256 } = await import('./helpers/worker-stub-entry.ts');
  const { composeFor } = await import('../src/app/composition.ts');
  const ai = fakeProvider();
  const env = {
    APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: 'sk-test-not-a-real-key', DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir,
    RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: fonts,
  };
  const render = async (content: Json) => ({ bytes: new TextEncoder().encode('%PDF-1.7 fake'), pages: content.profile.pagesOrdered, overflows: [] });
  const worker = await startWorker(env, { fetch: ai.fetch, engineSha256: stubTypstSha256(), render });
  let web: Awaited<ReturnType<typeof composeFor>> | null = null;
  try {
    web = await composeFor(env, { fetch: ai.fetch });
    // Every extra, as the fake writer's sample chapter holds them all
    const drafted = (await web.orders.draft(form({ pages: '24', extras: ['mcq', 'qna', 'checklist', 'tips', 'worksheets'] }), { userId: USER })) as Json;
    assert.ok(!('refused' in drafted), JSON.stringify(drafted));
    assert.ok(ai.prompts.some((p) => p.startsWith('You check the topic of a book')), 'the topic was not checked by the live (fake) AI');
    assert.deepEqual(await web.orders.makeLocally(drafted.orderId, { userId: USER }), { orderId: drafted.orderId });
    const until = Date.now() + 180_000;
    let view = (await web.orders.order(drafted.orderId, { userId: USER })) as OrderView;
    while (view.progress?.state === 'running' && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 300));
      view = (await web.orders.order(drafted.orderId, { userId: USER })) as OrderView;
    }
    assert.equal(view.state, 'delivered', JSON.stringify(view.progress));
    const kept = await library.version(view.progress?.versionId ?? '');
    assert.equal(kept?.bookId, view.bookId);
    assert.equal(kept?.content.cover.author, 'Maya Rao');
    assert.equal(kept?.content.profile.topic, 'Beekeeping for beginners');
    // p6-f08-04.m1: the ready order links to its book's page, whose button gets the PDF's 15-minute link.
    assert.match(screen(view), new RegExp(`href="/library/books/${view.bookId}"`));
  } finally {
    await web?.stop();
    await worker.stop();
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
    rmSync(fonts, { recursive: true, force: true });
    connect(testPg.url);
  }
});

/** A text-AI provider on fakes (test/worker-entry.test.ts's, with the topic check): it clears every topic; the writer and the judge answer a 2-chapter course book. */
function fakeProvider() {
  const prompts: string[] = [];
  const fetch = (async (_url: unknown, init: { body: string }) => {
    const prompt = String(JSON.parse(init.body).messages.at(-1).content);
    prompts.push(prompt);
    const { outlineAnswer, chapterAnswer, backCoverAnswer } = courseBook;
    const chapter = /Write chapter (\d+)/.exec(prompt);
    const answer = prompt.startsWith('You check the topic of a book')
      ? { category: 'none', kind: 'none' }
      : prompt.includes('You judge one chapter')
        ? { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5, kinds: [], reason: 'fake: no problem found' }
        : prompt.includes('You plan a course book')
          ? outlineAnswer('en', 2)
          : chapter
            ? chapterAnswer('en', Number(chapter[1]) - 1)
            : backCoverAnswer('en');
    const json = JSON.stringify(answer);
    return new Response(JSON.stringify({ choices: [{ message: { content: json, tool_calls: [{ type: 'function', function: { name: 'answer', arguments: json } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, prompts };
}
const courseBook = await import('./helpers/course-book.ts');

// ---- The pages, in the app as `npm run dev` runs it ---------------------------------------------------------------------------------

let app: Server | null = null;
let chrome: Browser | null = null;
let seeded: SeededOrders;
/** One app and one Chrome for the page tests, started by the first of them. */
async function theApp(): Promise<{ app: Server; chrome: Browser }> {
  if (!app) {
    app = await startApp();
    seeded = await seedOrders(app.pgPort);
  }
  chrome ??= await launchChrome();
  return { app, chrome };
}
after(async () => {
  await chrome?.close();
  await app?.stop();
});

const rowsIn = async (pgPort: number, sql: string, args: unknown[] = []): Promise<Json[]> => {
  const c = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${pgPort}/ebook` });
  await c.connect();
  try {
    return (await c.query(sql, args)).rows;
  } finally {
    await c.end();
  }
};
const exists = (page: Page, sel: string) => page.eval<boolean>(`Boolean(document.querySelector(${JSON.stringify(sel)}))`);
const textIn = (page: Page, sel: string) => page.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`);
const click = (page: Page, sel: string) => page.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
const typeIn = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)});
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const choose = (page: Page, sel: string, value: string) =>
  page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
const go = (page: Page, step: string) =>
  page.eval(`document.querySelector('[data-go="${step}"]').click()`).then(() =>
    page.waitFor(`document.querySelector('[data-step="${step}"]') && !document.querySelector('[data-step="${step}"]').hidden`),
  );
async function open(path: string, o: { acceptLanguage?: string; width?: number } = {}): Promise<Page> {
  const { app, chrome } = await theApp();
  const page = await chrome.page({ width: o.width ?? 1280, acceptLanguage: o.acceptLanguage ?? 'en' });
  await page.open(`${app.url}${path}`);
  await page.waitFor(`document.readyState === 'complete'`);
  return page;
}

test('AC1, AC2: on the local app "Make my book" is offered where the price will be; on the stand-in AI it starts nothing and says to set AI_LIVE=on', { timeout: 240_000 }, async () => {
  const page = await open('/new');
  await page.waitFor(`document.querySelector('form[data-ready]') && Object.keys(document.forms[0]).some((k) => k.startsWith('__reactFiber'))`);
  await typeIn(page, 'textarea[name=topic]', 'Beekeeping for beginners');
  await typeIn(page, 'input[name=author]', 'Maya Rao');
  await go(page, 'shape');
  await click(page, 'input[name=type][value=course]');
  await choose(page, 'select[name=language]', 'en');
  await click(page, 'input[name=tier][value=basic]');
  await typeIn(page, 'input[name=pages]', '30');
  await go(page, 'extras');
  assert.equal(await exists(page, '[data-make-book]'), false, 'offered before the order went on');
  await click(page, '[data-go-on]');
  await page.waitFor(`document.querySelector('form[data-order-id]')`, 30_000);
  assert.equal(await exists(page, '[data-make-book]'), true, 'no "Make my book" once the order went on');
  assert.equal((await textIn(page, '[data-make-book]')).trim(), t('form.make.button', 'en'));
  const orderId = await page.eval<string>(`document.querySelector('form[data-order-id]').dataset.orderId`);

  await click(page, '[data-make-book]');
  await page.waitFor(`document.querySelector('[data-notice=stand-in-ai]')`, 30_000);
  const notice = await textIn(page, '[data-notice=stand-in-ai]');
  assert.match(notice, /AI_LIVE=on/);
  assert.match(notice, /DeepSeek/);
  assert.match(notice, /\.env\.local/);
  const { app } = await theApp();
  assert.deepEqual(await rowsIn(app.pgPort, 'select state, book_id, job_id from orders_orders where order_id = $1', [orderId]), [{ state: 'open', book_id: null, job_id: null }]);
  assert.equal((await rowsIn(app.pgPort, 'select count(*)::int as n from library_books'))[0].n, 0);
  assert.equal((await rowsIn(app.pgPort, 'select count(*)::int as n from generation_jobs where owner_ref = $1', [orderId]))[0].n, 0);
});

test('AC3: the order\'s page shows the stage and counts while it runs, and the change without a reload', { timeout: 180_000 }, async () => {
  const page = await open(`/orders/${seeded?.running ?? (await theApp(), seeded.running)}`);
  await page.waitFor(`document.querySelector('[data-stages]')`);
  const counts = await page.eval<string>(`document.querySelector('[data-stages]').innerText`);
  assert.ok(counts.includes(t('order.count', 'en', { done: 3, total: 8 })), counts);
  await page.eval('window.__notReloaded = true');
  const { app } = await theApp();
  await rowsIn(app.pgPort, `update generation_attempts set stage = 'images', chapters_done = 8, images_done = 2 where job_id::text = (select job_id from orders_orders where order_id = $1)`, [seeded.running]);
  await page.waitFor(`document.querySelector('[data-stage=images]')?.dataset.mark === 'now'`, 10_000);
  assert.equal(await page.eval<boolean>('window.__notReloaded === true'), true, 'the page reloaded');
  assert.ok((await textIn(page, '[data-stage=images]')).includes(t('order.count', 'en', { done: 2, total: 5 })));
  await rowsIn(app.pgPort, `update generation_jobs set state = 'succeeded', version_id = 'v-live', finished_at = now() where job_id::text = (select job_id from orders_orders where order_id = $1)`, [seeded.running]);
  await page.waitFor(`document.querySelector('[data-notice=book-ready]')`, 10_000);
  assert.equal(await page.eval<boolean>('window.__notReloaded === true'), true);
});

test('AC3: a ready order\'s page links to its PDF; a failed one names the stage, the check and the part, with no retry', { timeout: 120_000 }, async () => {
  await theApp();
  const ready = await open(`/orders/${seeded.ready}`);
  // p6-f08-04.m1: the ready order's link goes to its book's page, whose button gets the 15-minute link; milestone A's local route is gone.
  const [{ book_id: readyBook }] = await rowsIn((await theApp()).app.pgPort, 'select book_id from orders_orders where order_id = $1', [seeded.ready]);
  assert.equal(await ready.eval<string>(`document.querySelector('[data-notice=book-ready] a').getAttribute('href')`), `/library/books/${readyBook}`);
  const failed = await open(`/orders/${seeded.failed}`);
  const text = await textIn(failed, '[data-notice=book-failed]');
  assert.ok(text.includes(t('order.failed.title', 'en')), text);
  assert.ok(text.includes(t('order.check.judge', 'en')), text);
  assert.ok(text.includes(t('order.part.chapter', 'en', { n: 3 })), text);
  assert.equal(await failed.eval<number>(`document.querySelectorAll('main button, main form').length`), 0, 'a control is offered');
});

test('AC4: another user\'s order answers as not found and shows nothing of it; an open order shows its form as entered', { timeout: 120_000 }, async () => {
  const { app } = await theApp();
  const res = await fetch(`${app.url}/orders/${seeded.others}`);
  assert.equal(res.status, 404);
  const html = await res.text();
  assert.doesNotMatch(html, new RegExp(seeded.othersTopic), 'the other user\'s topic is on the page');
  assert.match(html, new RegExp(t('notfound.title', 'en')));
  const unknown = await fetch(`${app.url}/orders/no-such-order`);
  assert.equal(unknown.status, 404);

  const page = await open(`/orders/${seeded.open}`);
  await page.waitFor(`document.querySelector('form[data-ready]')`);
  assert.equal(await page.eval<string>('document.querySelector("textarea[name=topic]").value'), seeded.openTopic);
  assert.match(await page.eval<string>('location.search'), new RegExp(`order=${seeded.open}`));

  const visitor = await fetch(`${app.url}/orders/${seeded.running}`, { headers: { cookie: 'local_visitor=1' }, redirect: 'manual' });
  assert.ok([302, 303, 307, 308].includes(visitor.status), `a visitor got ${visitor.status}`);
});

for (const lang of ['en', 'hi'] as const) {
  test(`AC5 (${lang}): at 360 px the order's page in each state has no sideways scroll, and its words are the catalogue's`, { timeout: 120_000 }, async () => {
    await theApp();
    for (const id of [seeded.running, seeded.ready, seeded.failed]) {
      const page = await open(`/orders/${id}`, { width: 360, acceptLanguage: lang });
      await page.waitFor(`document.querySelector('[data-order]')`);
      const m = await page.eval<{ scroll: number; width: number }>(`({ scroll: document.documentElement.scrollWidth, width: window.innerWidth })`);
      assert.equal(m.width, 360);
      assert.ok(m.scroll <= m.width, `${id}: the page is ${m.scroll} wide`);
      assert.equal(await page.eval<string>('document.documentElement.lang'), lang);
      assert.ok((await page.eval<string>('document.title')).startsWith(t('meta.order', lang)));
    }
  });
}

// ---- p6-f02-17 m1-gathered: the review's leftovers (findings 1-5) -------------------------------------------------------------------

test('m1 AC1: order(orderId, {userId}) answers only that user\'s accepted order; another user\'s is null, as an unknown one is', async () => {
  const w = await world();
  const { orderId } = (await w.orders.draft(form(), { userId: USER })) as { orderId: string };
  await w.orders.makeLocally(orderId, { userId: USER });
  assert.equal(((await w.orders.order(orderId, { userId: USER })) as OrderView).topic, 'Beekeeping for beginners');
  assert.equal(await w.orders.order(orderId, { userId: 'user-2' }), null, 'another user\'s order was shown');
  assert.equal(await w.orders.order(orderId, { userId: '' }), null);
  assert.equal(await w.orders.order('no-such-order', { userId: USER }), null);
});

test('m1 AC1: the order page asks for the order as its user\'s, and compares nothing itself', () => {
  const source = readFileSync(join(root, 'src/app/orders/[orderId]/page.tsx'), 'utf8');
  assert.match(source, /orders\.order\(orderId, \{ userId: user\.userId \}\)/);
  assert.doesNotMatch(source, /view\.userId/);
});

/**
 * How long a runner of the queue has to take an entry up: three of the `jobs` adapter's polls (its default interval, which `jobs`
 * exports; the web's composition passes none). The wait follows the adapter's default, so one that polled less often could not
 * hide a runner in the web behind a wait too short to reach its next poll (m2 review, finding 1).
 */
const pollMs = (): number => {
  assert.equal(typeof jobsModule.DEFAULT_POLLING_SECONDS, 'number', 'jobs does not export the default polling interval the wait is made from');
  return jobsModule.DEFAULT_POLLING_SECONDS * 1000;
};
const runnerWaitMs = (): number => 3 * pollMs();

test('m1 AC2, m2 AC2, m3 AC1: the web\'s composition hands out start and status of generation only, and no web process runs an attempt in the time a runner takes one up (three polls of the adapter\'s default interval)', { timeout: 120_000 }, async () => {
  const RUNNER_WAIT_MS = runnerWaitMs();
  const { composeFor } = await import('../src/app/composition.ts');
  const web = await composeFor({ APP_MODE: 'local' });
  /**
   * The states of the queue's entries: `created` until a runner takes one up. An attempt's row says nothing here: `start` records
   * attempt 1, and an attempt that crashes on a part (each of the web's parts throws) leaves it with no failure.
   */
  const entryStates = async () => (await query(`select state from pgboss.job where name = 'generation.attempts'`)).map((r) => r.state);
  let worker: Jobs | null = null;
  try {
    assert.deepEqual(Object.keys(web.generation).sort(), ['start', 'status'], 'the web has more of generation than start and status');
    const jobId = await web.generation.start(
      { owner: 'orders', ownerRef: 'o-1', userId: USER, bookId: 'b-1', profile: {} as generationModule.JobSpec['profile'], imageCount: 5, chapterCap: 7, presetId: null, author: 'Maya Rao' },
      { maxAttempts: 1, lateAt: new Date(Date.now() + 30 * MINUTE), endAt: new Date(Date.now() + 24 * 60 * MINUTE) },
    );
    await new Promise((r) => setTimeout(r, RUNNER_WAIT_MS));
    assert.equal((await web.generation.status(jobId))?.state, 'running', 'the web ran the entry and ended the job');
    assert.deepEqual(await entryStates(), ['created'], 'the web took up the queue entry: it ran an attempt');
    // The wait is long enough: a runner that does run the queue (the worker, on the same throwing parts) takes the entry up within it.
    worker = createJobs({ now: Date.now, role: 'worker' });
    const workerGeneration = await generationModule.createGeneration({
      now: Date.now,
      jobs: worker,
      writer: { outline: noAttempt, writePart: noAttempt },
      images: { styleGuide: noAttempt, make: noAttempt },
      layout: { imagePlaces: noAttempt },
      render: noAttempt,
      validator: { judge: noAttempt },
      freeChecks: noAttempt,
    });
    await worker.start();
    const until = Date.now() + RUNNER_WAIT_MS;
    const untouched = async () => JSON.stringify(await entryStates()) === '["created"]';
    while ((await untouched()) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    assert.ok(!(await untouched()), `a worker did not take the entry up within ${RUNNER_WAIT_MS} ms: the wait above proves nothing`);
    // The worker's first fetch took the first entry as it started. An entry sent after that is taken at a later poll only: this is
    // what shows that the wait covers polling, not only the runner's start.
    const waiting = async () => (await entryStates()).filter((state) => state === 'created').length;
    assert.equal(await waiting(), 0, 'an entry was still waiting when the worker half\'s second entry was to be sent');
    await workerGeneration.start(
      { owner: 'orders', ownerRef: 'o-2', userId: USER, bookId: 'b-2', profile: {} as generationModule.JobSpec['profile'], imageCount: 5, chapterCap: 7, presetId: null, author: 'Maya Rao' },
      { maxAttempts: 1, lateAt: new Date(Date.now() + 30 * MINUTE), endAt: new Date(Date.now() + 24 * 60 * MINUTE) },
    );
    assert.equal(await waiting(), 1, 'the second entry was taken up at once, so it shows nothing about polling');
    const secondUntil = Date.now() + RUNNER_WAIT_MS;
    while ((await waiting()) > 0 && Date.now() < secondUntil) await new Promise((r) => setTimeout(r, 100));
    assert.equal(await waiting(), 0, `a worker did not take an entry sent after it started within ${RUNNER_WAIT_MS} ms (three polls)`);
  } finally {
    await worker?.stop();
    await web.stop();
  }
});

test('m1 AC4: two asks at once on an order the stand-in cleared call the live topic check once, and start one book', async () => {
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  await jobs?.stop();
  jobs = null;
  const live = await world({ textAi: 'live', checkTakes: 300 });
  const both = await Promise.all([live.orders.makeLocally(orderId, { userId: USER }), live.orders.makeLocally(orderId, { userId: USER })]);
  assert.deepEqual(both, [{ orderId }, { orderId }]);
  assert.deepEqual(live.checks, ['Beekeeping for beginners'], 'the live check was called more than once');
  assert.equal(live.starts.length, 1);
  assert.equal(await count('library_books'), 1);
  assert.equal(await count('generation_jobs'), 1);
  assert.equal((await rowOf(orderId)).checked_by, 'live');
});

test('m1 AC4: a check that refuses the topic is shared by two asks at once, and both are refused with nothing made', async () => {
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  await jobs?.stop();
  jobs = null;
  const reason = 'We do not make books on weapons.';
  const live = await world({ textAi: 'live', checkTakes: 300, check: () => ({ refused: true, category: 'weapons', reason }) });
  const both = await Promise.all([live.orders.makeLocally(orderId, { userId: USER }), live.orders.makeLocally(orderId, { userId: USER })]);
  assert.deepEqual(both, [{ refused: 'topic', category: 'weapons', reason, orderId }, { refused: 'topic', category: 'weapons', reason, orderId }]);
  assert.equal(live.checks.length, 1);
  await nothingMade(orderId, live.starts);
});

test('m1 AC5: composition.ts loaded again (a dev hot reload) stops the composition of the copy before it, and only that one', { timeout: 120_000 }, async () => {
  await close();
  const saved = { url: process.env.DATABASE_URL, mode: process.env.APP_MODE, live: process.env.AI_LIVE };
  process.env.DATABASE_URL = testPg.url;
  process.env.APP_MODE = 'local';
  delete process.env.AI_LIVE;
  type Composed = { stop: () => Promise<void> };
  type Loaded = { composition: () => Promise<Composed> };
  /** Each copy's composition, its real `stop` (it stops that copy's web `jobs`), and how often anything called its `stop`. */
  const copies: { real: () => Promise<void>; stops: number }[] = [];
  // A query on the address makes a further copy of the file, as a dev reload does; a variable keeps `tsc` from resolving it as a path.
  const load = (n: number) => import(`../src/app/composition.ts?reload=${n}` as string) as Promise<Loaded>;
  /** Loads copy `n` and composes it. It must compose: a copy that fails to (say, its `connect` throws) fails here, not by its sessions. */
  const loadAndCompose = async (n: number) => {
    const loaded = await load(n);
    const c = await loaded.composition();
    assert.equal(typeof c.stop, 'function', `copy ${n} composed nothing`);
    const copy = { real: c.stop, stops: 0 };
    // A spy on the kept composition's `stop`: this object is the one a later copy finds and stops.
    c.stop = () => {
      copy.stops++;
      return copy.real();
    };
    copies.push(copy);
  };
  const stopsSoon = async (i: number) => {
    const until = Date.now() + 10_000;
    while (copies[i].stops === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  };
  try {
    await loadAndCompose(1);
    await loadAndCompose(2);
    await stopsSoon(0);
    assert.equal(copies[0].stops, 1, 'loading copy 2 did not stop copy 1\'s composition (its web jobs instance)');
    assert.equal(copies[1].stops, 0, 'loading copy 2 stopped its own composition');
    await loadAndCompose(3);
    await stopsSoon(1);
    assert.equal(copies[1].stops, 1, 'loading copy 3 did not stop copy 2\'s composition (its web jobs instance)');
    assert.equal(copies[0].stops, 1, 'copy 1 was stopped again');
    assert.equal(copies[2].stops, 0, 'loading copy 3 stopped its own composition');
  } finally {
    // Every copy's jobs, stopped by its real `stop` (a second stop does nothing), so a copy left running cannot hold the runner open.
    for (const copy of copies) await copy.real().catch(() => {});
    for (const [k, v] of [['DATABASE_URL', saved.url], ['APP_MODE', saved.mode], ['AI_LIVE', saved.live]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await close().catch(() => {});
    connect(testPg.url);
  }
});

// ---- p6-f02-17 m2-gathered: the review's leftovers of m1 (findings 2-5) -------------------------------------------------------------

/**
 * A copy of the app's modules as another bundler runtime holds them: the built app gives the PDF route a runtime of its own beside the
 * pages' (m1 review, finding 2), each with its own copy of every module under `src/`, `db` included, while packages stay shared. A module
 * loaded as `…?runtime=<name>` makes every file under `src/` it imports, and theirs, the copy of runtime `<name>`. Off for any other URL.
 */
register(
  `data:text/javascript,${encodeURIComponent(`
    const SRC = ${JSON.stringify(new URL('../src/', import.meta.url).href)};
    export async function resolve(specifier, context, next) {
      const found = await next(specifier, context);
      const runtime = context.parentURL ? new URL(context.parentURL).searchParams.get('runtime') : null;
      if (runtime === null || !found.url.startsWith(SRC)) return found;
      const url = new URL(found.url);
      url.search = '?runtime=' + encodeURIComponent(runtime);
      return { ...found, url: url.href };
    }
    export async function load(url, context, next) {
      const at = new URL(url);
      if (!at.searchParams.has('runtime')) return next(url, context);
      at.search = '';
      return next(at.href, context);
    }`)}`,
);

test('m2 AC1: a second live copy of composition.ts on a db of its own (the PDF route\'s runtime beside the pages\') stops no composition of the first; a dev reload of either still stops its own', { timeout: 120_000 }, async () => {
  const saved = { url: process.env.DATABASE_URL, mode: process.env.APP_MODE, live: process.env.AI_LIVE };
  process.env.DATABASE_URL = testPg.url;
  process.env.APP_MODE = 'local';
  delete process.env.AI_LIVE;
  type Composed = { stop: () => Promise<void> };
  type Loaded = { composition: () => Promise<Composed> };
  type Copy = { real: () => Promise<void>; stops: number };
  const copies: Copy[] = [];
  /** Loads the copy of composition.ts at `query` and composes it, with a counting spy on the `stop` a later copy would call. */
  const loadAndCompose = async (query: string): Promise<Copy> => {
    const loaded = (await import(`../src/app/composition.ts?${query}` as string)) as Loaded;
    const c = await loaded.composition();
    assert.equal(typeof c.stop, 'function', `the copy at ${query} composed nothing`);
    const copy = { real: c.stop, stops: 0 };
    c.stop = () => {
      copy.stops++;
      return copy.real();
    };
    copies.push(copy);
    return copy;
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));
  try {
    const pages = await loadAndCompose('runtime=pages');
    const route = await loadAndCompose('runtime=route');
    await settle();
    assert.equal(pages.stops, 0, 'loading the PDF route\'s copy stopped the pages\' composition (the web jobs "Make my book" goes on using)');
    assert.equal(route.stops, 0, 'the route\'s copy stopped its own composition');
    const routeReloaded = await loadAndCompose('runtime=route&reload=1');
    await settle();
    assert.equal(route.stops, 1, 'a dev reload of the route\'s copy did not stop that copy\'s composition');
    assert.equal(pages.stops, 0, 'a dev reload of the route\'s copy stopped the pages\' composition');
    assert.equal(routeReloaded.stops, 0, 'the reloaded copy stopped its own composition');
    const pagesReloaded = await loadAndCompose('runtime=pages&reload=1');
    await settle();
    assert.equal(pages.stops, 1, 'a dev reload of the pages\' copy did not stop that copy\'s composition');
    assert.equal(routeReloaded.stops, 0, 'a dev reload of the pages\' copy stopped the route\'s composition');
    assert.equal(pagesReloaded.stops, 0, 'the reloaded copy stopped its own composition');
  } finally {
    for (const copy of copies) await copy.real().catch(() => {});
    for (const runtime of ['pages', 'route']) {
      const db = (await import(`../src/modules/db/index.ts?runtime=${runtime}` as string)) as { close: () => Promise<void> };
      await db.close().catch(() => {});
    }
    for (const [k, v] of [['DATABASE_URL', saved.url], ['APP_MODE', saved.mode], ['AI_LIVE', saved.live]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('m3 AC2: in dev a copy of composition.ts on a db of its own (an .env edit reloads every module, db included) stops the composition of the copy it replaces, and a replaced copy asked again composes anew', { timeout: 120_000 }, async () => {
  const env = process.env as Record<string, string | undefined>;
  const saved = { url: env.DATABASE_URL, mode: env.APP_MODE, live: env.AI_LIVE, node: env.NODE_ENV };
  env.DATABASE_URL = testPg.url;
  env.APP_MODE = 'local';
  env.NODE_ENV = 'development';
  delete env.AI_LIVE;
  type Composed = { stop: () => Promise<void>; generation: { status: (id: string) => Promise<unknown> } };
  type Loaded = { composition: () => Promise<Composed> };
  const spies: { real: () => Promise<void>; stops: number }[] = [];
  /** Composes the copy of composition.ts at `runtime`, with a counting spy on the `stop` a later copy would call. */
  const compose = async (runtime: string) => {
    const loaded = (await import(`../src/app/composition.ts?runtime=${runtime}` as string)) as Loaded;
    const c = await loaded.composition();
    assert.equal(typeof c.stop, 'function', `the copy at ${runtime} composed nothing`);
    const spy = { real: c.stop, stops: 0 };
    c.stop = () => {
      spy.stops++;
      return spy.real();
    };
    spies.push(spy);
    return { c, spy, loaded };
  };
  const settle = () => new Promise((r) => setTimeout(r, 300));
  try {
    const before = await compose('dev-before');
    await settle();
    const after = await compose('dev-after');
    await settle();
    assert.equal(before.spy.stops, 1, 'a dev reload that loaded db again left the old composition (its web jobs, its timers) running');
    assert.equal(after.spy.stops, 0, 'the reloaded copy stopped its own composition');
    // A stopped copy that a request still reaches does not hand out a stopped composition: it composes anew.
    const again = await before.loaded.composition();
    spies.push({ real: again.stop, stops: 0 });
    assert.notEqual(again, before.c, 'a copy whose composition another copy stopped handed it out again');
    assert.equal(await again.generation.status('00000000-0000-4000-8000-000000000000'), null);
  } finally {
    for (const spy of spies) await spy.real().catch(() => {});
    for (const runtime of ['dev-before', 'dev-after']) {
      const db = (await import(`../src/modules/db/index.ts?runtime=${runtime}` as string)) as { close: () => Promise<void> };
      await db.close().catch(() => {});
    }
    for (const [k, v] of [['DATABASE_URL', saved.url], ['APP_MODE', saved.mode], ['AI_LIVE', saved.live], ['NODE_ENV', saved.node]] as const) {
      if (v === undefined) delete env[k];
      else env[k] = v;
    }
  }
});

test('m2 AC3: a request that read the order before another kept the live outcome and accepted it makes no second check, and answers the order', { timeout: 60_000 }, async () => {
  const standIn = await world({ textAi: 'stand-in' });
  const { orderId } = (await standIn.orders.draft(form(), { userId: USER })) as { orderId: string };
  await jobs?.stop();
  jobs = null;
  // The first catalog read (the late request's `decide`, after it read the row) waits until it is let go.
  const real = createCatalog({ now: () => NOW });
  let reached!: () => void;
  const atDecide = new Promise<void>((r) => (reached = r));
  let letGo!: () => void;
  const held = new Promise<void>((r) => (letGo = r));
  let first = true;
  const catalog = {
    tier: async (tierId: string) => {
      if (first) {
        first = false;
        reached();
        await held;
      }
      return real.tier(tierId);
    },
  };
  const live = await world({ textAi: 'live', catalog });
  const late = live.orders.makeLocally(orderId, { userId: USER });
  await atDecide;
  assert.deepEqual(await live.orders.makeLocally(orderId, { userId: USER }), { orderId });
  assert.equal((await rowOf(orderId)).state, 'accepted');
  assert.deepEqual(live.checks, ['Beekeeping for beginners']);
  letGo();
  assert.deepEqual(await late, { orderId });
  assert.deepEqual(live.checks, ['Beekeeping for beginners'], 'a second paid check was made for an order already accepted');
  assert.equal(live.starts.length, 1);
  assert.equal(await count('library_books'), 1);
  assert.equal(await count('generation_jobs'), 1);
});

test('m2 AC4: the page check skips a marked text only as a setting, a path or a dotfile; a marked word with "/" or "_" in it is read', async () => {
  // The order form marks `AI_LIVE=on` and `.env.local` translate="no" (order-form.tsx); the rule is helpers/rendered.ts's, used in the page.
  const rendered = (await import('./helpers/rendered.ts')) as Record<string, unknown>;
  const isTypedName = rendered.isTypedName as ((text: string) => boolean) | undefined;
  const rule = rendered.TYPED_NAME as RegExp | undefined;
  assert.equal(typeof isTypedName, 'function', 'helpers/rendered.ts names no rule for a typed name');
  assert.ok(rule instanceof RegExp && String(rendered.COLLECT_SEEN).includes(rule.source), 'the page check does not use the rule');
  for (const name of ['AI_LIVE=on', 'AI_LIVE=', '.env.local', '.env', '/sign-in', './file.txt', '../up', '~/notes', 'DATABASE_URL']) {
    assert.ok(isTypedName!(name), `${name} is a name to type, but would be read as words`);
  }
  for (const word of ['and/or', 'yes/no', 'either_or', 'Un_marked', 'snake_Case', 'e-book', 'e.book', 'book.', 'Plain', 'Two words', 'a=b c', '_', '']) {
    assert.ok(!isTypedName!(word), `"${word}" is words, but would be skipped by the "no English" check`);
  }
});
