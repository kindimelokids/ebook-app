// p6-f03-17a, written first: the worker entry (`src/worker/index.ts`, ADR 0002 Decision 1(b)) and `npm run dev`'s runner.
// p6-f03-17c: the worker checks its Typst and fonts at start-up, so every worker start here is given the stub Typst
// (`helpers/stub-typst.mjs`) and a temporary font folder, spawned through `helpers/worker-stub-entry.ts`, or in-process with the
// stub's sha256; only the no-Typst start (AC2) runs `src/worker/index.ts` itself.
// p6-f03-17: the worker defines `generation.attempts` and runs an order's one attempt to a kept version or a failure record, on a
// fake text AI behind `fetch` (no paid call) and the placeholder pictures.
// p6-f03-17a.m1-gathered: the tests of the entry's remaining claims (settings read before the database, the runner's SIGINT, the exit
// hook's SIGTERM, the immediate refusal of a probe error, the realpath side of the other-checkout check), at the end of the file.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { makeAi } from '../src/app/ai.ts';
import { databaseUrl, SETUP_MODULES } from '../src/instrumentation.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as images from '../src/modules/images/index.ts';
import { startWorker } from '../src/worker/index.ts';
import { tx } from '../src/modules/db/index.ts';
import * as library from '../src/modules/library/index.ts';
import type { JobSpec, Policy } from '../src/modules/generation/index.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from './helpers/course-book.ts';
import { startTestPg } from './helpers/pg.ts';
import { STUB_TYPST, stubTypstSha256 } from './helpers/worker-stub-entry.ts';
import { freePort, stopLocalPg } from './helpers/local-pg.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = join(root, 'src', 'worker', 'index.ts');
const stubEntry = join(root, 'test', 'helpers', 'worker-stub-entry.ts');
const devRunner = join(root, 'src', 'worker', 'dev.ts');
const KEY = 'sk-test-not-a-real-key';
const READY = /worker ready/;

type Env = Record<string, string | undefined>;

/**
 * Only what a process needs to run, so no key of the shell reaches a child; `NODE_ENV=test` unless the test says otherwise, so that, as
 * under Next, no `.env.local` (the owner's `AI_LIVE=on` and key) is read by a process a test starts.
 */
const bare = (env: Env): NodeJS.ProcessEnv => {
  const all: Env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: 'test', ...env };
  return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined)) as NodeJS.ProcessEnv;
};

/** Font folders made for worker starts, removed when the file's tests end. */
const fontFolders: string[] = [];
after(() => fontFolders.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

/** A temporary font folder holding the course theme's English font files, empty: the stub Typst reads none. */
const stubFonts = (): string => {
  const dir = folder({ 'Charter.ttc': '', 'Avenir Next.ttc': '' });
  fontFolders.push(dir);
  return dir;
};

/** The render settings that point a worker at the stub Typst and a temporary font folder (p6-f03-17c AC3). */
const stubRender = (): Env => ({ RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: stubFonts() });

/**
 * Starts the worker as `npm run dev` does: Node runs the entry file itself, with no loader hook and no bundler. By default that is the
 * stub entry, which runs the real entry's `main` with the stub Typst's sha256, pointed at the stub by the render settings. `nodeArgs`
 * go before the file: only the p6-f02-05a.m2 test gives one, a hook that records what is resolved and changes nothing.
 */
function spawnWorker(cwd: string, env: Env, file: string = stubEntry, nodeArgs: string[] = []) {
  const settings = file === stubEntry ? stubRender() : {};
  const child = spawn(process.execPath, [...nodeArgs, file], { cwd, env: bare({ ...settings, ...env }), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  let gone = false;
  void exited.then(() => (gone = true));
  const ready = async (ms: number): Promise<void> => {
    const until = Date.now() + ms;
    while (!READY.test(output)) {
      if (gone) throw new Error(`the worker exited before it was ready:\n${output}`);
      if (Date.now() > until) throw new Error(`the worker was not ready within ${ms} ms:\n${output}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** SIGTERM, then the exit; a worker that does not end by itself fails the test (and is killed, so nothing is left). */
  const stop = async (ms = 20_000) => {
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    const end = await exited;
    clearTimeout(timer);
    return end;
  };
  return { child, output: () => output, ready, exited, stop, gone: () => gone };
}

async function rows(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(sql)).rows;
  } finally {
    await c.end();
  }
}

/** The modules whose migrations ran, in the order they first ran. */
const setupOrder = async (url: string): Promise<string[]> => {
  const order: string[] = [];
  for (const r of await rows(url, 'select module from db_migrations order by applied_at, file')) if (order[order.length - 1] !== r.module) order.push(String(r.module));
  return order;
};

const folder = (files: Record<string, string> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-worker-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
};

const MODULES = SETUP_MODULES.map((m) => m.split('/')[0]);

test('AC5, AC3: Node starts the worker entry with no bundler or hook; it runs every setup() in order, starts jobs, is ready, and ends by itself on SIGTERM; a second start is ready again', { timeout: 180_000 }, async () => {
  const db = await startTestPg();
  const cwd = folder({ '.env': 'IMAGE_PROVIDER=placeholder\n' });
  try {
    const first = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url });
    try {
      await first.ready(90_000);
    } finally {
      assert.deepEqual(await first.stop(), { code: 0, signal: null }, first.output());
    }
    assert.deepEqual(MODULES, ['metering', 'catalog', 'content-policy', 'orders', 'validator', 'library', 'images', 'generation']);
    assert.deepEqual(await setupOrder(db.url), [...MODULES, 'jobs'], 'not every setup() ran, in order, before jobs started');
    assert.equal((await rows(db.url, "select count(*)::int as n from information_schema.schemata where schema_name = 'pgboss'"))[0].n, 1, 'jobs did not start the runner');
    assert.equal((await rows(db.url, "select count(*)::int as n from pgboss.schedule where name = 'jobs.lost'"))[0].n, 1, 'jobs did not start in the worker role (only a worker schedules the jobs.lost sweep)');
    const applied = (await rows(db.url, 'select count(*)::int as n from db_migrations'))[0].n;

    const second = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url });
    try {
      await second.ready(90_000);
    } finally {
      assert.deepEqual(await second.stop(), { code: 0, signal: null }, second.output());
    }
    assert.equal((await rows(db.url, 'select count(*)::int as n from db_migrations'))[0].n, applied, 'a second start ran a migration again');
  } finally {
    await db.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('p6-f02-05a.m2 AC2, AC3: the worker started by Node itself (no bundler, no .tsx hook) reaches orders through its .tsx-free server.ts and every other module through its index.ts, no internal file, and runs every setup() in order', { timeout: 180_000 }, async () => {
  const db = await startTestPg();
  const cwd = folder({ '.env': 'IMAGE_PROVIDER=placeholder\n' });
  const log = join(cwd, 'resolved.jsonl');
  // A resolve hook that only writes down each import's parent and file: it loads nothing itself and transforms nothing, so no `.tsx`.
  writeFileSync(
    join(cwd, 'record-resolve.mjs'),
    [
      "import { appendFileSync } from 'node:fs';",
      "import { registerHooks } from 'node:module';",
      'registerHooks({',
      '  resolve(specifier, context, nextResolve) {',
      '    const found = nextResolve(specifier, context);',
      "    appendFileSync(process.env.RESOLVE_LOG, JSON.stringify({ parent: context.parentURL ?? null, url: found.url }) + '\\n');",
      '    return found;',
      '  },',
      '});',
      '',
    ].join('\n'),
  );
  try {
    const worker = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url, RESOLVE_LOG: log }, stubEntry, ['--import', pathToFileURL(join(cwd, 'record-resolve.mjs')).href]);
    try {
      await worker.ready(90_000);
    } finally {
      assert.deepEqual(await worker.stop(), { code: 0, signal: null }, worker.output());
    }
    const startUp = new Set([pathToFileURL(entry).href, pathToFileURL(join(root, 'src', 'instrumentation.ts')).href]);
    const modules = pathToFileURL(join(root, 'src', 'modules')).href + '/';
    const resolved = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { parent: string | null; url: string });
    const reached = new Set(resolved.filter((r) => r.parent !== null && startUp.has(r.parent) && r.url.startsWith(modules)).map((r) => r.url.slice(modules.length)));
    assert.ok(reached.has('orders/server.ts'), `the worker's start-up did not reach orders through its server.ts: ${[...reached].join(', ')}`);
    for (const module of SETUP_MODULES.filter((m) => m !== 'orders')) assert.ok(reached.has(`${module}/index.ts`), `${module} was not reached through its index.ts`);
    assert.deepEqual([...reached].filter((file) => file !== 'orders/server.ts' && !/^[a-z-]+\/index\.ts$/.test(file)), [], 'the worker\'s start-up imported a module\'s internal file');
    assert.deepEqual(resolved.filter((r) => r.url.endsWith('.tsx')).map((r) => r.url), [], 'the worker resolved a .tsx file');
    assert.deepEqual(await setupOrder(db.url), [...MODULES, 'jobs'], 'not every setup() ran, in order, before jobs started');
  } finally {
    await db.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('p6-f02-05a.m2 AC1: web and worker share one implementation: orders/index.ts, loaded under the .tsx hook as the web loads it, exports the very setup, createOrders, eraseUser and parseForm of orders/server.ts, none wrapped', async () => {
  const index = await import('../src/modules/orders/index.ts');
  const server = await import('../src/modules/orders/server.ts');
  for (const name of ['setup', 'createOrders', 'eraseUser', 'parseForm'] as const) {
    assert.equal(typeof server[name], 'function', `orders/server.ts does not export ${name}`);
    assert.equal(index[name], server[name], `orders/index.ts's ${name} is not orders/server.ts's: the web would run another ${name} than the worker`);
  }
});

test('AC4: a worker that cannot start says why on stderr and exits non-zero (IMAGE_PROVIDER unset)', { timeout: 60_000 }, async () => {
  const db = await startTestPg();
  const cwd = folder();
  try {
    const worker = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url });
    const end = await Promise.race([worker.exited, new Promise<null>((r) => setTimeout(() => r(null), 30_000))]);
    if (end === null) await worker.stop();
    assert.notEqual(end, null, `the worker kept running without IMAGE_PROVIDER:\n${worker.output()}`);
    assert.equal(end?.code, 1, worker.output());
    assert.match(worker.output(), /IMAGE_PROVIDER/);
    assert.doesNotMatch(worker.output(), READY);
    assert.doesNotMatch(worker.output(), /\n\s+at /, 'a stack trace instead of the message');
  } finally {
    await db.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('p6-f03-17c AC2: the worker entry itself, on a host with no Typst, stops at start-up naming the path looked at and the version wanted, before it opens the database or takes a job', { timeout: 60_000 }, async () => {
  const db = await startTestPg();
  const cwd = folder({ '.env': 'IMAGE_PROVIDER=placeholder\n' });
  const fonts = stubFonts();
  try {
    const missing = join(cwd, 'no-typst-here', 'typst');
    for (const typst of [{ RENDER_TYPST_PATH: missing }, {}] as Env[]) {
      const worker = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url, RENDER_FONT_DIR: fonts, ...typst }, entry);
      const end = await Promise.race([worker.exited, new Promise<null>((r) => setTimeout(() => r(null), 30_000))]);
      if (end === null) await worker.stop();
      assert.equal(end?.code, 1, `the worker kept running with no Typst:\n${worker.output()}`);
      assert.match(worker.output(), /^The worker did not start: The renderer cannot start:/m);
      assert.ok(worker.output().includes(typst.RENDER_TYPST_PATH ?? 'RENDER_TYPST_PATH is not set'), worker.output());
      assert.match(worker.output(), /Typst 0\.15\.1/);
      assert.doesNotMatch(worker.output(), READY);
      assert.doesNotMatch(worker.output(), /\n\s+at /, 'a stack trace instead of the message');
    }
    const tables = await rows(db.url, "select table_schema, table_name from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema')");
    assert.deepEqual(tables, [], 'the worker set up the database before its render check');
  } finally {
    await db.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('AC1: in local mode a worker started before the web process waits for its Postgres, starts none itself, and is ready once the web has started it', { timeout: 180_000 }, async () => {
  const pgDir = join(folder(), 'pg');
  const port = String(await freePort());
  const cwd = folder({ '.env': 'IMAGE_PROVIDER=placeholder\n' });
  const worker = spawnWorker(cwd, { APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: port });
  try {
    await new Promise((r) => setTimeout(r, 2_000));
    assert.equal(worker.gone(), false, `the worker gave up at once:\n${worker.output()}`);
    assert.doesNotMatch(worker.output(), READY);
    assert.equal(existsSync(join(pgDir, 'PG_VERSION')), false, 'the worker started a Postgres of its own');
    // The web process's half: register's databaseUrl starts this checkout's Postgres.
    await databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: port });
    await worker.ready(90_000);
    assert.deepEqual(await worker.stop(), { code: 0, signal: null }, worker.output());
  } finally {
    if (!worker.gone()) await worker.stop();
    await stopLocalPg(pgDir);
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('AC1: the wait is bounded: no Postgres on LOCAL_PG_PORT within the bound is a refusal naming the port and npm run dev', { timeout: 60_000 }, async () => {
  const pgDir = join(folder(), 'pg');
  const port = String(await freePort());
  try {
    const began = Date.now();
    await assert.rejects(databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: port }, { waitMs: 600 }), (e: Error) => {
      assert.match(e.message, new RegExp(`LOCAL_PG_PORT ${port}`));
      assert.match(e.message, /npm run dev/);
      return true;
    });
    assert.ok(Date.now() - began >= 600, 'it did not wait');
    assert.equal(existsSync(join(pgDir, 'PG_VERSION')), false, 'a Postgres was started while waiting');
  } finally {
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
  }
});

/** What `loadEnvFiles(dir)` leaves in a fresh Node process with `env`: the values of `names`. */
function loaded(dir: string, env: Env, names: string[]): Env {
  const code = `const m = await import(${JSON.stringify(entry)}); m.loadEnvFiles(${JSON.stringify(dir)}); console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(names)}.map((n) => [n, process.env[n] ?? null]))));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: bare(env), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const values = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') as Record<string, string | null>;
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null)) as Env;
}

const SETTINGS_FILES = {
  '.env': 'A=env\nB=env\nC=env\nD=env\nE=env\n',
  '.env.development': 'A=development\nB=development\nC=development\nD=development\n',
  '.env.local': 'A=local\nB=local\nC=local\nAI_LIVE=on\nIMAGE_PROVIDER=placeholder\nDEEPSEEK_API_KEY=sk-from-env-local\n',
  '.env.development.local': 'A=development-local\nB=development-local\n',
  '.env.test': 'T=test\nE=test\n',
  '.env.test.local': 'F=test-local\n',
};
const NAMES = ['A', 'B', 'C', 'D', 'E', 'F', 'T', 'AI_LIVE', 'IMAGE_PROVIDER', 'DEEPSEEK_API_KEY'];

test('AC2: under next dev\'s mode the worker reads its settings as next dev does: the shell first, then .env.development.local, .env.local, .env.development, .env', () => {
  const dir = folder(SETTINGS_FILES);
  try {
    assert.deepEqual(loaded(dir, { NODE_ENV: undefined, A: 'shell' }, NAMES), {
      A: 'shell', B: 'development-local', C: 'local', D: 'development', E: 'env', AI_LIVE: 'on', IMAGE_PROVIDER: 'placeholder', DEEPSEEK_API_KEY: 'sk-from-env-local',
    });
    assert.deepEqual(loaded(join(dir, 'missing'), { NODE_ENV: undefined }, NAMES), {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2 (round 1 H1): with NODE_ENV=test the worker reads as Next does in test mode: .env.test.local, .env.test, .env, and never .env.local', () => {
  const dir = folder(SETTINGS_FILES);
  try {
    assert.deepEqual(loaded(dir, { A: 'shell' }, NAMES), { A: 'shell', B: 'env', C: 'env', D: 'env', E: 'test', F: 'test-local', T: 'test' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2 (round 1 H1): a worker a test starts in a folder whose .env.local sets IMAGE_PROVIDER, AI_LIVE=on and a key reads none of them', { timeout: 60_000 }, async () => {
  const db = await startTestPg();
  const cwd = folder({ '.env.local': 'IMAGE_PROVIDER=placeholder\nAI_LIVE=on\nDEEPSEEK_API_KEY=sk-from-env-local\n' });
  try {
    const worker = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url });
    const end = await Promise.race([worker.exited, new Promise<null>((r) => setTimeout(() => r(null), 30_000))]);
    if (end === null) await worker.stop();
    assert.equal(end?.code, 1, `the worker read .env.local under NODE_ENV=test:\n${worker.output()}`);
    assert.match(worker.output(), /IMAGE_PROVIDER is not set/);
  } finally {
    await db.stop();
    rmSync(cwd, { recursive: true, force: true });
  }
});

/**
 * A server on a free port that answers every connection with one Postgres error (`code`), as a cluster does while it starts (57P03),
 * and counts the connections.
 */
async function failingServer(code: string): Promise<{ port: number; connections: () => number; close: () => Promise<void> }> {
  let count = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    count++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => {
      const fields = Buffer.concat([Buffer.from('SFATAL\0'), Buffer.from(`C${code}\0`), Buffer.from('Mthe database system is starting up\0'), Buffer.from([0])]);
      const head = Buffer.alloc(5);
      head.write('E', 0);
      head.writeInt32BE(fields.length + 4, 1);
      socket.end(Buffer.concat([head, fields]));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return {
    port: address.port,
    connections: () => count,
    close: () => new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    }),
  };
}

test('AC1 (round 1 M3): a server still starting up (57P03) is waited for, again and again, not refused as another checkout\'s', { timeout: 60_000 }, async () => {
  const starting = await failingServer('57P03');
  const pgDir = join(folder(), 'pg');
  try {
    await assert.rejects(databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: String(starting.port) }, { waitMs: 1_500 }), (e: Error) => {
      assert.match(e.message, /^No database answered on LOCAL_PG_PORT/);
      return true;
    });
    assert.ok(starting.connections() >= 3, `it asked ${starting.connections()} time(s), so it did not wait`);
  } finally {
    await starting.close();
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
  }
});

test('AC1 (round 1 M3): this checkout\'s Postgres without its database yet (the web between start and create database) is waited for; the database once made is used', { timeout: 120_000 }, async () => {
  const pgDir = join(folder(), 'pg');
  const port = String(await freePort());
  const env = { APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: port };
  try {
    const url = await databaseUrl({ ...env });
    const admin = new URL(url);
    admin.pathname = '/postgres';
    await rows(admin.href, 'drop database ebook');
    let settled = false;
    const waiting = databaseUrl({ ...env }, { waitMs: 60_000 }).finally(() => (settled = true));
    await new Promise((r) => setTimeout(r, 1_500));
    assert.equal(settled, false, 'the worker did not wait for the database to be created');
    await rows(admin.href, 'create database ebook');
    assert.equal(await waiting, url);
  } finally {
    await stopLocalPg(pgDir);
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
  }
});

test('AC1 (round 1 M4): a waiting worker refuses at once a server on LOCAL_PG_PORT whose data is another folder, and writes nothing there', { timeout: 60_000 }, async () => {
  const other = await startTestPg();
  const pgDir = join(folder(), 'mine');
  try {
    const began = Date.now();
    await assert.rejects(
      databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: new URL(other.url).port }, { waitMs: 30_000 }),
      /LOCAL_PG_PORT \d+ is answered by a server that is not this checkout's Postgres \(its data is in /,
    );
    assert.ok(Date.now() - began < 10_000, 'it waited instead of refusing');
    assert.deepEqual(await rows(other.url, "select table_name from information_schema.tables where table_schema = 'public'"), []);
  } finally {
    await other.stop();
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
  }
});

const topicCheck = {
  purpose: 'topic-check' as const,
  tier: 'basic' as const,
  prompt: '- hate: x\n<topic>\n"fine"\n</topic>',
  schema: { type: 'object', properties: { category: { type: 'string' }, kind: { type: 'string' } }, required: ['category', 'kind'], additionalProperties: false },
  costRef: { orderRef: 'o1' },
};

test('AC2: web and worker pick the same text AI for the same settings: the fake in local mode, the provider with AI_LIVE=on and outside local mode', { timeout: 120_000 }, async () => {
  const db = await startTestPg();
  const blobDir = folder();
  try {
    for (const env of [
      { APP_MODE: 'local', DEEPSEEK_API_KEY: KEY },
      { APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY },
      { APP_MODE: 'production', DEEPSEEK_API_KEY: KEY },
    ] as Env[]) {
      const asked = { web: [] as string[], worker: [] as string[] };
      const spy = (who: 'web' | 'worker') =>
        (async (input: unknown) => {
          asked[who].push(String(input));
          return new Response(JSON.stringify({ choices: [{ message: { content: '{"category":"none","kind":"none"}' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
        }) as typeof fetch;
      const record = async () => {};
      const worker = await startWorker(
        { ...env, ...stubRender(), DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir },
        { fetch: spy('worker'), record, engineSha256: stubTypstSha256() },
      );
      try {
        const fromWorker = await worker.ai.complete(topicCheck);
        const fromWeb = await makeAi(env, { fetch: spy('web'), record }).complete(topicCheck);
        assert.deepEqual(fromWorker.json, fromWeb.json, JSON.stringify(env));
        assert.deepEqual(asked.worker, asked.web, JSON.stringify(env));
        assert.equal(asked.worker.length, env.APP_MODE === 'local' && env.AI_LIVE !== 'on' ? 0 : 1, JSON.stringify(env));
      } finally {
        await worker.stop();
      }
    }
  } finally {
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
  }
});

test('AC2, AC3: the started worker has images by setting and blob-store on LOCAL_BLOB_DIR, and lets go of both, the database and jobs when it stops', { timeout: 120_000 }, async () => {
  const db = await startTestPg();
  const blobDir = folder();
  try {
    const worker = await startWorker({ APP_MODE: 'local', ...stubRender(), DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir }, { engineSha256: stubTypstSha256() });
    try {
      assert.equal(await blobs.put('probe', 'one', new Uint8Array([1, 2, 3])), 'created');
      assert.deepEqual([...readFileSync(join(blobDir, 'probe', 'one'))], [1, 2, 3]);
      assert.throws(() => images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' })), /already connected/);
    } finally {
      await worker.stop();
    }
    await assert.rejects(blobs.get('probe', 'one'), /not connected/);
    await assert.rejects(images.presets(), /not connected/);
    const again = await startWorker({ APP_MODE: 'local', ...stubRender(), DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir }, { engineSha256: stubTypstSha256() });
    await again.stop();
  } finally {
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
  }
});

/**
 * A text AI provider answering as the writer and the judge expect, by the prompt it is sent: an outline of two chapters, a sample
 * chapter, the sample back cover, and a judge's report with every score 5 and no kind. It answers both ways a route may ask (content
 * and the strict mode's tool call). No network: the worker reaches it only through the `fetch` the test hands it.
 */
function fakeProvider() {
  const prompts: string[] = [];
  const fetch = (async (_url: unknown, init: { body: string }) => {
    const prompt = String(JSON.parse(init.body).messages[1].content);
    prompts.push(prompt);
    const chapter = /Write chapter (\d+)/.exec(prompt);
    const answer = prompt.includes('You judge one chapter')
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

/** Starts an order's job as `orders` will: its book and `generation.start`, in one db.tx. */
async function startOrderJob(worker: { generation: { start: (spec: JobSpec, policy: Policy) => Promise<string> } }, author: string) {
  const profile = { ...profileOf('en'), pagesOrdered: 24 } as JobSpec['profile'];
  return tx(async () => {
    const bookId = await library.createBook('user-1', profile);
    const spec: JobSpec = { owner: 'orders', ownerRef: 'order-1', userId: 'user-1', bookId, profile, imageCount: 3, chapterCap: 7, presetId: null, author };
    return { bookId, jobId: await worker.generation.start(spec, { maxAttempts: 4, lateAt: new Date(Date.now() + 1_800_000), endAt: new Date(Date.now() + 86_400_000) }) };
  });
}

/** Waits until the job is no longer running, and answers its status. */
async function outcome(worker: { generation: { status: (jobId: string) => Promise<{ state: string } | null> } }, jobId: string, ms: number) {
  const until = Date.now() + ms;
  for (;;) {
    const s = await worker.generation.status(jobId);
    if (s && s.state !== 'running') return s as Record<string, any>;
    if (Date.now() > until) throw new Error(`the job was still running after ${ms} ms: ${JSON.stringify(s)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test('p6-f03-17 AC2: the worker, booted on a fresh database, runs one order job on fakes to a kept version, with no paid call', { timeout: 180_000 }, async () => {
  const db = await startTestPg();
  const blobDir = folder();
  const ai = fakeProvider();
  let renders = 0;
  // The stub Typst draws 2 pages; this render answers N pages, so the book fits at once.
  const render = async (content: Record<string, any>) => (renders++, { bytes: new TextEncoder().encode('%PDF-1.7 fake'), pages: content.profile.pagesOrdered, overflows: [] });
  try {
    const worker = await startWorker(
      { APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY, ...stubRender(), DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir },
      { fetch: ai.fetch, engineSha256: stubTypstSha256(), render },
    );
    try {
      const queue = await rows(db.url, "select retry_limit, retry_delay, expire_seconds, dead_letter from pgboss.queue where name = 'generation.attempts'");
      assert.deepEqual(queue, [{ retry_limit: 2, retry_delay: 0, expire_seconds: 3600, dead_letter: 'jobs.giveup' }], 'generation.attempts as ADR 0002 sets it');
      const { jobId, bookId } = await startOrderJob(worker, 'Asha Rao');
      const s = await outcome(worker, jobId, 120_000);
      assert.equal(s.state, 'succeeded', JSON.stringify(s));
      assert.equal(s.stage, 'ready');
      const kept = await library.version(s.versionId);
      assert.equal(kept?.bookId, bookId);
      assert.equal(kept?.content.cover.author, 'Asha Rao');
      assert.equal(kept?.origin, 'order');
      assert.equal(renders, 1);
      assert.ok(ai.prompts.some((p) => p.includes('You judge one chapter')), 'the AI judge ran');
      assert.ok(existsSync(join(blobDir, 'library')), 'the screen PDF is in the library');
    } finally {
      await worker.stop();
    }
  } finally {
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
  }
});

test('p6-f03-17 AC4: with no render given, the worker hands generation its own Typst render: the stub\'s 2 pages end the job as a page-fit failure', { timeout: 180_000 }, async () => {
  const db = await startTestPg();
  const blobDir = folder();
  const ai = fakeProvider();
  try {
    const worker = await startWorker(
      { APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY, ...stubRender(), DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir },
      { fetch: ai.fetch, engineSha256: stubTypstSha256() },
    );
    try {
      const { jobId, bookId } = await startOrderJob(worker, 'Asha Rao');
      const s = await outcome(worker, jobId, 150_000);
      assert.equal(s.state, 'ended', JSON.stringify(s));
      assert.equal(s.endedReason, 'attempts-failed');
      assert.equal(s.failure.kind, 'page-fit');
      assert.match(s.failure.reason, /has 2 pages/, 'the stub Typst rendered the book');
      assert.deepEqual(await rows(db.url, `select 1 from library_versions where book_id = '${bookId}'`), []);
    } finally {
      await worker.stop();
    }
  } finally {
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
  }
});

/** Runs `runBoth` from dev.ts in a child, with stand-in web and worker scripts, and returns what it printed and how it ended. */
function runDev(dir: string, web: string | null, worker: string, signalAfter?: number | string[], signal: NodeJS.Signals = 'SIGTERM') {
  if (web !== null) writeFileSync(join(dir, 'web.mjs'), web);
  writeFileSync(join(dir, 'worker.mjs'), worker);
  const webCommand = web === null ? `[${JSON.stringify(join(dir, 'no-such-command'))}, []]` : `[process.execPath, ['web.mjs']]`;
  const code = `import(${JSON.stringify(devRunner)}).then((m) => m.runBoth(${webCommand}, [process.execPath, ['worker.mjs']])).then((c) => { process.exitCode = c; });`;
  const child = spawn(process.execPath, ['-e', code], { cwd: dir, env: bare({}), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  // A number is a fixed wait; a list of file names is the stand-ins' own "I am up" files: signal once all exist (the runner has installed
  // its handlers by then, in the tick after it spawned them), or after 15 s at the latest, which the test then fails on.
  const signalTimers: NodeJS.Timeout[] = [];
  if (typeof signalAfter === 'number') signalTimers.push(setTimeout(() => child.kill(signal), signalAfter));
  else if (signalAfter !== undefined) {
    const until = Date.now() + 15_000;
    const poll = () => {
      if (signalAfter.every((f) => existsSync(join(dir, f))) || Date.now() > until) child.kill(signal);
      else signalTimers.push(setTimeout(poll, 25));
    };
    poll();
  }
  const killer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  return new Promise<{ code: number | null; output: string }>((resolve) =>
    child.on('exit', (c) => {
      clearTimeout(killer);
      signalTimers.forEach(clearTimeout);
      resolve({ code: c, output });
    }),
  );
}

// A stand-in web process: runs until SIGTERM, then notes that it was stopped.
const WEB = `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => { writeFileSync('web-stopped', 'yes'); process.exit(0); });
setInterval(() => {}, 1000);
`;

test('AC4: when the worker exits, the dev runner shows its error, stops the web process and exits with the worker\'s code; nothing restarts it', { timeout: 60_000 }, async () => {
  const dir = folder();
  try {
    const worker = `import { appendFileSync } from 'node:fs';
appendFileSync('worker-starts', 'x');
setTimeout(() => { console.error('the worker failed: boom'); process.exit(3); }, 300);
`;
    const run = await runDev(dir, WEB, worker);
    assert.equal(run.code, 3, run.output);
    assert.match(run.output, /the worker failed: boom/);
    assert.match(run.output, /worker stopped/i);
    assert.equal(existsSync(join(dir, 'web-stopped')), true, `the web process was not stopped:\n${run.output}`);
    assert.equal(readFileSync(join(dir, 'worker-starts'), 'utf8'), 'x', 'the worker was started again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC4: SIGTERM to the dev runner stops the web process and the worker, and it ends', { timeout: 60_000 }, async () => {
  const dir = folder();
  try {
    const worker = `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => { writeFileSync('worker-stopped', 'yes'); process.exit(0); });
setInterval(() => {}, 1000);
`;
    const run = await runDev(dir, WEB, worker, 1_000);
    assert.notEqual(run.code, null, run.output);
    assert.equal(existsSync(join(dir, 'web-stopped')), true, `the web process was not stopped:\n${run.output}`);
    assert.equal(existsSync(join(dir, 'worker-stopped')), true, `the worker was not stopped:\n${run.output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC4 (round 1 M2): a web command that cannot start (spawn ENOENT) is reported, and the runner stops the worker and exits non-zero', { timeout: 60_000 }, async () => {
  const dir = folder();
  try {
    const worker = `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => { writeFileSync('worker-stopped', 'yes'); process.exit(0); });
writeFileSync('worker-up', 'yes');
setInterval(() => {}, 1000);
`;
    const run = await runDev(dir, null, worker);
    assert.notEqual(run.code, 0, run.output);
    assert.notEqual(run.code, null, run.output);
    assert.match(run.output, /web process did not start.*ENOENT/);
    assert.doesNotMatch(run.output, /Unhandled 'error' event/);
    if (existsSync(join(dir, 'worker-up'))) assert.equal(existsSync(join(dir, 'worker-stopped')), true, `the worker was left running:\n${run.output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('p6-f03-17a.m1-gathered AC1: with a setting missing (IMAGE_PROVIDER), a worker in local mode with no web running refuses naming it at once, without waiting for or opening any connection to the database', { timeout: 60_000 }, async () => {
  const listening = await failingServer('57P03');
  const pgDir = join(folder(), 'pg');
  const cwd = folder();
  const worker = spawnWorker(cwd, { APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: String(listening.port) });
  try {
    // The wait for the database is 120 s; a refusal that comes after it, or after a probe, is the failure.
    const end = await Promise.race([worker.exited, new Promise<null>((r) => setTimeout(() => r(null), 15_000))]);
    assert.notEqual(end, null, `the worker waited for the database before it read IMAGE_PROVIDER (${listening.connections()} connection(s) made):\n${worker.output()}`);
    assert.equal(end?.code, 1, worker.output());
    assert.match(worker.output(), /IMAGE_PROVIDER is not set/);
    assert.doesNotMatch(worker.output(), /LOCAL_PG_PORT/);
    assert.equal(listening.connections(), 0, 'the worker opened a connection to the database port before it read its settings');
  } finally {
    if (!worker.gone()) await worker.stop();
    await listening.close();
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('p6-f03-17a.m1-gathered AC2: SIGINT sent to the dev runner alone (not its process group) stops the web process and the worker, and the runner ends', { timeout: 60_000 }, async () => {
  const dir = folder();
  try {
    // Each stand-in ends itself after 15 s, so a runner that does not stop them leaves nothing behind for long.
    const web = `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => { writeFileSync('web-stopped', 'yes'); process.exit(0); });
writeFileSync('web-up', 'yes');
setTimeout(() => process.exit(9), 15000);
setInterval(() => {}, 1000);
`;
    const worker = `import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => { writeFileSync('worker-stopped', 'yes'); process.exit(0); });
writeFileSync('worker-up', 'yes');
setTimeout(() => process.exit(9), 15000);
setInterval(() => {}, 1000);
`;
    const run = await runDev(dir, web, worker, ['web-up', 'worker-up'], 'SIGINT');
    assert.equal(run.code, 0, `the runner did not end by itself after SIGINT:\n${run.output}`);
    assert.equal(existsSync(join(dir, 'web-stopped')), true, `the web process was not stopped:\n${run.output}`);
    assert.equal(existsSync(join(dir, 'worker-stopped')), true, `the worker was not stopped:\n${run.output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('p6-f03-17a.m1-gathered AC3: embedded-postgres\'s exit hook turns SIGTERM into exit 143 in any process that imported it, one with its own SIGTERM handler too; the comment at its import says so', { timeout: 60_000 }, async () => {
  const code = `await import('embedded-postgres'); process.once('SIGTERM', () => console.log('own handler')); console.log('imported'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: root, env: bare({}), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
  let gone = false;
  void exited.then(() => (gone = true));
  const killer = setTimeout(() => child.kill('SIGKILL'), 30_000);
  try {
    const until = Date.now() + 20_000;
    while (!/imported/.test(output)) {
      assert.equal(gone, false, `the child ended before it imported embedded-postgres:\n${output}`);
      assert.ok(Date.now() < until, `the child did not import embedded-postgres within 20 s:\n${output}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    child.kill('SIGTERM');
    assert.equal(await exited, 143, output);
  } finally {
    clearTimeout(killer);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  const source = readFileSync(join(root, 'src', 'instrumentation.ts'), 'utf8');
  const comment = /^\s*\/\/ Imported only to start one:.*(?:\n\s*\/\/ .*)*(?=\n[^\n]*import\([^\n]*'embedded-postgres'\))/m.exec(source)?.[0] ?? '';
  assert.match(comment, /143/, 'the comment at the embedded-postgres import does not say the exit code is 143');
  assert.match(comment, /ready worker/, 'the comment does not name the ready worker');
  assert.doesNotMatch(comment, /a waiting worker handles itself/, 'the comment still says the waiting worker handles the SIGTERM itself');
});

/** A server that accepts a connection and closes it at once: what a port held by something that is not Postgres may do. */
async function closingServer(): Promise<{ port: number; connections: () => number; close: () => Promise<void> }> {
  let count = 0;
  const server = createServer((socket) => {
    count++;
    socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { port: address.port, connections: () => count, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('p6-f03-17a.m1-gathered AC4: a probe error that is neither "nothing listens" nor 57P03 (a server that is not Postgres; a Postgres refusing the password) is refused at once, naming LOCAL_PG_PORT', { timeout: 120_000 }, async () => {
  const refusingPassword = await failingServer('28P01');
  const notPostgres = await closingServer();
  const pgDir = join(folder(), 'pg');
  try {
    for (const server of [refusingPassword, notPostgres]) {
      const began = Date.now();
      await assert.rejects(databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: String(server.port) }, { waitMs: 20_000 }), (e: Error) => {
        assert.match(e.message, new RegExp(`^LOCAL_PG_PORT ${server.port} is answered by a server that is not this checkout's Postgres \\(`));
        assert.doesNotMatch(e.message, /No database answered/);
        return true;
      });
      assert.ok(Date.now() - began < 10_000, `it waited ${Date.now() - began} ms instead of refusing at once`);
      assert.equal(server.connections(), 1, 'it asked again instead of refusing at the first answer');
    }
    assert.equal(existsSync(join(pgDir, 'PG_VERSION')), false, 'a Postgres was started while refusing');
  } finally {
    await refusingPassword.close();
    await notPostgres.close();
    rmSync(join(pgDir, '..'), { recursive: true, force: true });
  }
});

test('p6-f03-17a.m1-gathered AC5: the waiting worker accepts this checkout\'s own Postgres reached through another spelling of LOCAL_PG_DIR: a symlink on the worker\'s side, and a symlink on the web\'s side', { timeout: 180_000 }, async () => {
  for (const side of ['worker', 'web'] as const) {
    const base = folder();
    const real = join(base, 'real');
    const link = join(base, 'link');
    mkdirSync(real);
    symlinkSync(real, link);
    const port = String(await freePort());
    const [started, waiting] = side === 'worker' ? [real, link] : [link, real];
    try {
      const url = await databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: started, LOCAL_PG_PORT: port });
      assert.equal(await databaseUrl({ APP_MODE: 'local', LOCAL_PG_DIR: waiting, LOCAL_PG_PORT: port }, { waitMs: 20_000 }), url, `the symlink on the ${side}'s side was refused`);
    } finally {
      await stopLocalPg(real);
      rmSync(base, { recursive: true, force: true });
    }
  }
});
