// p6-f08-01 AC4 (feature-08 AC11-AC13; plan §Library interface rows 1, 4): who may ask for a link. User B and the visitor are made
// by this suite's own setup (support.ts §Who asks), not by a sign-in card's tests (owner-delegated 2026-12-30, recommended option).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN, AS_SIGNED_IN, AS_VISITOR, FILES, T0, USER_A, WINDOW_MS, askLink, assertServes, download, issueLink, keepVersion, libraryDownload,
  linkRows, resetWorld, setNow, signedInUser, startWorld, stopWorld,
} from './support.ts';

before(startWorld);
after(stopWorld);
beforeEach(resetWorld);

const NO_SUCH_VERSION = '00000000-0000-4000-8000-000000000000';

/** Status, content type and body of an answer, so two refusals can be compared whole. */
const whole = async (res: Response) => ({ status: res.status, type: res.headers.get('content-type'), body: await res.text() });

test('AC4 — user B asking for user A\'s version gets 404 {error: not-found}, the same answer as for a version that does not exist', async () => {
  await signedInUser();
  const versionOfA = await keepVersion(USER_A, FILES.middle);
  const answers = [];
  for (const id of [versionOfA, NO_SUCH_VERSION, 'not-a-version-id', '']) answers.push(await whole(await askLink(id, AS_SIGNED_IN)));
  assert.equal(answers[0].status, 404, `B's request answered ${answers[0].status} ${answers[0].body}`);
  assert.deepEqual(JSON.parse(answers[0].body), { error: 'not-found' });
  for (const a of answers.slice(1)) assert.deepEqual(a, answers[0], 'A\'s version cannot be told apart from one that does not exist');
  assert.equal((await linkRows()).length, 0, 'no link was made for B');
});

test('AC4 — a visitor asking for a link answers 401 {error: sign-in}, for an existing version and a missing one alike', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  for (const id of [versionId, NO_SUCH_VERSION]) {
    const res = await askLink(id, AS_VISITOR);
    assert.equal(res.status, 401, `the visitor's request answered ${res.status}`);
    assert.deepEqual(await res.json(), { error: 'sign-in' });
  }
  assert.equal((await linkRows()).length, 0, 'no link was made for a visitor');
});

test('AC4 — a link given in the last 15 minutes still serves a visitor and user B: the link is the permission', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  setNow(T0 + WINDOW_MS - 1_000);
  await assertServes((await download(token, AS_VISITOR)).res, FILES.middle, 'a visitor with a 14-minute-59-second-old link');
  const versionOfA = await keepVersion(USER_A, FILES.empty);
  const forA = await libraryDownload({ userId: USER_A }, versionOfA);
  assert.ok(forA && typeof forA.link === 'string', `A gets a link: ${JSON.stringify(forA)}`);
  await assertServes((await download(forA.link.slice(3), AS_SIGNED_IN)).res, FILES.empty, 'B opening the link A was given');
});

test('AC4 — library.download({userId}) gives the owner a link and answers {refused: not-found} alike for another\'s or no version', async () => {
  const versionOfA = await keepVersion(USER_A, FILES.middle);
  const mine = await libraryDownload({ userId: USER_A }, versionOfA);
  assert.deepEqual(Object.keys(mine).sort(), ['expiresAt', 'link'], JSON.stringify(mine));
  assert.equal(Date.parse(mine.expiresAt), T0 + WINDOW_MS);
  const others = await libraryDownload({ userId: 'user-b-f08' }, versionOfA);
  assert.deepEqual(others, { refused: 'not-found' });
  assert.deepEqual(await libraryDownload({ userId: USER_A }, NO_SUCH_VERSION), others);
  assert.equal((await linkRows()).length, 1, 'a refusal makes no link');
});

test('AC4 — library.download({admin: adminId}, …) gets a link for any user\'s version, recorded as the admin\'s', async () => {
  const versionOfA = await keepVersion(USER_A, FILES.largest);
  const answer = await libraryDownload({ admin: ADMIN }, versionOfA);
  assert.deepEqual(Object.keys(answer).sort(), ['expiresAt', 'link'], JSON.stringify(answer));
  assert.equal(Date.parse(answer.expiresAt), T0 + WINDOW_MS);
  const [row] = await linkRows();
  assert.equal(row.requester_kind, 'admin');
  assert.equal(String(row.requester_id), ADMIN);
  assert.equal(String(row.version_id), versionOfA);
  await assertServes((await download(answer.link.slice(3), AS_VISITOR)).res, FILES.largest, 'the admin\'s link');
  assert.deepEqual(await libraryDownload({ admin: ADMIN }, NO_SUCH_VERSION), { refused: 'not-found' });
});
