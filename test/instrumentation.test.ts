import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from '../src/instrumentation.ts';
import { freePort, stopLocalPg } from './helpers/local-pg.ts';

test('AC3: start-up refuses the local sign-in stand-in unless the app is started in local mode', { timeout: 120_000 }, async () => {
  const was = process.env.APP_MODE;
  const wasDb = { url: process.env.DATABASE_URL, dir: process.env.LOCAL_PG_DIR, port: process.env.LOCAL_PG_PORT };
  const dir = mkdtempSync(join(tmpdir(), 'ebook-instr-'));
  try {
    for (const mode of ['production', 'staging', '']) {
      process.env.APP_MODE = mode;
      await assert.rejects(async () => register(), /stand-in/i, `mode "${mode}"`);
    }
    delete process.env.APP_MODE;
    await assert.rejects(async () => register(), /stand-in/i, 'no mode');
    process.env.APP_MODE = 'local';
    process.env.DATABASE_URL = '';
    process.env.LOCAL_PG_DIR = dir;
    process.env.LOCAL_PG_PORT = String(await freePort());
    await assert.doesNotReject(async () => register());
  } finally {
    await stopLocalPg(dir);
    for (const [key, value] of [['APP_MODE', was], ['DATABASE_URL', wasDb.url], ['LOCAL_PG_DIR', wasDb.dir], ['LOCAL_PG_PORT', wasDb.port]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
