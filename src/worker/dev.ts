import { spawn, type ChildProcess } from 'node:child_process';

type Command = [command: string, args: string[]];

/** The web process: `next dev`, found on the PATH `npm run` gives. */
export const WEB: Command = ['next', ['dev']];
/** The worker: its entry file, run by Node itself (no bundler, no loader hook). */
export const WORKER: Command = [process.execPath, ['src/worker/index.ts']];

/** The child's exit code; a child that could not be started (its `'error'`, as a command not found) is reported and counts as 1. */
const exited = (child: ChildProcess, name: string) =>
  new Promise<number>((resolve) => {
    child.on('error', (e) => {
      if (child.pid === undefined) console.error(`The ${name} did not start: ${e.message}`);
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });

/**
 * Runs the web process and the worker side by side, each printing to this terminal (ADR 0002 Decision 1, "one command"). When either
 * exits or cannot be started, the other is stopped with SIGTERM and this returns the exit code of the one that exited first; nothing is restarted (a worker
 * that restarts itself is `p6-f02-11`). SIGTERM or SIGINT to this process stops both.
 */
export async function runBoth(web: Command, worker: Command): Promise<number> {
  const children = { web: spawn(web[0], web[1], { stdio: 'inherit' }), worker: spawn(worker[0], worker[1], { stdio: 'inherit' }) };
  const ends = { web: exited(children.web, 'web process'), worker: exited(children.worker, 'worker') };
  let stopping = false;
  const stopBoth = () => {
    stopping = true;
    for (const child of Object.values(children)) if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  };
  process.on('SIGTERM', stopBoth);
  process.on('SIGINT', stopBoth);
  try {
    const first = await Promise.race([ends.web.then((code) => ({ who: 'web', code })), ends.worker.then((code) => ({ who: 'worker', code }))]);
    if (!stopping) {
      console.error(
        first.who === 'worker'
          ? `The worker stopped (exit code ${first.code}); its error is above. Stopping the web process too.`
          : `The web process stopped (exit code ${first.code}). Stopping the worker too.`,
      );
    }
    stopBoth();
    await Promise.all(Object.values(ends));
    return first.code;
  } finally {
    process.off('SIGTERM', stopBoth);
    process.off('SIGINT', stopBoth);
  }
}

if (import.meta.main) process.exitCode = await runBoth(WEB, WORKER);
