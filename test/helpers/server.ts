import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** `group` is the process group of the server and its worker: `process.kill(-group, 0)` tells whether any is alive. */
export type Server = { url: string; group: number; stop: () => Promise<void> };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

/**
 * Starts the app the way `npm run dev` does, in local mode, on a free port, and waits until it answers.
 * The server runs in its own process group, so that `stop` ends its worker too. A server nobody stopped does not
 * keep the test run alive (the pipes are let go) and is killed when the run ends.
 */
export async function startApp(env: Record<string, string> = { APP_MODE: 'local' }): Promise<Server> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    process.execPath,
    [fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url)), 'dev', '-p', String(port), '-H', '127.0.0.1'],
    { cwd: root, env: { ...process.env, ...env, NEXT_TELEMETRY_DISABLED: '1' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true },
  );
  const group = child.pid ?? 0;
  const killGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-group, signal);
    } catch {
      // the group is already gone
    }
  };
  const atExit = () => killGroup('SIGKILL');
  process.once('exit', atExit);
  child.unref();
  let log = '';
  child.stdout?.on('data', (d) => (log += d));
  child.stderr?.on('data', (d) => (log += d));
  (child.stdout as Socket | null)?.unref();
  (child.stderr as Socket | null)?.unref();
  const url = `http://127.0.0.1:${port}`;
  const stop = () =>
    new Promise<void>((resolve) => {
      process.removeListener('exit', atExit);
      if (child.exitCode !== null) {
        killGroup('SIGKILL');
        return resolve();
      }
      child.once('exit', () => {
        killGroup('SIGKILL');
        resolve();
      });
      killGroup('SIGTERM');
    });
  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`app exited with ${child.exitCode}:\n${log}`);
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`app did not start:\n${log}`);
    }
    try {
      await fetch(`${url}/sign-in`, { redirect: 'manual' });
      return { url, group, stop };
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}
