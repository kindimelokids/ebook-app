// p6-f03-12 AC5 (the worker defines and registers generation's queues) and AC6 (web and worker start-up set up validator, library
// and generation after db.connect). Each role is booted against a fresh database and its tables are looked for; nothing here
// reads a key: the one setting the worker is given is a placeholder that is never sent anywhere. The worker runs through the stub
// entry (`test/helpers/worker-stub-entry.ts`, as `test/worker-entry.test.ts` runs it) on the stub Typst and a temporary font folder,
// so its render start-up check passes on a host with no Typst and what is tested is generation's part of the start-up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';
import { STUB_TYPST } from '../../test/helpers/worker-stub-entry.ts';
import { eventually, sleep } from './support.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const started: TestPg[] = [];
const children: ChildProcess[] = [];
/** The worker's temporary folders (its working folder and its font folder), removed when the file's tests end. */
const folders: string[] = [];
after(async () => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  await sleep(500);
  for (const p of started) await p.stop().catch(() => {});
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const rows = async (url: string, sql: string): Promise<Record<string, unknown>[]> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(sql)).rows;
  } catch {
    return [];
  } finally {
    await c.end();
  }
};
const tables = async (url: string) => (await rows(url, `select table_name from information_schema.tables where table_schema = 'public'`)).map((r) => String(r.table_name));

const WANT = ['validator_reports', 'library_books', 'library_versions', 'library_seals', 'generation_jobs', 'generation_attempts'];

test('p6-f03-12 AC6: web start-up (register) creates the tables of validator, library and generation on a fresh database', { timeout: 120_000 }, async () => {
  const testPg = await startTestPg();
  started.push(testPg);
  const { register } = await import('../../src/instrumentation.ts');
  const was = { APP_MODE: process.env.APP_MODE, DATABASE_URL: process.env.DATABASE_URL };
  try {
    process.env.APP_MODE = 'local';
    process.env.DATABASE_URL = testPg.url;
    await register();
  } finally {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const names = await tables(testPg.url);
  const missing = WANT.filter((t) => !names.includes(t));
  assert.deepEqual(missing, [], `web start-up did not create ${missing.join(', ')}: it must call validator.setup(), library.setup() and generation.setup() after db.connect (p6-f03-12 AC6)`);
});

const stubEntry = join(root, 'test', 'helpers', 'worker-stub-entry.ts');
const tempFolder = (files: Record<string, string> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-f03-startup-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  folders.push(dir);
  return dir;
};

/**
 * Starts the worker entry on a fresh database with this environment (D1, coordinator 2026-12-30: `src/worker/index.ts`'s own `main`),
 * through the stub entry as `test/worker-entry.test.ts` does (p6-f03-17c AC3): Node runs the file itself, `RENDER_TYPST_PATH` is the
 * stub Typst and `RENDER_FONT_DIR` a temporary folder holding the course theme's English font files, empty (the stub reads none). It
 * runs in an empty temporary folder, so no `.env` file and no blob folder of the repo is read or written.
 */
function startWorker(url: string, extra: Record<string, string>): { child: ChildProcess; output: () => string } {
  const fonts = tempFolder({ 'Charter.ttc': '', 'Avenir Next.ttc': '' });
  const child: ChildProcess = spawn(process.execPath, [stubEntry], {
    cwd: tempFolder(),
    // What master's settings need at start-up: a text-AI key (a placeholder, never sent), the image provider (`placeholder`,
    // `images/settings.ts`) and the renderer's two settings (the stub Typst, the temporary fonts).
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? tmpdir(), NODE_ENV: 'test', DATABASE_URL: url, APP_MODE: 'local',
      DEEPSEEK_API_KEY: 'placeholder-never-sent', RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: fonts, ...extra,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  child.stdout?.on('data', (d) => (out += String(d)));
  child.stderr?.on('data', (d) => (out += String(d)));
  return { child, output: () => out };
}
const needEntry = () => {
  if (!existsSync(`${root}src/worker/index.ts`)) assert.fail('the worker entry src/worker/index.ts does not exist (coordinator decision D1, 2026-12-30; p6-f02-11 makes it, p6-f03-12 AC5 and AC6 add generation to it)');
  if (!existsSync(stubEntry)) assert.fail('the stub worker entry test/helpers/worker-stub-entry.ts does not exist (p6-f03-17c AC3)');
};

test('p6-f03-12 AC5, AC6: the worker entry sets up the same tables, then defines and registers generation.attempts and generation.events with ADR 0002\'s settings', { timeout: 180_000 }, async () => {
  needEntry();
  const testPg = await startTestPg();
  started.push(testPg);
  const { child, output } = startWorker(testPg.url, { IMAGE_PROVIDER: 'placeholder' });
  try {
    await eventually(`the worker to create ${WANT.join(', ')} (it printed: ${output().slice(-400)})`, async () => {
      if (child.exitCode !== null) assert.fail(`the worker entry exited with ${child.exitCode} before it was ready: ${output().slice(-800)}`);
      const names = await tables(testPg.url);
      return WANT.every((t) => names.includes(t));
    }, 90_000, 500);
    const queues = (await rows(testPg.url, `select name, retry_limit, expire_seconds from pgboss.queue where name like 'generation.%' order by name`)).map((r) => `${r.name}:${r.retry_limit}:${r.expire_seconds}`);
    assert.ok(queues.includes('generation.attempts:2:3600'), `generation.attempts (2 crash retries, expiry 3,600 s) is defined by the worker; found ${queues.join(', ')}`);
    assert.ok(queues.includes('generation.events:5000:900'), `generation.events (5,000 tries, expiry 900 s) is defined by the worker; found ${queues.join(', ')}`);
  } finally {
    child.kill('SIGTERM');
  }
});

test('p6-f03-12 AC5: with IMAGE_PROVIDER unset the worker entry stops at start-up and says what to set (the images adapter is chosen from settings)', { timeout: 120_000 }, async () => {
  needEntry();
  const testPg = await startTestPg();
  started.push(testPg);
  const { child, output } = startWorker(testPg.url, {});
  try {
    const code = await eventually('the worker to stop', () => (child.exitCode !== null ? { code: child.exitCode } : null), 90_000, 250);
    assert.notEqual(code.code, 0, 'a worker with no IMAGE_PROVIDER started');
    assert.match(output(), /IMAGE_PROVIDER/, 'the worker did not name the setting that is missing');
    assert.doesNotMatch(output(), /The renderer cannot start|RENDER_TYPST_PATH|RENDER_FONT_DIR/, 'the worker stopped on its render settings, not on IMAGE_PROVIDER: the test must give it the stub Typst and fonts');
  } finally {
    child.kill('SIGTERM');
  }
});
