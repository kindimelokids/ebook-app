import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromeCandidates, findChrome, launchChrome } from './helpers/chrome.ts';

test('AC3: no Chrome found: the failure names CHROME_PATH and every place that was looked in', () => {
  assert.throws(
    () => findChrome({}, () => false),
    (e: Error) => {
      assert.match(e.message, /CHROME_PATH/);
      for (const where of chromeCandidates({})) assert.ok(e.message.includes(where), `${where} is not named`);
      return true;
    },
  );
});

test('AC3: CHROME_PATH is tried first, and named when it points at nothing', () => {
  const env = { CHROME_PATH: '/nowhere/chrome' };
  assert.equal(chromeCandidates(env)[0], '/nowhere/chrome');
  assert.throws(() => findChrome(env, () => false), /\/nowhere\/chrome[\s\S]*CHROME_PATH|CHROME_PATH[\s\S]*\/nowhere\/chrome/);
  assert.equal(findChrome(env, (p) => p === '/nowhere/chrome'), '/nowhere/chrome');
});

test('AC3: launching with no Chrome fails with that message, not "Chrome did not start"', async () => {
  const saved = process.env.CHROME_PATH;
  process.env.CHROME_PATH = '/nowhere/chrome';
  try {
    await assert.rejects(launchChrome({ exists: () => false }), /CHROME_PATH/);
  } finally {
    if (saved === undefined) delete process.env.CHROME_PATH;
    else process.env.CHROME_PATH = saved;
  }
});
