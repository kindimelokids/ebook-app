import { test, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchChrome, removeProfile, type Browser } from './helpers/chrome.ts';

// bug-test-chrome-close-hang: close() must return in bounded time, signal only the Chrome it spawned,
// and leave nothing that keeps the test process alive. Every process here is a fake Chrome this file starts.

const BOUND_MS = 10_000;
const cleanups: (() => void)[] = [];
after(() => cleanups.splice(0).forEach((f) => f()));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function goneWithin(pid: number, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await sleep(50);
  }
  return !alive(pid);
}

/** 'done' when the promise settles within ms, 'hung' when it does not. */
async function within(p: Promise<unknown>, ms: number): Promise<'done' | 'hung'> {
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<'hung'>((r) => (timer = setTimeout(() => r('hung'), ms)));
  try {
    return await Promise.race([p.then(() => 'done' as const), hung]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A fake Chrome: prints the DevTools line, accepts the socket, writes its pid, and stops by itself after
 * two minutes at most. `ignoreTerm`: SIGTERM does nothing. `helper`: it starts a helper process of its own
 * that keeps the same stderr open, as Chrome's helpers do.
 */
function fakeChrome({ ignoreTerm = false, helper = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-fake-chrome-'));
  const path = join(dir, 'chrome');
  writeFileSync(
    path,
    `#!${process.execPath}
const http = require('node:http'), crypto = require('node:crypto'), fs = require('node:fs'), cp = require('node:child_process');
const dir = ${JSON.stringify(dir)};
fs.writeFileSync(dir + '/chrome.pid', String(process.pid));
if (${ignoreTerm}) process.on('SIGTERM', () => {});
if (${helper}) {
  const h = cp.spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: ['ignore', 'ignore', 'inherit'] });
  fs.writeFileSync(dir + '/helper.pid', String(h.pid));
}
setTimeout(() => process.exit(0), 120000);
const server = http.createServer();
server.on('upgrade', (req, socket) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.on('error', () => {});
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
});
server.listen(0, '127.0.0.1', () => process.stderr.write('DevTools listening on ws://127.0.0.1:' + server.address().port + '/devtools/browser/fake\\n'));
`,
  );
  chmodSync(path, 0o755);
  const pid = (name: string) => {
    const f = join(dir, `${name}.pid`);
    return existsSync(f) ? Number(readFileSync(f, 'utf8')) : undefined;
  };
  cleanups.push(() => {
    const c = pid('chrome');
    if (c && alive(c)) process.kill(c, 'SIGKILL');
    const h = pid('helper');
    if (h && alive(h)) process.kill(h, 'SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  });
  return { path, pid };
}

async function launchFake(path: string): Promise<Browser> {
  const saved = process.env.CHROME_PATH;
  process.env.CHROME_PATH = path;
  try {
    return await launchChrome();
  } finally {
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
  }
}

test('AC1, AC2: a Chrome that ignores SIGTERM: close() resolves within the bound and the Chrome it spawned is gone', async () => {
  const fake = fakeChrome({ ignoreTerm: true });
  const browser = await launchFake(fake.path);
  const pid = fake.pid('chrome')!;
  assert.equal(await within(browser.close(), BOUND_MS), 'done', `close() did not return within ${BOUND_MS} ms`);
  assert.ok(await goneWithin(pid, 2_000), 'the Chrome the helper spawned still runs after close()');
});

test('AC1: a Chrome that is already gone: close() still resolves within the bound', async () => {
  const fake = fakeChrome();
  const browser = await launchFake(fake.path);
  const pid = fake.pid('chrome')!;
  process.kill(pid, 'SIGTERM');
  assert.ok(await goneWithin(pid, 5_000), 'the fake Chrome did not stop on SIGTERM');
  await sleep(500);
  assert.equal(await within(browser.close(), BOUND_MS), 'done', `close() did not return within ${BOUND_MS} ms`);
});

test('AC3: close() leaves a helper process Chrome started alone, and that helper holding stderr does not keep the test process alive', async () => {
  const fake = fakeChrome({ helper: true });
  const script = `import { launchChrome } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'helpers', 'chrome.ts')).href)};
const browser = await launchChrome();
await browser.close();
console.log('closed');`;
  const run = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, CHROME_PATH: fake.path },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  cleanups.push(() => {
    if (run.exitCode === null && run.signalCode === null) run.kill('SIGTERM');
  });
  let out = '';
  run.stdout.on('data', (d) => (out += d));
  const exited = new Promise((r) => run.once('exit', r));
  assert.equal(await within(exited, BOUND_MS), 'done', `the process that called close() did not exit within ${BOUND_MS} ms (printed: ${JSON.stringify(out)})`);
  assert.match(out, /closed/);
  const helper = fake.pid('helper')!;
  assert.ok(alive(helper), 'close() stopped a process the helper did not spawn');
});

// bug-chrome-profile-rm-enotempty: Chrome may still be writing into its profile while it is removed.
const enotempty = () => Object.assign(new Error("ENOTEMPTY, Directory not empty: '/tmp/ebook-chrome-x'"), { code: 'ENOTEMPTY' });

test('AC1, AC2: a profile removal that fails with ENOTEMPTY at first is retried until it succeeds', async () => {
  let calls = 0;
  await removeProfile('/tmp/ebook-chrome-x', () => {
    if (++calls < 3) throw enotempty();
  }, 1);
  assert.equal(calls, 3);
});

test('AC1: a profile still not removable after the retries does not throw', async () => {
  let calls = 0;
  await removeProfile('/tmp/ebook-chrome-x', () => {
    calls++;
    throw enotempty();
  }, 1);
  assert.ok(calls > 1, 'the removal was not retried');
});

test('L1: close() removes the profile through removeProfile, so a failing first removal is retried', async () => {
  const fake = fakeChrome();
  const saved = process.env.CHROME_PATH;
  process.env.CHROME_PATH = fake.path;
  const removed: string[] = [];
  let browser: Browser;
  try {
    browser = await launchChrome({
      rm: (path) => {
        removed.push(path);
        if (removed.length < 2) throw enotempty();
        rmSync(path, { recursive: true, force: true });
      },
    });
  } finally {
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
  }
  assert.equal(await within(browser.close(), BOUND_MS), 'done');
  assert.equal(removed.length, 2, 'close() did not retry the removal through removeProfile');
});

test('L2: when the attempts run out, one warning names the profile and the last error code, and nothing throws', async () => {
  const warnings: string[] = [];
  const warn = mock.method(console, 'warn', (...a: unknown[]) => void warnings.push(a.join(' ')));
  try {
    await removeProfile('/tmp/ebook-chrome-x', () => {
      throw enotempty();
    }, 1, 3);
  } finally {
    warn.mock.restore();
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\/tmp\/ebook-chrome-x/);
  assert.match(warnings[0], /ENOTEMPTY/);
});
