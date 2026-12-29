import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../src/instrumentation.ts';

test('AC3: start-up refuses the local sign-in stand-in unless the app is started in local mode', async () => {
  const was = process.env.APP_MODE;
  try {
    for (const mode of ['production', 'staging', '']) {
      process.env.APP_MODE = mode;
      await assert.rejects(async () => register(), /stand-in/i, `mode "${mode}"`);
    }
    delete process.env.APP_MODE;
    await assert.rejects(async () => register(), /stand-in/i, 'no mode');
    process.env.APP_MODE = 'local';
    await assert.doesNotReject(async () => register());
  } finally {
    if (was === undefined) delete process.env.APP_MODE;
    else process.env.APP_MODE = was;
  }
});
