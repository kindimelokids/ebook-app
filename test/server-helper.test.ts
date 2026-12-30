import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp } from './helpers/server.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * Whether a process of `group` is running. One that has ended but that its parent has not yet reaped (a zombie: the server, while the
 * exit hook holds its parent's event loop) is not, though `process.kill(-group, 0)` still finds it on Linux.
 */
function running(group: number): boolean {
  return execFileSync('ps', ['-A', '-o', 'pgid=,stat='], { encoding: 'utf8' })
    .split('\n')
    .some((line) => {
      const [pgid, stat] = line.trim().split(/\s+/);
      return Number(pgid) === group && stat !== undefined && !stat.startsWith('Z');
    });
}

test('AC1: stop() leaves no next process behind, the server and its worker both', { timeout: 150_000 }, async () => {
  const app = await startApp();
  assert.ok(app.group > 0 && alive(-app.group), 'the app is not running as its own process group');
  await app.stop();
  assert.equal(alive(-app.group), false, 'a next process is still running after stop()');
});

test('AC1: a server that a test never stopped neither hangs the run nor outlives it', { timeout: 200_000 }, async () => {
  const probe = fileURLToPath(new URL('./helpers/leak-probe.ts', import.meta.url));
  const run = spawnSync(process.execPath, [probe], { encoding: 'utf8', timeout: 150_000 });
  assert.equal(run.status, 0, `the probe did not end by itself (${run.signal ?? run.status}): ${run.stdout}${run.stderr}`);
  const group = Number(/group (\d+)/.exec(run.stdout)?.[1]);
  assert.ok(group > 0, run.stdout);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(alive(-group), false, 'a next process is still running after the run that started it ended');
});

test('p6-f02-05a.m1 AC3: stop() ends the group gracefully first, and sends no SIGKILL while any of it is alive', { timeout: 150_000 }, async () => {
  const app = await startApp();
  const real = process.kill.bind(process);
  const sent: { signal: string; alive: boolean }[] = [];
  // Every signal to the group is recorded with whether a process of it was running; a SIGKILL is never delivered, a SIGINT (Postgres's
  // fast shutdown) goes in its place, so even a helper that kills at once leaks no shared-memory segment here.
  const spy = mock.method(process, 'kill', (pid: number, signal?: string | number) => {
    if (pid !== -app.group || signal === 0) return real(pid, signal);
    sent.push({ signal: String(signal), alive: running(app.group) });
    return real(pid, signal === 'SIGKILL' ? 'SIGINT' : signal);
  });
  try {
    await app.stop();
  } finally {
    spy.mock.restore();
  }
  assert.equal(alive(-app.group), false, 'the group outlived stop()');
  assert.ok(sent.length > 0, 'stop() sent no signal to the group');
  assert.ok(['SIGTERM', 'SIGINT'].includes(sent[0].signal), `the first signal was ${sent[0].signal}, not a graceful one`);
  assert.deepEqual(sent.filter((s) => s.signal === 'SIGKILL' && s.alive), [], 'a SIGKILL was sent while the group was alive');
});

test('p6-f02-05a.m1 AC3: a server nobody stopped is ended gracefully first when the run ends, with no SIGKILL while any of it is alive', { timeout: 200_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-signals-'));
  const record = join(dir, 'signals');
  const server = new URL('./helpers/server.ts', import.meta.url).href;
  // The same spy as above, in a process that starts the app and ends without stopping it: the exit hook is what signals the group.
  const code = `
    import { execFileSync } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    ${running.toString()}
    const real = process.kill.bind(process);
    process.kill = (pid, signal) => {
      if (pid >= 0 || signal === 0) return real(pid, signal);
      appendFileSync(${JSON.stringify(record)}, signal + ' ' + running(-pid) + '\\n');
      return real(pid, signal === 'SIGKILL' ? 'SIGINT' : signal);
    };
    const { startApp } = await import(${JSON.stringify(server)});
    const app = await startApp();
    console.log('group ' + app.group);
  `;
  try {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 150_000 });
    assert.equal(run.status, 0, `the process did not end by itself (${run.signal ?? run.status}): ${run.stdout}${run.stderr}`);
    const group = Number(/group (\d+)/.exec(run.stdout)?.[1]);
    assert.ok(group > 0, run.stdout);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(alive(-group), false, 'the group outlived the process that started it');
    const sent = readFileSync(record, 'utf8').trim().split('\n').map((line) => ({ signal: line.split(' ')[0], alive: line.split(' ')[1] === 'true' }));
    assert.ok(['SIGTERM', 'SIGINT'].includes(sent[0].signal), `the first signal was ${sent[0].signal}, not a graceful one`);
    assert.deepEqual(sent.filter((s) => s.signal === 'SIGKILL' && s.alive), [], 'a SIGKILL was sent while the group was alive');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
