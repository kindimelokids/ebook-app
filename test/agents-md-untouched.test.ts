import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startApp } from './helpers/server.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const porcelain = () => execFileSync('git', ['status', '--porcelain', '--', 'AGENTS.md'], { cwd: root, encoding: 'utf8' });

test('starting the app in development leaves the router AGENTS.md exactly as committed', { timeout: 120_000 }, async () => {
  assert.equal(porcelain(), '', 'AGENTS.md was already changed before the app started');
  const app = await startApp();
  try {
    await fetch(`${app.url}/new`);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(porcelain(), '', 'next dev wrote into AGENTS.md');
  } finally {
    await app.stop();
  }
});
