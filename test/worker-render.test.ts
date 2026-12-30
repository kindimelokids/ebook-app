// p6-f03-17c, written first: the worker builds `render` with the Typst adapter from its settings, exposes it on the started worker,
// and runs `render`'s start-up check before anything else, so a missing or wrong Typst or a missing course-theme font stops it with
// a message naming what is missing. On a host with no Typst the worker is pointed at the stub Typst (`helpers/stub-typst.mjs`); one
// run renders with the real Typst and fonts when RENDER_TYPST_PATH and RENDER_FONT_DIR name them, and says it is skipped otherwise.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import type { BookContent } from '../src/modules/book-model/index.ts';
import * as db from '../src/modules/db/index.ts';
import { startWorker, type Worker } from '../src/worker/index.ts';
import { sampleContent } from './helpers/course-book.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { STUB_TYPST, stubTypstSha256 } from './helpers/worker-stub-entry.ts';

type Env = Record<string, string | undefined>;

const root = join(import.meta.dirname, '..');
const entry = join(root, 'src', 'worker', 'index.ts');
const stubEntry = join(root, 'test', 'helpers', 'worker-stub-entry.ts');
const FONTS = ['Charter.ttc', 'Avenir Next.ttc'];
/** The pinned Typst 0.15.1 binary's sha256 for darwin-x64 (ADR 0003 E19); another platform has none pinned. */
const PINNED_DARWIN_X64 = 'a6fb5786e71f6f95d8323b326353770734c1e4624e7c108783ea578723916b46';
const english = () => sampleContent('en') as unknown as BookContent;

/** Every folder the tests make, removed when they end; real paths, as the worker's own folder is one. */
const made: string[] = [];
const tempDir = (files: Record<string, string> = {}): string => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ebook-worker-render-')));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
};

/** `untouched`: the database each refused start is given, which must stay empty; `testDb`: the one the started workers use. */
let untouched: TestPg;
let testDb: TestPg;
before(async () => {
  untouched = await startTestPg();
  testDb = await startTestPg();
});
after(async () => {
  await untouched?.stop();
  await testDb?.stop();
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A font folder holding `names` of the course theme's font files, empty: the stub Typst reads none. */
const fontFolder = (names: string[] = FONTS): string => tempDir(Object.fromEntries(names.map((name) => [name, ''])));

/** The tables the database holds: none while no worker got past its start-up check. */
async function tables(url: string): Promise<string[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    const r = await c.query("select table_schema || '.' || table_name as t from information_schema.tables where table_schema not in ('pg_catalog', 'information_schema')");
    return r.rows.map((row) => String(row.t));
  } finally {
    await c.end();
  }
}

/**
 * Runs a worker entry in `cwd`, a temporary settings folder whose `.env` the worker reads, with only what a process needs from the
 * shell, and waits for it to end by itself; one still running after the bound is stopped with SIGTERM and fails the test.
 */
async function startRefused(file: string, cwd: string, env: Env = {}, args: string[] = []): Promise<{ code: number | null; output: string }> {
  const all: Env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: 'test', ...env };
  const clean = Object.fromEntries(Object.entries(all).filter((e): e is [string, string] => e[1] !== undefined)) as NodeJS.ProcessEnv;
  const child = spawn(process.execPath, [file, ...args], { cwd, env: clean, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  const end = await Promise.race([exited, new Promise<'running'>((r) => setTimeout(() => r('running'), 30_000))]);
  if (end === 'running') {
    child.kill('SIGTERM');
    await exited;
    assert.fail(`the worker kept running:\n${output}`);
  }
  assert.doesNotMatch(output, /worker ready/);
  assert.doesNotMatch(output, /\n\s+at /, 'a stack trace instead of the message');
  assert.match(output, /^The worker did not start: The renderer cannot start:/m);
  assert.deepEqual(await tables(untouched.url), [], 'the worker set up the database before its render check');
  return { code: end, output };
}

/** A settings folder's `.env`: the image setting the worker needs, the database, and `settings`. */
const dotEnv = (settings: Env): string =>
  Object.entries({ IMAGE_PROVIDER: 'placeholder', APP_MODE: 'local', DATABASE_URL: untouched.url, ...settings })
    .map(([name, value]) => `${name}=${value}\n`)
    .join('');

test('AC2: a binary of another version stops start-up, naming its path, the version wanted and the sha256 expected', { timeout: 60_000 }, async () => {
  const dir = tempDir();
  const other = join(dir, 'typst-0.14.0');
  writeFileSync(other, readFileSync(STUB_TYPST, 'utf8').replace("const VERSION = '0.15.1';", "const VERSION = '0.14.0';"));
  chmodSync(other, 0o755);
  const cwd = tempDir({ '.env': dotEnv({ RENDER_TYPST_PATH: other, RENDER_FONT_DIR: fontFolder() }) });
  const { code, output } = await startRefused(stubEntry, cwd);
  assert.equal(code, 1, output);
  assert.ok(output.includes(other), output);
  assert.match(output, /Typst 0\.15\.1/);
  assert.ok(output.includes(`the sha256 expected is ${stubTypstSha256()}`), output);
});

test('AC2, AC3: the worker entry itself refuses the stub Typst, whatever hash a setting, a settings file or an argument names', { timeout: 60_000 }, async () => {
  const hash = stubTypstSha256();
  const names = ['RENDER_TYPST_SHA256', 'TYPST_SHA256', 'RENDER_SHA256', 'RENDER_ENGINE_SHA256', 'ENGINE_SHA256'];
  const named = Object.fromEntries(names.map((name) => [name, hash]));
  const cwd = tempDir({ '.env': dotEnv({ RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: fontFolder(), ...named }) });
  const { code, output } = await startRefused(entry, cwd, named, [`--engine-sha256=${hash}`, hash]);
  assert.equal(code, 1, output);
  assert.ok(output.includes(STUB_TYPST), output);
  assert.match(output, /Typst 0\.15\.1/);
  if (`${process.platform}-${process.arch}` === 'darwin-x64') assert.ok(output.includes(`the sha256 expected is ${PINNED_DARWIN_X64}`), output);
  else assert.ok(output.includes(`${process.platform}-${process.arch}`), output);
});

test('AC2: a missing course-theme font file stops start-up, naming each file missing where it was looked for', { timeout: 60_000 }, async () => {
  // The font folder is named relative to the settings folder, as an owner may write it; the message names the path looked at.
  const none = tempDir({ '.env': dotEnv({ RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: 'fonts' }), 'fonts/.keep': '' });
  const both = await startRefused(stubEntry, none);
  assert.equal(both.code, 1, both.output);
  for (const name of FONTS) assert.ok(both.output.includes(`The course theme font file ${join(none, 'fonts', name)} is missing.`), both.output);

  const half = fontFolder(['Charter.ttc']);
  const one = await startRefused(stubEntry, tempDir({ '.env': dotEnv({ RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: half }) }));
  assert.equal(one.code, 1, one.output);
  assert.ok(one.output.includes(join(half, 'Avenir Next.ttc')), one.output);
  assert.ok(!one.output.includes(join(half, 'Charter.ttc')), one.output);

  const unset = await startRefused(stubEntry, tempDir({ '.env': dotEnv({ RENDER_TYPST_PATH: STUB_TYPST }) }));
  assert.equal(unset.code, 1, unset.output);
  assert.match(unset.output, /RENDER_FONT_DIR is not set/);
});

/** A port nothing listens on: one the system just gave out and took back. */
async function unusedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

test('AC1 (17c.m1 Low 2): with no Typst and no Postgres, a local worker stops at once with the render message, not after the wait for Postgres', { timeout: 60_000 }, async () => {
  // No DATABASE_URL, local mode, nothing on LOCAL_PG_PORT: `databaseUrl` would wait up to 120 s for the web's Postgres.
  // The render check runs first, so the Typst message comes at once; a check moved after the wait fails here by running past the bound.
  const missing = join(tempDir(), 'no-typst');
  const port = await unusedPort();
  const settings = { IMAGE_PROVIDER: 'placeholder', APP_MODE: 'local', LOCAL_PG_PORT: String(port), RENDER_TYPST_PATH: missing, RENDER_FONT_DIR: fontFolder() };
  const cwd = tempDir({ '.env': Object.entries(settings).map(([name, value]) => `${name}=${value}\n`).join('') });
  const started = Date.now();
  const { code, output } = await startRefused(entry, cwd);
  assert.equal(code, 1, output);
  assert.ok(output.includes(missing), output);
  assert.match(output, /Typst 0\.15\.1/);
  assert.doesNotMatch(output, /LOCAL_PG_PORT/);
  assert.ok(Date.now() - started < 15_000, `the refusal took ${Date.now() - started} ms: it waited for Postgres first`);
});

/** Starts the worker in this process, in `mode`, pointed at `typst` and `fonts`; `engineSha256` only for the stub. */
const startIn = (mode: 'local' | 'production', settings: Env, engineSha256?: string): Promise<Worker> =>
  startWorker(
    { APP_MODE: mode, DEEPSEEK_API_KEY: 'sk-test-not-a-real-key', DATABASE_URL: testDb.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: tempDir(), ...settings },
    engineSha256 === undefined ? {} : { engineSha256 },
  );

test('AC1, AC3: in either mode the started worker exposes render, the Typst adapter its settings point at: a Course book renders to the stub\'s PDF and page count, metered, and never inside a db.tx', { timeout: 120_000 }, async () => {
  for (const mode of ['local', 'production'] as const) {
    const worker = await startIn(mode, { RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: fontFolder() }, stubTypstSha256());
    try {
      const costRef = { bookId: `book-${mode}`, jobId: 'job-1', attempt: 1 };
      const made = await worker.render(english(), 'screen', { costRef });
      assert.equal(Buffer.from(made.bytes.subarray(0, 5)).toString('latin1'), '%PDF-', mode);
      assert.equal(made.pages, 2, `the stub Typst writes 2 pages (${mode})`);
      assert.deepEqual(made.overflows, [], mode);
      const metered = await db.query('select kind, units from metering_usage where book_id = $1', [costRef.bookId]);
      assert.deepEqual(metered, [{ kind: 'render', units: { format: 'screen', pages: 2 } }], mode);
      await assert.rejects(
        db.tx(() => worker.render(english(), 'screen', { costRef })),
        /outside any db\.tx/,
      );
    } finally {
      await worker.stop();
    }
  }
});

/** A copy of the stub Typst that also appends each call's arguments, one JSON line, to `log`; the copy's own sha256 is what the check expects. */
function recordingTypst(log: string): { path: string; sha256: string } {
  const text = readFileSync(STUB_TYPST, 'utf8').replace(
    "const VERSION = '0.15.1';",
    `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nconst VERSION = '0.15.1';`,
  );
  const path = join(tempDir(), 'typst-recording.mjs');
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return { path, sha256: createHash('sha256').update(text).digest('hex') };
}

test('AC2 (17c.m1 Low 3): the started worker\'s render runs the Typst at RENDER_TYPST_PATH, compile and eval, with the theme font folder', { timeout: 120_000 }, async () => {
  const log = join(tempDir(), 'calls.log');
  const typst = recordingTypst(log);
  const fonts = fontFolder();
  const worker = await startIn('local', { RENDER_TYPST_PATH: typst.path, RENDER_FONT_DIR: fonts }, typst.sha256);
  try {
    const made = await worker.render(english(), 'screen', { costRef: { bookId: 'book-recording', jobId: 'job-1', attempt: 1 } });
    assert.equal(made.pages, 2);
    assert.ok(existsSync(log), 'the binary at RENDER_TYPST_PATH was never run: render is not the Typst adapter');
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[]);
    for (const verb of ['compile', 'eval']) {
      const call = calls.find((args) => args[0] === verb);
      assert.ok(call, `the binary at RENDER_TYPST_PATH was never asked to ${verb}: ${JSON.stringify(calls)}`);
      assert.equal(call[call.indexOf('--font-path') + 1], fonts, `${verb} was not given the theme font folder`);
    }
  } finally {
    await worker.stop();
  }
});

/** Why the real-Typst run is skipped on this host, or false when the real Typst and fonts are named. */
const realAbsent = process.env.RENDER_TYPST_PATH && process.env.RENDER_FONT_DIR
  ? false
  : 'RENDER_TYPST_PATH and RENDER_FONT_DIR do not name the real Typst 0.15.1 and the course theme fonts on this host (the owner\'s one-time step, milestones §A)';

test('AC3: with the real Typst 0.15.1 and the course theme fonts, the started worker renders a Course book to a PDF with its page count', { timeout: 120_000, skip: realAbsent }, async () => {
  const worker = await startIn('local', { RENDER_TYPST_PATH: process.env.RENDER_TYPST_PATH, RENDER_FONT_DIR: process.env.RENDER_FONT_DIR });
  try {
    const made = await worker.render(english(), 'screen', { costRef: { bookId: 'book-real', jobId: 'job-1', attempt: 1 } });
    assert.equal(Buffer.from(made.bytes.subarray(0, 5)).toString('latin1'), '%PDF-');
    assert.ok(made.pages >= 1, `${made.pages} pages`);
  } finally {
    await worker.stop();
  }
});
