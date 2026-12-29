import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/server.ts';

test('AC3: the app started in any mode but local does not start, and says why', { timeout: 120_000 }, async () => {
  for (const env of [{ APP_MODE: 'production' }, { APP_MODE: '' }]) {
    await assert.rejects(startApp(env), /app exited with \d+[\s\S]*stand-in/i, JSON.stringify(env));
  }
});
