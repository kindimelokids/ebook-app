// p6-f08-01, VERIFY.md §Invariants: properties that hold for every link and every moment, not just the AC examples.
// Each names the criterion it generalises (AC1-AC4).
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADDRESS_LIFE_S, AS_SIGNED_IN, AS_VISITOR, FILES, T0, USER_A, WINDOW_MS, askLink, asText, assertServes, changed, download, fetchAddress,
  issueLink, keepVersion, linkRows, now, openLink, redirectOf, refusedReason, resetWorld, setNow, signedInUser, startWorld, stopWorld,
  tableCounts, tokenHashForms,
} from './support.ts';

before(startWorld);
after(stopWorld);
beforeEach(resetWorld);

/** Offsets from issue, in ms, across the edge: served exactly while now − issuedAt < 900 s. */
const OFFSETS = [0, 1, 1_000, 450_000, 898_999, 899_000, 899_999, 900_000, 900_001, 901_000, 3_600_000, 7 * 86_400_000];

test('AC2 invariant — one link opened at every offset is served exactly while now − issuedAt < 900 s, any number of times', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  for (const at of OFFSETS) {
    setNow(T0 + at);
    if (at < WINDOW_MS) await assertServes((await download(token)).res, FILES.middle, `opened ${at} ms after issue`);
    else assert.equal(refusedReason(await openLink(token)), 'expired', `opened ${at} ms after issue`);
  }
});

test('AC1 invariant — every request mints a fresh token: 20 links, 20 rows, 20 distinct tokens and hashes, each its own 900 s', async () => {
  const owner = await signedInUser();
  const versionId = await keepVersion(owner, FILES.empty);
  const links = [];
  for (let i = 0; i < 20; i++) {
    setNow(T0 + i * 30_000);
    links.push({ ...(await issueLink(versionId)), at: T0 + i * 30_000 });
  }
  assert.equal(new Set(links.map((l) => l.token)).size, 20, 'tokens repeat');
  const rows = await linkRows();
  assert.equal(rows.length, 20);
  assert.equal(new Set(rows.map((r) => asText(r.token_hash))).size, 20, 'hashes repeat');
  const stored = new Set(rows.map((r) => asText(r.token_hash)));
  for (const l of links) {
    assert.equal(Date.parse(l.expiresAt), l.at + WINDOW_MS);
    assert.ok([...tokenHashForms(l.token)].some((h) => stored.has(h)), 'every token has its own row');
  }
  // At T0 + 900 s the first link has expired and the second (issued at +30 s) has not.
  setNow(T0 + WINDOW_MS);
  assert.equal(refusedReason(await openLink(links[0].token)), 'expired');
  await assertServes((await download(links[1].token)).res, FILES.empty, 'the second link at 900 s');
});

test('AC1, AC4 invariant — a request writes at most one library_links row and nothing else; a refused one writes nothing', async () => {
  const owner = await signedInUser();
  const mine = await keepVersion(owner, FILES.middle);
  const versionOfA = await keepVersion(USER_A, FILES.middle);
  const cases: [string, () => Promise<Response>, number][] = [
    ['the owner', () => askLink(mine), 1],
    ['user B for A\'s version', () => askLink(versionOfA), 0],
    ['a visitor', () => askLink(mine, AS_VISITOR), 0],
    ['no such version', () => askLink('00000000-0000-4000-8000-000000000000'), 0],
  ];
  for (const [who, ask, rows] of cases) {
    const before = await tableCounts();
    await ask();
    const diff = changed(before, await tableCounts());
    assert.deepEqual(diff, rows ? { library_links: [before.library_links, before.library_links + 1] } : {}, who);
  }
});

test('AC1, AC3 invariant — every opening within the window leads to an address alive at most 60 s that serves the stored bytes', async () => {
  const owner = await signedInUser();
  const files = [FILES.empty, FILES.middle];
  const tokens = [];
  for (const f of files) tokens.push((await issueLink(await keepVersion(owner, f))).token);
  for (const at of [0, 300_000, 899_999]) {
    for (let i = 0; i < files.length; i++) {
      setNow(T0 + at);
      const address = redirectOf(await openLink(tokens[i]));
      const exp = Number(address.searchParams.get('exp'));
      assert.ok(exp - now() / 1000 > 0 && exp - now() / 1000 <= ADDRESS_LIFE_S, `exp ${exp} at ${now()}`);
      await assertServes(await fetchAddress(address), files[i], `file ${i} opened at ${at} ms`);
      setNow(exp * 1000 + 1_000);
      assert.equal((await fetchAddress(address)).status, 403, `file ${i}'s address after its exp`);
    }
  }
});

test('AC2, AC4 invariant — a link\'s answer depends on the token and the time only, never on who opens it', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  for (const at of [0, 899_000, 900_000]) {
    setNow(T0 + at);
    const kinds = [];
    for (const headers of [AS_SIGNED_IN, AS_VISITOR]) {
      const url = redirectOf(await openLink(token, headers));
      kinds.push(url.pathname.startsWith('/blob/library/') ? 'file' : `${url.pathname}${url.search}`);
    }
    assert.equal(kinds[0], kinds[1], `at ${at} ms the owner and a visitor get different answers: ${kinds}`);
  }
});
