// p6-f03-12 AC5 (the worker defines and registers generation's queues) and AC6 (web and worker start-up set up validator, library
// and generation after db.connect). Each role is booted against a fresh database and its tables are looked for; nothing here
// reads a key: the one setting the worker is given is a placeholder that is never sent anywhere.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startTestPg, type TestPg } from '../../test/helpers/pg.ts';
import { eventually, sleep } from './support.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));
const started: TestPg[] = [];
const children: ChildProcess[] = [];
after(async () => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  await sleep(500);
  for (const p of started) await p.stop().catch(() => {});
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

test('p6-f03-12 AC5, AC6: the worker entry sets up the same tables, then defines and registers generation.attempts and generation.events with ADR 0002\'s settings', { timeout: 180_000 }, async () => {
  const entry = `${root}src/worker/index.ts`;
  if (!existsSync(entry)) assert.fail('the worker entry src/worker/index.ts does not exist (ADR 0011 Decision 4; p6-f02-11 makes it, p6-f03-12 AC5 and AC6 add generation to it)');
  const testPg = await startTestPg();
  started.push(testPg);
  const child: ChildProcess = spawn(process.execPath, ['--import', './test/helpers/tsx-register.ts', 'src/worker/index.ts'], {
    cwd: root,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_ENV: 'test', DATABASE_URL: testPg.url, APP_MODE: 'local', DEEPSEEK_API_KEY: 'placeholder-never-sent' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let out = '';
  child.stdout?.on('data', (d) => (out += String(d)));
  child.stderr?.on('data', (d) => (out += String(d)));
  try {
    await eventually(`the worker to create ${WANT.join(', ')} (it printed: ${out.slice(-400)})`, async () => {
      if (child.exitCode !== null) assert.fail(`the worker entry exited with ${child.exitCode} before it was ready: ${out.slice(-800)}`);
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
