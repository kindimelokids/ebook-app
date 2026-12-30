// p6-f08-01 AC1, AC2 (feature-08 AC7-AC10; plan §Library interface rows 1-4): the owner's 15-minute link to a version's
// screen PDF, its one `library_links` row, its redirect to the stored bytes, and its refusals after 900 s or for a bad token.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  AS_SIGNED_IN, AS_VISITOR, FILES, T0, WINDOW_MS, askLink, asText, assertNoFile, assertServes, changed, download, issueLink, keepVersion,
  linkOf, linkRows, msOf, openLink, redirectOf, refusedReason, resetWorld, setNow, signedInUser, startWorld, stopWorld, tableCounts,
  tokenHashForms,
} from './support.ts';

before(startWorld);
after(stopWorld);
beforeEach(resetWorld);

test('AC1 — the signed-in owner gets 200 {link: /d/<token>, expiresAt} with expiresAt 900 s after issue on the app clock', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  setNow(T0 + 1_234); // issue off a whole second: expiresAt keeps the issue's own instant
  const res = await askLink(versionId);
  assert.equal(res.status, 200, `asking for the link answered ${res.status}`);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  const body = await res.clone().json();
  assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'link'], `the answer is exactly {link, expiresAt}: ${JSON.stringify(body)}`);
  const { token, expiresAt } = await linkOf(res);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/, 'the token is 32 random bytes in base64url (plan row 3)');
  assert.match(expiresAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/, `expiresAt is an ISO 8601 UTC time: ${expiresAt}`);
  assert.equal(Date.parse(expiresAt), T0 + 1_234 + WINDOW_MS, 'expiresAt is issue + 900 s on library\'s clock');
});

test('AC1 — one library_links row holds the token\'s SHA-256, never the token, for this version, the screen format and its owner', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  const { token, expiresAt } = await issueLink(versionId);
  const rows = await linkRows();
  assert.equal(rows.length, 1, `one row per link: ${rows.length}`);
  const row = rows[0];
  assert.ok(tokenHashForms(token).has(asText(row.token_hash)), `token_hash is the token's SHA-256: ${asText(row.token_hash)}`);
  for (const [column, value] of Object.entries(row)) {
    assert.ok(!asText(value).includes(token), `library_links.${column} holds the token itself`);
    if (Buffer.isBuffer(value)) assert.notDeepEqual(value, Buffer.from(token, 'base64url'), `library_links.${column} holds the token's bytes`);
  }
  assert.equal(String(row.version_id), versionId);
  assert.equal(row.format, 'screen');
  assert.equal(row.requester_kind, 'user');
  assert.equal(String(row.requester_id), owner);
  assert.equal(msOf(row.issued_at), T0, 'issued_at is the app clock at issue, not the database\'s');
  assert.equal(msOf(row.expires_at), Date.parse(expiresAt));
});

test('AC1 — asking for a link writes nothing but its library_links row: no billing row, no charge, credit or count', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  const before = await tableCounts();
  assert.ok(Object.keys(before).some((t) => t.startsWith('billing')), 'billing\'s tables exist, so a charge would be seen');
  const { token } = await issueLink(versionId);
  await download(token);
  await download(token);
  assert.deepEqual(changed(before, await tableCounts()), { library_links: [0, 1] }, 'one link row and nothing else, opened twice');
});

for (const [name, file] of Object.entries(FILES)) {
  test(`AC1 — GET /d/<token> answers 302 to a storage address that serves the stored bytes unchanged (${name} file, ${file.length} bytes)`, async () => {
    const owner = await signedInUser();
    const versionId = await keepVersion(owner, file, name === 'middle' ? 'hi' : 'en');
    const { token } = await issueLink(versionId);
    const { res } = await download(token);
    await assertServes(res, file, `the ${name} file`);
  });
}

test('AC2 — the link opened at 899 s serves the file; at 900 s and after it answers 302 /link-refused?reason=expired with no file', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  const { token } = await issueLink(versionId);
  setNow(T0 + 899_000);
  await assertServes((await download(token)).res, FILES.middle, 'at 899 s');
  for (const at of [900_000, 900_001, 3_600_000, 30 * 86_400_000]) {
    setNow(T0 + at);
    const res = await openLink(token);
    assert.equal(refusedReason(res.clone()), 'expired', `at ${at} ms`);
    assert.equal(redirectOf(res.clone()).search, '?reason=expired', `the expired page's address is /link-refused?reason=expired, at ${at} ms`);
    await assertNoFile(res, FILES.middle, `at ${at} ms`);
  }
});

test('AC2 — an expired link is refused alike for the owner and a visitor: anyone who opens it gets the expired page', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  const { token } = await issueLink(versionId);
  setNow(T0 + WINDOW_MS);
  for (const headers of [AS_SIGNED_IN, AS_VISITOR]) assert.equal(refusedReason(await openLink(token, headers)), 'expired');
});

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * The real token with its last character changed so that its decoded bytes always differ. A 43-character token's last character
 * carries 4 bits of the 32 bytes and 2 unused low bits; changing only those (`A` to `B`) decodes to the same bytes. So the top bit of
 * the character's 6 is flipped, which is always one of the 4 kept.
 */
const lastCharChanged = (real: string): string => real.slice(0, -1) + B64URL[B64URL.indexOf(real.slice(-1)) ^ 0b100000];

/** Tokens that are not a link: unknown, near misses of a real one, and malformed (wrong length, alphabet, unicode, huge, injection). */
const badTokens = (real: string): [string, string][] => [
  ['an unknown well-formed token', randomBytes(32).toString('base64url')],
  ['the real token with its last character changed', lastCharChanged(real)],
  ['the real token upper-cased', real.toUpperCase() === real ? real.toLowerCase() : real.toUpperCase()],
  ['the real token cut by one character', real.slice(0, -1)],
  ['the real token with one character more', `${real}A`],
  ['a short word', 'abc'],
  ['base64 with + / =', `${'A'.repeat(40)}+/=`],
  ['a path', '../../library/x.pdf'],
  ['unicode', 'टोकन-✓-ü'],
  ['10,000 characters', 'A'.repeat(10_000)],
  ['an SQL fragment', `'; drop table library_links; --`],
  ['a NUL byte', `${'A'.repeat(21)}\u0000${'A'.repeat(21)}`],
  ['the token\'s SHA-256 (what the database holds)', [...tokenHashForms(real)][0]],
];

test('AC2 — an unknown or malformed token answers 302 /link-refused?reason=invalid and serves no file', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.middle);
  const { token } = await issueLink(versionId);
  setNow(T0 + 60_000);
  const bads = badTokens(token);
  // Self-check: no fixture may name the real link, as text or as its decoded bytes (token_hash may be the SHA-256 of either).
  for (const [what, bad] of bads) {
    assert.notEqual(bad, token, `fixture self-check: ${what} is the real token`);
    assert.notDeepEqual(Buffer.from(bad, 'base64url'), Buffer.from(token, 'base64url'), `fixture self-check: ${what} decodes to the real token's bytes`);
  }
  for (const [what, bad] of bads) {
    const res = await openLink(bad);
    assert.equal(refusedReason(res.clone()), 'invalid', what);
    assert.equal(redirectOf(res.clone()).search, '?reason=invalid', what);
    await assertNoFile(res, FILES.middle, what);
  }
  assert.equal((await linkRows()).length, 1, 'refused tokens leave the links as they were');
});
