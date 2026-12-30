import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freePort } from './local-pg.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * `group` is the process group of the server and its worker: `process.kill(-group, 0)` tells whether any is alive.
 * `pgDir` and `pgPort` are the `LOCAL_PG_DIR` and `LOCAL_PG_PORT` the app was given: the Postgres it starts is its child, in `group`.
 */
export type Server = { url: string; group: number; pgDir: string; pgPort: number; log: () => string; stop: () => Promise<void> };

/** Runs `next build` on the checkout from `cwd` and waits for it; it answers its output, which also comes with the error when it fails. */
function build(next: string, env: NodeJS.ProcessEnv, cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [next, 'build', root], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    child.stdout.on('data', (d) => (log += d));
    child.stderr.on('data', (d) => (log += d));
    const patience = setTimeout(() => child.kill('SIGTERM'), 280_000);
    child.once('error', reject);
    child.once('exit', (code) => {
      clearTimeout(patience);
      if (code === 0) resolve(log);
      else reject(new Error(`next build exited with ${code}:\n${log}`));
    });
  });
}

/**
 * Starts the app the way `npm run dev` does, in local mode, on a free port, and waits until it answers.
 * The server runs in its own process group, so that `stop` ends its worker too. A server nobody stopped does not
 * keep the test run alive (the pipes are let go) and is killed when the run ends.
 * The app gets a fresh temporary `LOCAL_PG_DIR`, a free `LOCAL_PG_PORT` and an empty `DATABASE_URL`, so a `DATABASE_URL` in the
 * developer's shell or `.env.local` is never reached (Next's env loading leaves a variable that is set, even to '', alone). The
 * folder is removed by `stop()` and, for an app nobody stopped, when the run ends. `AI_LIVE` and the AI keys are blanked the same way: a shell or
 * `.env.local` setting never makes a test app call a provider; only a test that passes them in `env` opts in (coordinator exception to rule 6, 2026-12-29).
 * With `mode` `'built'` the app is the production one: `next build` runs first (the build starts no database), then `next start`.
 * The build makes the app of the checkout's `.next`, so a test that builds runs alone, as every suite does.
 * Next is given the checkout's folder and run from `cwd`, the checkout by default: another folder is what `next start <appdir>` run from
 * elsewhere does. `log()` is what the build, if any, and the server have printed so far.
 */
export async function startApp(
  env: Record<string, string> = { APP_MODE: 'local' },
  mode: 'dev' | 'built' = 'dev',
  { cwd = root }: { cwd?: string } = {},
): Promise<Server> {
  const port = await freePort();
  const pgPort = await freePort();
  const pgDir = mkdtempSync(join(tmpdir(), 'ebook-app-pg-'));
  const next = fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url));
  const childEnv = { ...process.env, LOCAL_PG_DIR: pgDir, LOCAL_PG_PORT: String(pgPort), DATABASE_URL: '', AI_LIVE: '', AI_API_KEY: '', DEEPSEEK_API_KEY: '', ...env, NEXT_TELEMETRY_DISABLED: '1' };
  let log = '';
  if (mode === 'built') {
    try {
      log = await build(next, childEnv, cwd);
    } catch (e) {
      rmSync(pgDir, { recursive: true, force: true, maxRetries: 5 });
      throw e;
    }
  }
  const child: ChildProcess = spawn(
    process.execPath,
    [next, mode === 'built' ? 'start' : 'dev', root, '-p', String(port), '-H', '127.0.0.1'],
    { cwd, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  const group = child.pid ?? 0;
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-group, signal);
    } catch {
      // the group is already gone
    }
  };
  const groupAlive = () => {
    try {
      process.kill(-group, 0);
      return true;
    } catch {
      return false;
    }
  };
  const removeDir = () => rmSync(pgDir, { recursive: true, force: true, maxRetries: 5 });
  // The Postgres in the group is given the time to shut down: killed with SIGKILL it leaves its shared-memory segment behind, and the
  // machine allows only 32 of them (macOS `kern.sysv.shmmni`), after which no Postgres starts for anyone.
  const GRACE_MS = 10_000;
  const atExit = () => {
    killGroup('SIGINT');
    const sleep = new Int32Array(new SharedArrayBuffer(4));
    for (let waited = 0; waited < GRACE_MS && groupAlive(); waited += 50) Atomics.wait(sleep, 0, 0, 50);
    killGroup('SIGKILL');
    removeDir();
  };
  process.once('exit', atExit);
  child.unref();
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  (child.stdout as Socket | null)?.unref();
  (child.stderr as Socket | null)?.unref();
  const url = `http://127.0.0.1:${port}`;
  const settle = async () => {
    for (let waited = 0; waited < GRACE_MS && groupAlive(); waited += 100) await new Promise((r) => setTimeout(r, 100));
    killGroup('SIGKILL');
    removeDir();
  };
  const stop = () =>
    new Promise<void>((resolve) => {
      process.removeListener('exit', atExit);
      if (child.exitCode !== null) {
        killGroup('SIGTERM');
        return void settle().then(resolve);
      }
      // The child is unref'd, so this timer is what keeps the run alive until it has ended; it also ends a server that ignores SIGTERM.
      const patience = setTimeout(() => killGroup('SIGKILL'), 15_000);
      child.once('exit', () => {
        clearTimeout(patience);
        void settle().then(resolve);
      });
      killGroup('SIGTERM');
    });
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode !== null) {
      await stop();
      throw new Error(`app exited with ${child.exitCode}:\n${log}`);
    }
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`app did not start:\n${log}`);
    }
    try {
      await fetch(`${url}/sign-in`, { redirect: 'manual' });
      return { url, group, pgDir, pgPort, log: () => log, stop };
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
