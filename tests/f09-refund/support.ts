// Shared by the f09 refund suite (p6-f09-01). Written before `billing`'s refunds exist: every test reaches billing
// through its public index and the fake provider, and fails with a message that names the missing behaviour, never a
// bare TypeError. Contract: plans/feature-09-payments.md §Billing interface, architecture/provider-calls.md,
// module-map.md rows `jobs`, `billing`; what those leave open is chosen once here and listed in VERIFY.md §Settled
// interfaces. The fake provider only: no key, no network, no real money.
import assert from 'node:assert/strict';
import pg from 'pg';
import * as db from '../../src/modules/db/index.ts';
import * as billingMod from '../../src/modules/billing/index.ts';
import * as catalogMod from '../../src/modules/catalog/index.ts';
import * as languages from '../../src/modules/languages/index.ts';
import { createJobs } from '../../src/modules/jobs/index.ts';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';

export { db, languages };

// ---------------------------------------------------------------------------------------------------------------
// Time

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** Day 10 of a month, so that "6 calendar months" never lands on a day the target month lacks. */
export const START = Date.UTC(2027, 0, 10, 9, 0, 0);

export type Clock = { now: () => number; advance: (ms: number) => void; set: (ms: number) => void };
export function fakeClock(start = START): Clock {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => void (t += ms),
    set: (ms) => {
      assert.ok(ms >= t, `the test clock only moves forward (asked ${new Date(ms).toISOString()} at ${new Date(t).toISOString()})`);
      t = ms;
    },
  };
}

export const iso = (ms: number): string => new Date(ms).toISOString();

/** provider-calls.md §Issuing step 3: the payment's `created_at` plus 6 calendar months (UTC) and 14 days. */
export function ageMark(createdAt: number): number {
  const d = new Date(createdAt);
  const m = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 6, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
  return m + 14 * DAY;
}

/** The provider `created_at` whose age mark is exactly `mark`; only for marks whose day of month is 28 or less after 14 days back. */
export function createdAtForMark(mark: number): number {
  const back = new Date(mark - 14 * DAY);
  const c = Date.UTC(back.getUTCFullYear(), back.getUTCMonth() - 6, back.getUTCDate(), back.getUTCHours(), back.getUTCMinutes(), back.getUTCSeconds(), back.getUTCMilliseconds());
  assert.equal(ageMark(c), mark, `fixture: no created_at has the age mark ${iso(mark)} (a month-end day); move the test clock`);
  return c;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Polls until `fn` returns a truthy value; the failure says what was awaited. */
export async function eventually<T>(what: string, fn: () => Promise<T> | T, timeoutMs = 20_000, everyMs = 100): Promise<NonNullable<T>> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) assert.fail(`timed out after ${timeoutMs} ms waiting for: ${what}`);
    await sleep(everyMs);
  }
}

/** A seeded generator (mulberry32): a failing random sequence replays from its seed. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let n = 0;
export const uid = (p = 'u') => `${p}${Date.now().toString(36)}${(n++).toString(36)}`;
export const eventId = (p = 'evt') => `${p}_${Date.now().toString(36)}_${(n++).toString(36)}`;

// ---------------------------------------------------------------------------------------------------------------
// Missing behaviour, named

/** The card that builds each call this suite asks for. */
const BUILDER: Record<string, string> = {
  refund: 'p6-f09-03', payment: 'p6-f02-07', handleProviderEvent: 'p6-f02-07', claim: 'p6-f02-07', pay: 'p6-f02-07',
  payments: 'p6-f09-04', resolveRefund: 'p6-f09-05',
};
const WHAT: Record<string, string> = {
  refund: 'billing.refund(paymentId): deciding a refund in the caller\'s db.tx',
  payments: 'billing.payments({refundRows: \'owner\'}): the rows that are the owner\'s call',
  resolveRefund: 'billing.resolveRefund(paymentId, {reissue} | {closedOutside: note}, ownerId): the owner\'s call',
};

/** `billing[name]`, or a failure naming the missing call and the card that builds it. */
export function api(billing: any, name: string): (...args: any[]) => Promise<any> {
  const f = billing?.[name];
  assert.equal(typeof f, 'function', `billing has no ${WHAT[name] ?? name} yet (${BUILDER[name] ?? 'p6-f09-03'} makes this pass)`);
  return f;
}

/** The fake provider's refund surface (VERIFY.md §Settled interfaces), built by p6-f09-03 in billing/adapters/fake. */
const FAKE: Record<string, string> = {
  script: 'script(op, paymentId, answers): scripted provider answers',
  refundCalls: 'refundCalls(paymentId?): every refund call that reached the provider',
  refunds: 'refunds(paymentId): the refunds the provider holds',
  placeRefund: 'placeRefund(paymentId, {receipt, status, amount?}): a refund made at the provider, not by this call',
  setPayment: 'setPayment(paymentId, {status?, createdAt?, notes?}): the provider\'s side of a payment',
  providerPayment: 'providerPayment(paymentId): what the provider shows for a payment',
  settleRefund: 'settleRefund(refundId, outcome, {eventId}): a refund.processed or refund.failed event',
};
export function fakeApi(fake: any, name: keyof typeof FAKE | string): (...args: any[]) => any {
  const f = fake?.[name];
  assert.equal(typeof f, 'function', `the fake provider has no ${FAKE[name] ?? name} yet: refunds on the fake are p6-f09-03's (VERIFY.md §Settled interfaces)`);
  return f;
}

/** A table `billing` owns (module map), or a failure naming the card that creates it. */
export async function needTable(name: string, card = 'p6-f09-03'): Promise<void> {
  const [r] = await db.query('select to_regclass($1) as t', [name]);
  assert.ok(r.t, `table ${name} does not exist: billing's refund rows are not built yet (${card} makes this pass)`);
}

// ---------------------------------------------------------------------------------------------------------------
// The fake provider's answers (provider-calls.md §What each provider answer does)

export type RefundStatus = 'pending' | 'processed' | 'failed';
export type Applied = { status?: RefundStatus; by?: 'app' | 'dashboard'; amount?: number };
/**
 * One scripted answer. `'pass'`: the fake's own behaviour. `{status}`: a refund is made with that status (op `refund`).
 * `{error}`: the call is answered with it; `applied` makes a refund first (ours under the call's receipt, or by the
 * dashboard), as when another request landed meanwhile. `{timeout}`: no answer; `applied`: it landed all the same (op
 * `notes`: the note was written).
 */
export type Answer =
  | 'pass'
  | { status: RefundStatus }
  | { error: { status: number; description: string }; applied?: Applied }
  | { timeout: true; applied?: Applied | true };

export const err = (description: string, status = 400): Answer => ({ error: { status, description } });

/** Every answer text of the table, word for word (create-normal.md, errors.md, read 2026-12-27). */
export const TEXT = {
  otherOperation: 'Request failed because another payment operation is in progress.',
  dupReceipt: 'Duplicate receipt found for this refund request.',
  fullyRefunded: 'The payment has been fully refunded already.',
  alreadyProcessed: 'Refund has already been processed.',
  notCaptured: 'The payment status should be captured for action to be taken.',
  lowBalance: 'Your account does not have enough balance to carry out the refund operation.',
  dispute: 'The refund on this payment is blocked due to ongoing dispute investigation.',
  overCaptured: 'The refund amount provided is greater than amount captured.',
  methodUnsupported: 'Refund is currently not supported for this payment method.',
  sixMonths: 'Refund is not supported by the bank because the payment is more than 6 months old',
  sameKeyInProgress: 'Another request with the same idempotency key is still in progress',
  refundsOff: 'Refunds cannot be created on your account.',
  refundsOffUpi: 'Refunds cannot be created on your account for upi payments.',
  badKey: 'The API key provided is invalid.',
  badSecret: 'The API secret provided is invalid.',
  noMerchant: 'Merchant id not found in authentication',
} as const;

/** A fault in our own request: the stop at once, alerted as a defect. */
export const OWN_FAULTS: Answer[] = [
  err('pay_X1 is not a valid id.'),
  err('The requested URL was not found on the server.'),
  err('The amount must be at least INR 1.00.'),
  err('The amount must be an integer.'),
  err('Amount cannot be blank.'),
  err('The selected speed is invalid.'),
  err('Partial refund is currently not supported for this payment method.'),
  err('Different request with the same idempotency key has already been processed.', 409),
  err('no Route matched with those values', 404),
  // provider-calls' "either idempotency-key format 400", word for word from create-normal.md §Additional errors for the
  // idempotent flow (https://razorpay.com/docs/api/refunds/create-normal.md, read 2026-12-30; round 1 Low 12).
  err('The idempotency key must be at least 10 characters long.'),
  err('The idempotency key must only contain alphanumeric characters, underscores, and hyphens'),
];

/** A fault in the owner's account or keys: `owner-fix`, alerted at once. */
export const OWNER_FAULTS: Answer[] = [
  err(TEXT.refundsOff),
  err(TEXT.refundsOffUpi),
  err(TEXT.badKey, 401),
  err(TEXT.badSecret, 401),
  err(TEXT.noMerchant, 500),
];

// ---------------------------------------------------------------------------------------------------------------
// The world: the modules wired as `app` wires them, on the fake provider and a real Postgres 17

export type Call = { what: string; inTx: boolean; at: number };
export type Enqueued = { name: string; payload: any; key?: string; inTx: boolean };
export type Schedule = { name: string; cron: string; handler: (slot: string) => Promise<void> };

export type World = {
  clock: Clock;
  pgUrl: string;
  billing: any;
  fake: any;
  catalog: any;
  jobs: any;
  /** Every provider call, with whether a `db.tx` was open in the caller's context. */
  calls: Call[];
  /** Every `jobs.enqueue` billing made, through the instance it was given. */
  enqueued: Enqueued[];
  /** Every `jobs.schedule` billing made: the handler is called by the test, never by pg-boss's cron (AC4). */
  schedules: Schedule[];
  /** Every `messaging.send` billing made, `[address, lang, kind, params, options]`. */
  sends: any[][];
  /** Runs once at the next provider call whose `what` matches, inside it (after the fake records it, before it answers). */
  atNextCall: (what: RegExp, fn: () => Promise<void>) => void;
  /** Drops every hook `atNextCall` armed and that has not run, so none fires in a later test. */
  disarmAll: () => void;
  stop: () => Promise<void>;
};

export type WorldOptions = {
  /** Pass `schedule` on to the real `jobs` (only the start-up test, which reads the schedules back from pg-boss). */
  forwardSchedules?: boolean;
  /** Leave out the test retry delay, so queue settings read back as ADR 0002 has them. */
  adrSettings?: boolean;
  config?: Record<string, unknown>;
};

export const OWNER = 'owner@example.test';

let pgOnce: Promise<TestPg> | null = null;

export async function buildWorld(o: WorldOptions = {}): Promise<World> {
  pgOnce ??= (async () => {
    const p = await startTestPg();
    db.connect(p.url);
    return p;
  })();
  const pgDb = await pgOnce;
  const clock = fakeClock();
  const calls: Call[] = [];
  const enqueued: Enqueued[] = [];
  const schedules: Schedule[] = [];
  const sends: any[][] = [];
  const armed: { what: RegExp; fn: () => Promise<void> }[] = [];

  const real = createJobs({ now: clock.now, role: 'worker', pollingIntervalSeconds: 0.5, ...(o.adrSettings ? {} : { retryDelaySecondsForTests: 1 }) });
  const jobs: any = {
    ...real,
    enqueue: async (name: string, payload: object, options?: { key?: string; runAt?: Date }) => {
      enqueued.push({ name, payload, key: options?.key, inTx: db.inTx() });
      return real.enqueue(name, payload, options);
    },
    schedule: async (name: string, cron: string, handler: (slot: string) => Promise<void>) => {
      schedules.push({ name, cron, handler });
      if (!o.forwardSchedules) return;
      const fwd = (real as any).schedule;
      assert.equal(typeof fwd, 'function', 'jobs has no schedule(name, cron, handler) yet (p6-f09-04 adds it behind the port)');
      return fwd(name, cron, handler);
    },
  };

  const catalog = catalogMod.createCatalog({ now: clock.now });
  await catalog.seedLocal();
  await billingMod.setup();
  const fake: any = billingMod.createFakeProvider({
    now: clock.now,
    onCall: async (what: string) => {
      calls.push({ what, inTx: db.inTx(), at: clock.now() });
      const i = armed.findIndex((a) => a.what.test(what));
      if (i >= 0) {
        const [a] = armed.splice(i, 1);
        await a.fn();
      }
    },
  });
  // The local stand-in sends one email per key (ADR 0008): a second send under a key already sent is not an email.
  const messaging = { send: async (...args: any[]) => { sends.push(args); return 'sent'; } };
  const billing = await billingMod.createBilling({ now: clock.now, jobs, catalog, provider: fake, messaging, config: { OWNER_ALERT_EMAIL: OWNER, ...(o.config ?? {}) } } as any);
  await real.start();
  return {
    clock, pgUrl: pgDb.url, billing, fake, catalog, jobs: real, calls, enqueued, schedules, sends,
    atNextCall: (what, fn) => void armed.push({ what, fn }),
    disarmAll: () => void armed.splice(0),
    stop: async () => { await real.stop(); },
  };
}

export function lazyWorld(o: WorldOptions = {}): { get: () => Promise<World>; peek: () => Promise<World | null> } {
  let p: Promise<World> | null = null;
  return { get: () => (p ??= buildWorld(o)), peek: async () => (p ? await p.catch(() => null) : null) };
}

export async function shutdown(worlds: Promise<World | null>[]): Promise<void> {
  for (const w of worlds) {
    try { await (await w)?.stop(); } catch { /* never started */ }
  }
  if (pgOnce) {
    try {
      const p = await pgOnce;
      await db.close();
      await p.stop();
    } catch { /* never connected */ }
  }
}

/** A connection of its own: `db` joins a caller's transaction, so it cannot be trusted to see one it holds. */
export async function openProbe(url: string): Promise<{ query: (sql: string, args?: unknown[]) => Promise<any[]>; close: () => Promise<void> }> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return { query: async (sql, args) => (await c.query(sql, args as any[])).rows, close: () => c.end() };
}

// ---------------------------------------------------------------------------------------------------------------
// Payments, as f02-07 built them

export type Paid = { paymentId: string; providerOrderId: string; amount: { minor: number; currency: 'INR' | 'USD' }; captureEvent: string };

export async function quote(w: World, currency: 'INR' | 'USD' = 'INR', tier = 'basic'): Promise<any> {
  const q = await w.catalog.quote(uid(), { tier, pages: 30 }, currency);
  assert.ok(q && !q.refused, `catalog refused a valid order: ${JSON.stringify(q)}`);
  return q;
}

/** A payment taken and captured on the fake: `unclaimed`, the state `refund` decides from. */
export async function captured(w: World, o: { currency?: 'INR' | 'USD'; tier?: string; then?: 'claim' | 'mismatch' } = {}): Promise<Paid> {
  const q = await quote(w, o.currency ?? 'INR', o.tier ?? 'basic');
  const r = await w.billing.pay('book', uid('order'), q, { item: { topic: 'Beekeeping for beginners', tierId: q.tierId } });
  assert.ok(r?.paymentId, `billing.pay did not return {paymentId}: ${JSON.stringify(r)}`);
  const order = w.fake.orders().find((x: any) => x.paymentId === r.paymentId);
  const ev = eventId('cap');
  const more = o.then === 'mismatch' ? { amount: q.price.minor + 1 } : {};
  const res = await w.billing.handleProviderEvent(w.fake.webhook(order.providerOrderId, 'completed', { eventId: ev, ...more }));
  assert.ok(res.ok, `the capture was not taken: ${res.status}`);
  const want = o.then === 'mismatch' ? 'captured' : 'unclaimed';
  assert.equal((await w.billing.payment(r.paymentId)).state, want, 'fixture: the payment was not captured');
  if (o.then === 'claim') assert.equal(await w.billing.claim(r.paymentId), true, 'fixture: the payment could not be claimed');
  return { paymentId: r.paymentId, providerOrderId: order.providerOrderId, amount: q.price, captureEvent: ev };
}

/** Decides a refund inside a `db.tx` of the test's own (as `orders` does), and commits it. */
export async function decide(w: World, paymentId: string, inside?: () => Promise<void>): Promise<string> {
  const refund = api(w.billing, 'refund');
  return db.tx(async () => {
    const r = await refund(paymentId);
    await inside?.();
    return r;
  });
}

/** A captured payment whose refund is decided and committed, its provider answers scripted first. */
export async function refunding(w: World, answers: Answer[] = [], o: Parameters<typeof captured>[1] = {}): Promise<Paid> {
  const p = await captured(w, o);
  if (answers.length) fakeApi(w.fake, 'script').call(w.fake, 'refund', p.paymentId, answers);
  assert.equal(await decide(w, p.paymentId), 'decided', 'billing.refund did not decide a refund on a captured payment');
  return p;
}

export const script = (w: World, op: 'refund' | 'read' | 'notes', paymentId: string, answers: Answer[]) => fakeApi(w.fake, 'script').call(w.fake, op, paymentId, answers);
export const refundCalls = (w: World, paymentId: string): any[] => fakeApi(w.fake, 'refundCalls').call(w.fake, paymentId);
export const providerRefunds = (w: World, paymentId: string): any[] => fakeApi(w.fake, 'refunds').call(w.fake, paymentId);
export const placeRefund = (w: World, paymentId: string, r: { receipt: string | null; status: RefundStatus; amount?: number }): string => fakeApi(w.fake, 'placeRefund').call(w.fake, paymentId, r);
export const setProviderPayment = (w: World, paymentId: string, s: { status?: string; createdAt?: number; notes?: Record<string, string> }) => fakeApi(w.fake, 'setPayment').call(w.fake, paymentId, s);
export const providerPayment = (w: World, paymentId: string): any => fakeApi(w.fake, 'providerPayment').call(w.fake, paymentId);

/** A refund event from the fake provider to billing's event route, its refund moved at the provider first. */
export async function settle(w: World, refundId: string, outcome: 'processed' | 'failed', id = eventId('rf')): Promise<Response> {
  const req = fakeApi(w.fake, 'settleRefund').call(w.fake, refundId, outcome, { eventId: id });
  const res = await w.billing.handleProviderEvent(req);
  assert.ok(res instanceof Response, 'handleProviderEvent must answer a Response');
  return res;
}

/** The only refund of ours at the provider for a payment, or a failure. */
export function ourRefund(w: World, paymentId: string, status?: RefundStatus): any {
  const mine = providerRefunds(w, paymentId).filter((r: any) => typeof r.receipt === 'string' && r.receipt.startsWith(`rf-${paymentId}-`) && (!status || r.status === status));
  assert.equal(mine.length, 1, `expected one refund of ours${status ? ` ${status}` : ''} at the provider for ${paymentId}, found ${JSON.stringify(mine)}`);
  return mine[0];
}

export type Seen = { state: string; rowState?: string; attempt?: number; updatedAt?: unknown };
export async function seen(w: World, paymentId: string): Promise<Seen> {
  const p = await w.billing.payment(paymentId);
  assert.ok(p, `billing.payment(${paymentId}) returned nothing`);
  return { state: p.state, rowState: p.refund?.state, attempt: p.refund?.attempt, updatedAt: p.refund?.updatedAt };
}

/** Waits until no entry on the named queues for this payment is waiting, running or due to retry. */
export async function drainFor(w: World, paymentIds: string[], quietMs = 1200, timeoutMs = 30_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  let quietSince = 0;
  const likes = paymentIds.map((p) => `%${p}%`);
  for (;;) {
    const [r] = await db.query(
      `select count(*)::int as n from pgboss.job where name in ('billing.refunds', 'billing.events') and state in ('created', 'active', 'retry') and data::text like any($1::text[])`,
      [likes],
    );
    if (r.n === 0) {
      quietSince ||= Date.now();
      if (Date.now() - quietSince >= quietMs) return;
    } else quietSince = 0;
    if (Date.now() > end) assert.fail(`billing.refunds did not settle for ${paymentIds.join(', ')} within ${timeoutMs} ms`);
    await sleep(100);
  }
}

/** Waits until the payment's refund row reads `rowState`, entries drained. */
export async function rowBecomes(w: World, paymentId: string, rowState: string, timeoutMs = 20_000): Promise<Seen> {
  await needTable('billing_refunds');
  let last: Seen | null = null;
  try {
    await eventually(`the refund row of ${paymentId} to become ${rowState}`, async () => (last = await seen(w, paymentId)).rowState === rowState, timeoutMs);
  } catch {
    assert.fail(`the refund row of ${paymentId} is ${JSON.stringify(last)}, expected ${rowState}`);
  }
  await drainFor(w, [paymentId]);
  return seen(w, paymentId);
}

// ---------------------------------------------------------------------------------------------------------------
// Owner alerts, as `messaging.send(OWNER_ALERT_EMAIL, 'en', 'owner-alert', {reason, paymentId, providerPaymentId, rowState}, {key})`

export type Alert = { key: string; reason: string; rowState: string; params: any };

/** The distinct alerts (one email per key) about a payment; each checked against the plan's shape. */
export function alertsFor(w: World, paymentId: string): Alert[] {
  const byKey = new Map<string, Alert>();
  for (const a of w.sends) {
    const [address, lang, kind, params, options] = a;
    if (params?.paymentId !== paymentId) continue;
    assert.equal(address, OWNER, 'an owner alert goes to OWNER_ALERT_EMAIL');
    assert.equal(lang, 'en', 'an owner alert is in English');
    assert.equal(kind, 'owner-alert', 'an owner alert is of kind owner-alert');
    for (const k of ['reason', 'paymentId', 'providerPaymentId', 'rowState']) assert.ok(k in params, `an owner alert carries ${k}: ${JSON.stringify(params)}`);
    if (params.reason === REASONS.closeNoteFound) assert.ok(typeof params.closedAt === 'string' && params.closedAt, `a close-note-found alert carries closedAt, the note's close time (VERIFY.md §Output contract): ${JSON.stringify(params)}`);
    const key = options?.key;
    assert.ok(typeof key === 'string' && key.startsWith(`alert:rf-${paymentId}-`) && key.endsWith(`:${params.reason}`), `a refund alert's key is alert:<provider key>:<reason>, got ${JSON.stringify(key)}`);
    if (!byKey.has(key)) byKey.set(key, { key, reason: params.reason, rowState: params.rowState, params });
  }
  return [...byKey.values()];
}

/**
 * The name the fake passes to `onCall` for each refund-surface op (VERIFY.md §Settled interfaces): the payment read, a
 * refund create and the notes write, the same names as `script`'s ops. Any other call it makes (the list of a
 * payment's refunds, say) runs `onCall` too, under a name of p6-f09-03's choosing.
 */
export const ON_CALL = { read: 'read', refund: 'refund', notes: 'notes' } as const;

/** How many provider calls named `what` the fake reported through `onCall` since `w.calls[from]`. */
export const onCallsSince = (w: World, from: number, what: string): number => w.calls.slice(from).filter((c) => c.what === what).length;

/** The ids of payments enqueued on `billing.refunds` with a key of the given trigger (`decided`, `sweep`, `day`, `cap`, `close`). */
export function enqueuedKeys(w: World, trigger: string, suffix?: string): string[] {
  return w.enqueued.filter((e) => e.name === 'billing.refunds' && e.key && new RegExp(`^rf-.+-\\d+:${trigger}:?`).test(e.key) && (!suffix || e.key.endsWith(suffix))).map((e) => e.key as string);
}

export const keyOf = (paymentId: string, attempt: number) => `rf-${paymentId}-${attempt}`;

/** The schedule billing registered with the given cron; the test calls its handler. */
export function scheduleOf(w: World, cron: string): Schedule {
  const s = w.schedules.find((x) => x.cron === cron);
  assert.ok(s, `billing registered no jobs.schedule with cron ${cron} (got ${JSON.stringify(w.schedules.map((x) => [x.name, x.cron]))}); the refund schedules are p6-f09-04's`);
  return s;
}
export const SWEEP = '*/10 * * * *';
export const DAILY = '0 0 * * *';

/** A 10-minute slot and a daily slot as `jobs.schedule` hands them to a handler: the occurrence's ISO 8601 UTC time. */
export const sweepSlot = (ms: number) => iso(Math.floor(ms / (10 * MIN)) * 10 * MIN);
export const daySlot = (ms: number) => iso(Math.floor(ms / DAY) * DAY);

export async function sweep(w: World, at = w.clock.now()): Promise<string> {
  const slot = sweepSlot(at);
  await scheduleOf(w, SWEEP).handler(slot);
  return slot;
}
export async function daily(w: World, at = w.clock.now()): Promise<string> {
  const slot = daySlot(at);
  await scheduleOf(w, DAILY).handler(slot);
  return slot;
}

/** Moves the clock to a day whose date minus 14 days is the 28th or earlier, so an age mark can be placed near it. */
export function safeDay(w: World): void {
  while (new Date(w.clock.now() - 14 * DAY).getUTCDate() > 28) w.clock.advance(DAY);
}

/** A captured payment whose provider created_at puts its age mark at `mark`. */
export async function agedAt(w: World, mark: number): Promise<Paid> {
  const p = await captured(w);
  setProviderPayment(w, p.paymentId, { createdAt: createdAtForMark(mark) });
  return p;
}

/** A fresh name for a fault's trigger and function, so a test can drop it by name (`dropFault`) whether or not it was armed. */
export const faultName = (): string => `f09fault_${Date.now().toString(36)}_${(n++).toString(36)}`;

/** Arms a fault: writes to `table` matching `when` raise until the returned function (or `dropFault`) removes it. */
export async function failWrites(table: string, when = 'true', events = 'update', id = faultName()): Promise<() => Promise<void>> {
  await db.query(`create function ${id}() returns trigger language plpgsql as $$ begin if ${when} then raise exception 'test fault: write refused'; end if; return coalesce(new, old); end $$`);
  await db.query(`create trigger ${id} before ${events} on ${table} for each row execute function ${id}()`);
  return async () => {
    await db.query(`drop trigger ${id} on ${table}`);
    await db.query(`drop function ${id}()`);
  };
}

/** Drops a fault by name; nothing happens if it was never armed. */
export async function dropFault(table: string, id: string): Promise<void> {
  await db.query(`drop trigger if exists ${id} on ${table}`);
  await db.query(`drop function if exists ${id}()`);
}

/** What the payment's state must be for each row state (provider-calls.md §Refunds, "The payment follows its row"). */
export const PAYMENT_FOR_ROW: Record<string, string> = {
  owed: 'refund-owed', refused: 'refund-owed', 'owner-fix': 'refund-owed', stopped: 'refund-owed', closing: 'refund-owed',
  pending: 'refund-pending', processed: 'refunded', 'closed-by-owner': 'refunded-by-owner',
};

// ---------------------------------------------------------------------------------------------------------------
// The owner's call and the alert reasons, as VERIFY.md §Settled interfaces fixes them

/**
 * Why `resolveRefund` refuses, the whole list, checked in this order (the first that applies is the answer; round 2
 * Low 3): `not-found` (no such payment, or it has no refund row); `state` (the row
 * is not `stopped` or `owner-fix`, so neither call is taken); `in-flight` (a refund entry of this row is past its read
 * and its answer not yet recorded, so a close now could be followed by a refund).
 */
export const REFUSALS = ['not-found', 'state', 'in-flight'] as const;

/** A refusal resolves to `{refused: <one of REFUSALS>}` and never throws. Returns the reason. */
export async function expectRefused(call: () => Promise<unknown>, allowed: readonly string[], what: string): Promise<string> {
  let answer: any;
  try {
    answer = await call();
  } catch (e: any) {
    assert.fail(`${what}: resolveRefund threw (${e?.message}); a refusal resolves to {refused: <reason>} and never throws`);
  }
  assert.ok(answer && typeof answer === 'object' && 'refused' in answer, `${what}: resolveRefund answered ${JSON.stringify(answer)}, not {refused: <reason>}`);
  assert.ok(REFUSALS.includes(answer.refused), `${what}: refusal reason ${JSON.stringify(answer.refused)} is not one of ${REFUSALS.join(', ')}`);
  assert.ok(allowed.includes(answer.refused), `${what}: refused for ${answer.refused}, expected ${allowed.join(' or ')}`);
  return answer.refused;
}

/**
 * The owner's last call on a row, as `billing.payment(id).refund.ownerCall` reads it (VERIFY.md §Settled interfaces;
 * p6-f09-05 AC2/AC3 "with the owner's id"): `{ownerId, call: 'reissue' | 'close', at}`, absent until the owner calls.
 */
export async function ownerCallOf(w: World, paymentId: string): Promise<any> {
  const p = await w.billing.payment(paymentId);
  return p?.refund?.ownerCall;
}

/** A success resolves to `{state: <the row's new state>, ...}` with no `refused` key. */
export function expectResolved(answer: any, state: 'owed' | 'closing', what: string): void {
  assert.ok(answer && typeof answer === 'object' && !('refused' in answer), `${what}: resolveRefund answered ${JSON.stringify(answer)}, not a success {state, ...}`);
  assert.equal(answer.state, state, `${what}: a success answers the row's new state`);
}

/** The owner-alert reasons cards 03-05 raise, one per situation; `languages` has `owner-alert.<reason>` in English for each. */
export const REASONS = {
  firstFailure: 'refund-failed',
  firstRefusal: 'refund-refused',
  ownerFix: 'owner-fix',
  stopped: 'stopped',
  owed24h: 'owed-24h',
  closing24h: 'closing-24h',
  closeNoteFound: 'close-note-found',
} as const;
