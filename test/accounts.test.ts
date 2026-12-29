import { test } from 'node:test';
import assert from 'node:assert/strict';
import { session, refuseStandInUnlessLocal } from '../src/modules/accounts/index.ts';

const local = { APP_MODE: 'local' };
const req = (headers: Record<string, string> = {}) => new Request('http://localhost/new', { headers });

test('local mode: the fixed local test user is signed in with no cookie', () => {
  const s = session(req(), local);
  assert.deepEqual(s, { userId: 'local-test-user', lang: 'en' });
  assert.deepEqual(session(req(), local), s);
});

test('local mode: a request carrying local_visitor=1 has no session', () => {
  assert.equal(session(req({ cookie: 'local_visitor=1' }), local), null);
  assert.equal(session(req({ cookie: 'a=b; local_visitor=1; lang=hi' }), local), null);
  assert.notEqual(session(req({ cookie: 'local_visitor=0' }), local), null);
});

test('the account language of the local user is the language the page is shown in', () => {
  assert.equal(session(req({ 'accept-language': 'hi-IN,en;q=0.5' }), local)?.lang, 'hi');
  assert.equal(session(req({ 'accept-language': 'fr,hi;q=0.5' }), local)?.lang, 'hi');
  assert.equal(session(req({ 'accept-language': 'fr,de' }), local)?.lang, 'en');
  assert.equal(session(req({ cookie: 'lang=hi', 'accept-language': 'en' }), local)?.lang, 'hi');
});

test('start-up refuses the local sign-in stand-in in any mode but local', () => {
  for (const mode of ['production', 'staging', 'test', 'development', '', 'LOCAL', undefined]) {
    assert.throws(
      () => refuseStandInUnlessLocal({ APP_MODE: mode }),
      /stand-in/i,
      `mode ${String(mode)}`,
    );
  }
  assert.doesNotThrow(() => refuseStandInUnlessLocal(local));
});

test('session itself refuses to answer with the stand-in outside local mode', () => {
  assert.throws(() => session(req(), { APP_MODE: 'production' }), /stand-in/i);
  assert.throws(() => session(req(), {}), /stand-in/i);
});
