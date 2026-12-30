import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { register } from '../src/instrumentation.ts';
import { freePort, stopLocalPg } from './helpers/local-pg.ts';
import { startTestPg } from './helpers/pg.ts';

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

test('AC1, AC6 (m2): start-up in local mode warns once, naming each draft wording in force, and still starts', { timeout: 120_000 }, async () => {
  const was = { mode: process.env.APP_MODE, url: process.env.DATABASE_URL, dir: process.env.LOCAL_PG_DIR, port: process.env.LOCAL_PG_PORT };
  const dir = mkdtempSync(join(tmpdir(), 'ebook-instr-'));
  const warn = mock.method(console, 'warn', () => {});
  try {
    process.env.APP_MODE = 'local';
    process.env.DATABASE_URL = '';
    process.env.LOCAL_PG_DIR = dir;
    process.env.LOCAL_PG_PORT = String(await freePort());
    await assert.doesNotReject(async () => register());
    const text = warn.mock.calls.map((c) => c.arguments.join(' ')).filter((m) => /draft/i.test(m));
    assert.equal(text.length, 1, 'one warning');
    for (const pair of ['medical/en', 'medical/hi', 'legal/en', 'legal/hi', 'financial/en', 'financial/hi']) assert.ok(text[0].includes(pair), pair);
  } finally {
    warn.mock.restore();
    await stopLocalPg(dir);
    for (const [key, value] of [['APP_MODE', was.mode], ['DATABASE_URL', was.url], ['LOCAL_PG_DIR', was.dir], ['LOCAL_PG_PORT', was.port]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('AC1 (m3): start-up refuses to start when the mode read at the draft-wording guard is not local, with a draft wording in force', { timeout: 120_000 }, async () => {
  const was = { mode: process.env.APP_MODE, url: process.env.DATABASE_URL };
  const pg = await startTestPg();
  const warn = mock.method(console, 'warn', () => {});
  try {
    // `register` passes its first check in local mode, then awaits before it reaches the guard; the mode it reads there is read then, not at the start.
    process.env.APP_MODE = 'local';
    process.env.DATABASE_URL = pg.url;
    const started = register();
    process.env.APP_MODE = 'production';
    await assert.rejects(started, /draft/i);
    assert.equal(warn.mock.calls.filter((c) => /draft/i.test(c.arguments.join(' '))).length, 0, 'refused, not warned');
  } finally {
    warn.mock.restore();
    await pg.stop();
    for (const [key, value] of [['APP_MODE', was.mode], ['DATABASE_URL', was.url]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
