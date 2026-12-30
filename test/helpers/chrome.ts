import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Where a Chrome is looked for: `CHROME_PATH` first, then the usual places on macOS and on Linux. */
export function chromeCandidates(env: Record<string, string | undefined> = process.env): string[] {
  return [
    ...(env.CHROME_PATH ? [env.CHROME_PATH] : []),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
}

/** The Chrome to run, or an error that says where it was looked for and how to point at one. */
export function findChrome(env: Record<string, string | undefined> = process.env, exists: (path: string) => boolean = existsSync): string {
  const candidates = chromeCandidates(env);
  const found = candidates.find(exists);
  if (!found) {
    throw new Error(`No Chrome found. Set CHROME_PATH to a Chrome or Chromium binary. Looked in:\n  ${candidates.join('\n  ')}`);
  }
  return found;
}

/** How long close() waits after SIGTERM before SIGKILL, and after SIGKILL before it gives up. */
const TERM_GRACE_MS = 3_000;
const KILL_GRACE_MS = 2_000;

/**
 * Stops the Chrome this helper spawned, in bounded time: SIGTERM, then SIGKILL after a grace period, then it
 * gives up. Only `proc` is signalled, through its own handle, and never once it has exited, so a reused pid,
 * Chrome's helper processes and any other Chrome are never touched.
 */
async function stopChild(proc: ChildProcess): Promise<void> {
  const exited = () => proc.exitCode !== null || proc.signalCode !== null;
  if (exited()) return;
  const gone = new Promise<void>((resolve) => proc.once('exit', () => resolve()));
  const exitsWithin = async (ms: number) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
    try {
      return await Promise.race([gone.then(() => true), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  proc.kill('SIGTERM');
  if (await exitsWithin(TERM_GRACE_MS)) return;
  if (!exited()) proc.kill('SIGKILL');
  await exitsWithin(KILL_GRACE_MS);
}

/**
 * Removes the temporary profile. Chrome's helpers may still write into it just after Chrome has gone, so a removal
 * that fails (ENOTEMPTY, EBUSY) is retried a few times; one that still fails is left behind and never fails a test.
 */
export async function removeProfile(
  profile: string,
  rm: (path: string) => void = (p) => rmSync(p, { recursive: true, force: true }),
  delayMs = 200,
  attempts = 10,
): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      rm(profile);
      return;
    } catch (e) {
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, delayMs));
      else console.warn(`chrome helper: left the profile ${profile} behind (${(e as NodeJS.ErrnoException).code ?? 'unknown error'})`);
    }
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

export type Page = {
  open: (url: string) => Promise<void>;
  eval: <T>(js: string) => Promise<T>;
  waitFor: (js: string, ms?: number) => Promise<void>;
};

export type Browser = {
  page: (opts: { width: number; height?: number; acceptLanguage?: string; cookies?: { name: string; value: string; url: string }[] }) => Promise<Page>;
  close: () => Promise<void>;
};

/** Drives headless Chrome over its DevTools socket with Node's own WebSocket: no package. */
export async function launchChrome({ exists, rm }: { exists?: (path: string) => boolean; rm?: (path: string) => void } = {}): Promise<Browser> {
  const chrome = findChrome(process.env, exists);
  const profile = mkdtempSync(join(tmpdir(), 'ebook-chrome-'));
  const proc: ChildProcess = spawn(
    chrome,
    ['--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let startTimer: NodeJS.Timeout | undefined;
  const wsUrl = await new Promise<string>((resolve, reject) => {
    let err = '';
    proc.stderr?.on('data', (d) => {
      err += d;
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
      if (m) resolve(m[1]);
    });
    proc.once('exit', () => reject(new Error(`Chrome exited:\n${err}`)));
    startTimer = setTimeout(() => reject(new Error(`Chrome did not start:\n${err}`)), 30_000);
  }).finally(() => clearTimeout(startTimer));
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('DevTools socket failed'));
  });
  let id = 0;
  const pending = new Map<number, Pending>();
  const listeners: ((m: { method?: string; sessionId?: string }) => void)[] = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id)!;
      pending.delete(m.id);
      if (m.error) p.reject(new Error(JSON.stringify(m.error)));
      else p.resolve(m.result);
    } else listeners.forEach((l) => l(m));
  };
  const send = <T>(method: string, params: object = {}, sessionId?: string) =>
    new Promise<T>((resolve, reject) => {
      const n = ++id;
      pending.set(n, { resolve: resolve as (v: unknown) => void, reject });
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });

  return {
    async page({ width, height = 800, acceptLanguage, cookies = [] }) {
      const { targetId } = await send<{ targetId: string }>('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send<{ sessionId: string }>('Target.attachToTarget', { targetId, flatten: true });
      const s = <T>(method: string, params: object = {}) => send<T>(method, params, sessionId);
      await s('Page.enable');
      await s('Network.enable');
      await s('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      if (acceptLanguage) await s('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 test', acceptLanguage });
      for (const c of cookies) await s('Network.setCookie', c);
      const evalJs = async <T>(js: string): Promise<T> => {
        const r = await s<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
          'Runtime.evaluate',
          { expression: js, returnByValue: true, awaitPromise: true },
        );
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      };
      return {
        async open(url) {
          const loaded = new Promise<void>((resolve) => {
            const l = (m: { method?: string; sessionId?: string }) => {
              if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') {
                listeners.splice(listeners.indexOf(l), 1);
                resolve();
              }
            };
            listeners.push(l);
          });
          await s('Page.navigate', { url });
          await loaded;
        },
        eval: evalJs,
        async waitFor(js, ms = 30_000) {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (await evalJs<boolean>(`Boolean(${js})`)) return;
            await new Promise((r) => setTimeout(r, 100));
          }
          throw new Error(`timed out waiting for: ${js}`);
        },
      };
    },
    async close() {
      ws.close();
      await stopChild(proc);
      // Chrome's own helper processes can hold this pipe open after Chrome has gone; it must not keep the test process alive.
      proc.stderr?.destroy();
      proc.unref();
      await removeProfile(profile, rm);
    },
  };
}
