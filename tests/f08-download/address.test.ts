// p6-f08-01 AC3 (feature-08 D6, known-issues-f08 l1; plan §Library interface row 5; ADR 0006 Decision 3): the storage address a
// link redirects to lives 60 s from its own making. The 15 minutes bound the opening, so an address made before 900 s serves the
// file whole after 900 s; after its `exp`, or with its `sig`, key or `exp` changed, it answers 403.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADDRESS_LIFE_S, FILES, T0, WINDOW_MS, assertNoFile, assertServes, download, fetchAddress, issueLink, keepVersion, now, redirectOf,
  openLink, resetWorld, setNow, signedInUser, startWorld, stopWorld,
} from './support.ts';

before(startWorld);
after(stopWorld);
beforeEach(resetWorld);

/** Opens the link at `at` ms after T0 and answers the storage address it redirected to, unfetched. */
async function addressAt(token: string, at: number): Promise<URL> {
  setNow(T0 + at);
  return redirectOf(await openLink(token));
}

test('AC3 — the storage address is /blob/library/<key>?exp=<unix seconds>&sig=<64 hex>, alive at most 60 s from the opening', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  const address = await addressAt(token, 899_000);
  assert.match(address.pathname, /^\/blob\/library\/.+/, `the address names the library prefix and the file's key: ${address.pathname}`);
  assert.deepEqual([...address.searchParams.keys()].sort(), ['exp', 'sig'], `exp and sig only: ${address.search}`);
  const exp = address.searchParams.get('exp') ?? '';
  assert.match(exp, /^\d+$/, `exp is whole unix seconds: ${exp}`);
  assert.match(address.searchParams.get('sig') ?? '', /^[0-9a-f]{64}$/, 'sig is a hex HMAC-SHA256');
  const life = Number(exp) - now() / 1000;
  assert.ok(life > 0 && life <= ADDRESS_LIFE_S, `exp is within 60 s of the opening: ${life} s`);
});

test('AC3 — an address made at 899 s, fetched at 930 s (link expired, address alive), serves the 300-page file whole', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.largest));
  const address = await addressAt(token, 899_000);
  setNow(T0 + 930_000);
  assert.ok(now() >= T0 + WINDOW_MS, 'the link itself has expired by now');
  await assertServes(await fetchAddress(address), FILES.largest, 'a download started before the 15 minutes ended');
});

test('AC3 — after its exp the address answers 403 and serves no file', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  const address = await addressAt(token, 899_000);
  const exp = Number(address.searchParams.get('exp')) * 1000;
  for (const at of [exp + 1_000, exp + 60_000, exp + 86_400_000]) {
    setNow(at);
    const res = await fetchAddress(address);
    assert.equal(res.status, 403, `${at - exp} ms after exp`);
    await assertNoFile(res, FILES.middle, `${at - exp} ms after exp`);
  }
});

test('AC3 — an address with its sig, key or exp changed answers 403 while the real one still serves', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  const other = await issueLink(await keepVersion(owner, FILES.largest));
  const address = await addressAt(token, 10_000);
  const otherAddress = await addressAt(other.token, 10_000);
  setNow(T0 + 20_000);
  const sig = address.searchParams.get('sig') ?? '';
  const exp = Number(address.searchParams.get('exp'));
  const edit = (change: (u: URL) => void): URL => {
    const u = new URL(address.href);
    change(u);
    return u;
  };
  const tampered: [string, URL][] = [
    ['sig with one hex digit changed', edit((u) => u.searchParams.set('sig', sig.slice(0, -1) + (sig.endsWith('0') ? '1' : '0')))],
    ['sig removed', edit((u) => u.searchParams.delete('sig'))],
    ['sig empty', edit((u) => u.searchParams.set('sig', ''))],
    ['exp one second later', edit((u) => u.searchParams.set('exp', String(exp + 1)))],
    ['exp a day later', edit((u) => u.searchParams.set('exp', String(exp + 86_400)))],
    ['exp removed', edit((u) => u.searchParams.delete('exp'))],
    ['exp not a number', edit((u) => u.searchParams.set('exp', 'never'))],
    ['the key of another file', edit((u) => (u.pathname = otherAddress.pathname))],
    ['another prefix', edit((u) => (u.pathname = u.pathname.replace(/^\/blob\/library\//, '/blob/images/')))],
    ['the key with a character added', edit((u) => (u.pathname = `${u.pathname}x`))],
  ];
  for (const [what, url] of tampered) {
    const res = await fetchAddress(url);
    assert.equal(res.status, 403, what);
    await assertNoFile(res, [FILES.middle, FILES.largest], what);
  }
  await assertServes(await fetchAddress(address), FILES.middle, 'the untouched address');
});

test('AC3 — each opening makes its own address: one opened at 0 s is dead at 61 s while the link still gives a live one', async () => {
  const owner = await signedInUser();
  const { token } = await issueLink(await keepVersion(owner, FILES.middle));
  const first = await addressAt(token, 0);
  setNow(T0 + 61_000);
  assert.equal((await fetchAddress(first)).status, 403, 'the first address outlived its 60 s');
  const { res } = await download(token);
  await assertServes(res, FILES.middle, 'a second opening within the 15 minutes');
});
