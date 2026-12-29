import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from './helpers/server.ts';

/** The reason the app gave for not starting, or a failure if it started: a server that did start is stopped first. */
async function refusal(env: Record<string, string>): Promise<string> {
  try {
    const app = await startApp(env);
    await app.stop();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  assert.fail(`the app started with ${JSON.stringify(env)}`);
}

test('AC3: the app started in any mode but local does not start, and says why', { timeout: 120_000 }, async () => {
  for (const env of [{ APP_MODE: 'production' }, { APP_MODE: '' }]) {
    assert.match(await refusal(env), /app exited with \d+[\s\S]*stand-in/i, JSON.stringify(env));
  }
});
