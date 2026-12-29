// p6-f03-17a, written first: the worker entry (`src/worker/index.ts`, ADR 0002 Decision 1(b)) and `npm run dev`'s runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { makeAi } from '../src/app/ai.ts';
import { databaseUrl, SETUP_MODULES } from '../src/instrumentation.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as images from '../src/modules/images/index.ts';
import { loadEnvFiles, startWorker } from '../src/worker/index.ts';
import { startTestPg } from './helpers/pg.ts';
import { freePort, stopLocalPg } from './helpers/local-pg.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = join(root, 'src', 'worker', 'index.ts');
const devRunner = join(root, 'src', 'worker', 'dev.ts');
const KEY = 'sk-test-not-a-real-key';
const READY = /worker ready/;

type Env = Record<string, string | undefined>;

/** Only what a process needs to run, so no key of the shell reaches a child. */
const bare = (env: Env): NodeJS.ProcessEnv => {
  const all: Env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...env };
  return Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined)) as NodeJS.ProcessEnv;
};

/** Starts the worker as `npm run dev` does: Node runs the entry file itself, with no loader hook and no bundler. */
function spawnWorker(cwd: string, env: Env) {
  const child = spawn(process.execPath, [entry], { cwd, env: bare(env), stdio: ['ignore', 'pipe', 'pipe'] });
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
  const cwd = folder({ '.env.local': 'IMAGE_PROVIDER=placeholder\n' });
  try {
    const first = spawnWorker(cwd, { APP_MODE: 'local', DATABASE_URL: db.url });
    try {
      await first.ready(90_000);
    } finally {
      assert.deepEqual(await first.stop(), { code: 0, signal: null }, first.output());
    }
    assert.deepEqual(MODULES, ['metering', 'catalog', 'content-policy', 'orders', 'validator', 'library', 'images']);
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

test('AC1: in local mode a worker started before the web process waits for its Postgres, starts none itself, and is ready once the web has started it', { timeout: 180_000 }, async () => {
  const pgDir = join(folder(), 'pg');
  const port = String(await freePort());
  const cwd = folder({ '.env.local': 'IMAGE_PROVIDER=placeholder\n' });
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

test('AC2: the worker reads its settings as next dev does: the shell first, then .env.development.local, .env.local, .env.development, .env', () => {
  const dir = folder({
    '.env': 'A=env\nB=env\nC=env\nD=env\nE=env\n',
    '.env.development': 'A=development\nB=development\nC=development\nD=development\n',
    '.env.local': 'A=local\nB=local\nC=local\n',
    '.env.development.local': 'A=development-local\nB=development-local\n',
    '.env.test.local': 'F=test\n',
  });
  try {
    const env: Env = { A: 'shell' };
    loadEnvFiles(dir, env);
    assert.deepEqual(env, { A: 'shell', B: 'development-local', C: 'local', D: 'development', E: 'env' });
    const none: Env = {};
    loadEnvFiles(join(dir, 'missing'), none);
    assert.deepEqual(none, {});
  } finally {
    rmSync(dir, { recursive: true, force: true });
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
      const worker = await startWorker({ ...env, DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir }, { fetch: spy('worker'), record });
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
    const worker = await startWorker({ APP_MODE: 'local', DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir });
    try {
      assert.equal(await blobs.put('probe', 'one', new Uint8Array([1, 2, 3])), 'created');
      assert.deepEqual([...readFileSync(join(blobDir, 'probe', 'one'))], [1, 2, 3]);
      assert.throws(() => images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' })), /already connected/);
    } finally {
      await worker.stop();
    }
    await assert.rejects(blobs.get('probe', 'one'), /not connected/);
    await assert.rejects(images.presets(), /not connected/);
    const again = await startWorker({ APP_MODE: 'local', DATABASE_URL: db.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: blobDir });
    await again.stop();
  } finally {
    await db.stop();
    rmSync(blobDir, { recursive: true, force: true });
  }
});

/** Runs `runBoth` from dev.ts in a child, with stand-in web and worker scripts, and returns what it printed and how it ended. */
function runDev(dir: string, web: string, worker: string, signalAfterMs?: number) {
  writeFileSync(join(dir, 'web.mjs'), web);
  writeFileSync(join(dir, 'worker.mjs'), worker);
  const code = `import(${JSON.stringify(devRunner)}).then((m) => m.runBoth([process.execPath, ['web.mjs']], [process.execPath, ['worker.mjs']])).then((c) => { process.exitCode = c; });`;
  const child = spawn(process.execPath, ['-e', code], { cwd: dir, env: bare({}), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  if (signalAfterMs !== undefined) setTimeout(() => child.kill('SIGTERM'), signalAfterMs);
  const killer = setTimeout(() => child.kill('SIGKILL'), 20_000);
  return new Promise<{ code: number | null; output: string }>((resolve) =>
    child.on('exit', (c) => {
      clearTimeout(killer);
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
