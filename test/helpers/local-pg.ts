import { createServer } from 'node:net';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** A port nothing listens on now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      s.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Ends the Postgres that the start-up (`register`) started in this process on `dir`, by the pid in its `postmaster.pid`, and removes
 * `dir`. The test process holds the child, so a test that started one must call this before it ends.
 */
export async function stopLocalPg(dir: string): Promise<void> {
  try {
    const pid = Number(readFileSync(join(dir, 'postmaster.pid'), 'utf8').split('\n')[0]);
    if (pid > 0) {
      process.kill(pid, 'SIGINT');
      for (let i = 0; i < 400 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
    }
  } catch {
    // no server was started on this folder
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
