import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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
