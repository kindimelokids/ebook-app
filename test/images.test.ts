// p6-f03-03 AC1, AC3 and AC5, written first: `images` keeps one style guide per book, makes a picture through the adapter, stores it under
// `images/` through `blob-store` at a new key, keeps its asset row and meters one image against the cost ref.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { connect, close, query } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as metering from '../src/modules/metering/index.ts';
import * as images from '../src/modules/images/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let testPg: TestPg;
let dir: string;

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  dir = mkdtempSync(join(tmpdir(), 'ebook-images-blobs-'));
});
after(async () => {
  images.close();
  blobs.close();
  await close();
  await testPg.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await metering.setup();
  await images.setup();
  rmSync(dir, { recursive: true, force: true });
  blobs.close();
  blobs.connect(blobs.localFolder(dir));
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' }));
});

const request = (change: object = {}) => ({ placeRef: 'cover', widthPx: 300, heightPx: 200, description: 'a fox under a tree', attempt: 1, references: [], ...change });
const costRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };

test('AC1: setup is safe to run twice, and presets lists the seeded presets with one marked the default', async () => {
  await images.setup();
  const presets = await images.presets();
  assert.ok(presets.length >= 4 && presets.length <= 6, `${presets.length} presets (4 to 6 at launch, f06 O13)`);
  assert.equal(presets.filter((p) => p.isDefault).length, 1);
  assert.equal(new Set(presets.map((p) => p.presetId)).size, presets.length);
  for (const p of presets) {
    assert.ok(p.name.length > 0);
    assert.equal(p.palette.length, 4);
    for (const colour of p.palette) assert.match(colour, /^#[0-9A-Fa-f]{6}$/);
  }
  assert.equal(new Set(presets.map((p) => p.palette.join())).size, presets.length, 'each preset has its own palette');
});

test('AC1: styleGuide twice for a book leaves one guide, holding the preset and the model placeholder-1', async () => {
  const [first] = await images.presets();
  const a = await images.styleGuide('book-1', first.presetId);
  const b = await images.styleGuide('book-1', first.presetId);
  assert.deepEqual(a, b);
  assert.equal(a.bookId, 'book-1');
  assert.equal(a.presetId, first.presetId);
  assert.equal(a.model, 'placeholder-1');
  assert.equal((await query('select count(*)::int as n from images_guides'))[0].n, 1);
});

test('AC1: two calls at once for one book leave one guide, the same for both, even when both reach the insert together', async () => {
  const presets = await images.presets();
  // The gate: a second connection (`watch` counts the waiters on a third: inside a transaction, pg_stat_activity shows a frozen snapshot) holds a SHARE lock on the guides table. A select is not held up by it, an insert is. Both calls therefore
  // run their existence check (no guide yet), then wait at their insert; only when both wait is the lock let go, so that both really insert.
  const gate = new pg.Client({ connectionString: testPg.url });
  const watch = new pg.Client({ connectionString: testPg.url });
  await gate.connect();
  await watch.connect();
  try {
    await gate.query('begin');
    await gate.query('lock table images_guides in share mode');
    const both = Promise.all([images.styleGuide('book-2', presets[1].presetId), images.styleGuide('book-2', presets[1].presetId)]);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const waiting = (await watch.query("select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query like 'insert into images_guides%'")).rows[0].n;
      if (waiting === 2) break;
      assert.ok(Date.now() < deadline, `${waiting} of 2 calls reached the insert`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await gate.query('commit');
    const [a, b] = await both;
    assert.deepEqual(a, b);
  } finally {
    await gate.query('rollback').catch(() => {});
    await gate.end();
    await watch.end();
  }
  assert.equal((await query('select count(*)::int as n from images_guides where book_id = $1', ['book-2']))[0].n, 1);
});

test('AC1: a book\'s guide is fixed: asking again with another preset answers the first one', async () => {
  const presets = await images.presets();
  const a = await images.styleGuide('book-3', presets[0].presetId);
  const b = await images.styleGuide('book-3', presets[1].presetId);
  assert.equal(b.presetId, a.presetId);
  assert.equal(b.guideId, a.guideId);
});

test('AC1: an order that names no preset gets the default; two books may hold different presets', async () => {
  const presets = await images.presets();
  const fallback = presets.find((p) => p.isDefault)!;
  for (const none of [undefined, null]) assert.equal((await images.styleGuide(`book-none-${none}`, none)).presetId, fallback.presetId);
  const other = presets.find((p) => !p.isDefault)!;
  assert.equal((await images.styleGuide('book-other', other.presetId)).presetId, other.presetId);
});

test('AC1: an unknown preset is refused naming it, and no guide is kept', async () => {
  await assert.rejects(images.styleGuide('book-4', 'no-such-style'), (error: Error) => error instanceof RangeError && error.message.includes('no-such-style'));
  assert.equal((await query('select count(*)::int as n from images_guides'))[0].n, 0);
});

test('AC1: the guide holds the model of the adapter connected when it was made, and keeps it after another is connected', async () => {
  const a = await images.styleGuide('book-5', null);
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_MODEL: 'placeholder-2' }));
  assert.equal((await images.styleGuide('book-5', null)).model, 'placeholder-1');
  assert.equal((await images.styleGuide('book-6', null)).model, 'placeholder-2');
  assert.equal(a.model, 'placeholder-1');
});

test('AC3: a picture made is stored under images/ at a new key through blob-store, with the same bytes returned', async () => {
  const guide = await images.styleGuide('book-1', null);
  const made = await images.make(guide, request(), costRef);
  assert.equal(made.ok, true);
  if (!made.ok) return;
  assert.equal(made.standIn, true);
  const rows = await query('select asset_id, blob_key from images_assets');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].asset_id, made.assetId);
  const stored = await blobs.get('images', rows[0].blob_key as string);
  assert.deepEqual(Buffer.from(stored!), Buffer.from(made.bytes));
  assert.equal((await sharp(made.bytes).metadata()).width, 300);
});

test('AC3: the same request made twice gives the same bytes at two new keys', async () => {
  const guide = await images.styleGuide('book-1', null);
  const a = await images.make(guide, request(), costRef);
  const b = await images.make(guide, request(), costRef);
  assert.ok(a.ok && b.ok);
  if (!a.ok || !b.ok) return;
  assert.deepEqual(Buffer.from(a.bytes), Buffer.from(b.bytes));
  assert.notEqual(a.assetId, b.assetId);
  const keys = (await query('select blob_key from images_assets')).map((r) => r.blob_key as string);
  assert.equal(new Set(keys).size, 2);
  for (const key of keys) assert.ok(await blobs.get('images', key));
});

test('AC3: the asset row holds the description, the stand-in mark, the place, the attempt, the size, the guide and the model', async () => {
  const guide = await images.styleGuide('book-1', null);
  await images.make(guide, request({ placeRef: 'chapter-2.opener', description: 'bees at a hive', attempt: 2, widthPx: 320, heightPx: 180 }), costRef);
  const [row] = await query('select book_id, guide_id, place_ref, attempt, description, stand_in, width_px, height_px, model from images_assets');
  assert.deepEqual(row, { book_id: 'book-1', guide_id: guide.guideId, place_ref: 'chapter-2.opener', attempt: 2, description: 'bees at a hive', stand_in: true, width_px: 320, height_px: 180, model: 'placeholder-1' });
});

test('AC3: metering records one image against the cost ref, at the price per picture (0 by default)', async () => {
  const guide = await images.styleGuide('book-1', null);
  await images.make(guide, request(), costRef);
  const rows = await query('select cost_ref, book_id, kind, units, cost_minor from metering_usage');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].cost_ref, costRef);
  assert.equal(rows[0].book_id, 'book-1');
  assert.equal(rows[0].kind, 'image');
  assert.deepEqual(rows[0].units, { images: 1, standIn: true, model: 'placeholder-1' });
  assert.equal(rows[0].cost_minor, 0);
});

test('AC3: the price per picture, when set, is what metering records for each picture', async () => {
  images.close();
  images.connect(images.settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.04' }));
  const guide = await images.styleGuide('book-1', null);
  await images.make(guide, request(), costRef);
  await images.make(guide, request({ placeRef: 'section-1.1' }), costRef);
  assert.deepEqual((await query('select cost_minor from metering_usage order by id')).map((r) => r.cost_minor), [374, 374]);
});

test('AC3: the asset row and its metering row are kept together or not at all, and the picture stored is taken away again', async () => {
  const inner = blobs.localFolder(dir);
  const removed: string[] = [];
  blobs.close();
  blobs.connect({ ...inner, async remove(prefix, key) { removed.push(`${prefix}/${key}`); return inner.remove(prefix, key); } });
  const guide = await images.styleGuide('book-1', null);
  await query('drop table metering_usage');
  await assert.rejects(images.make(guide, request(), costRef));
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
  assert.equal(removed.length, 1);
  assert.match(removed[0], /^images\/book-1\/[^/]+\.jpg$/);
});

test('AC3: when the clean-up of the stored picture itself fails, make rejects with the database error, not the clean-up\'s', async () => {
  const inner = blobs.localFolder(dir);
  blobs.close();
  blobs.connect({ ...inner, async remove() { throw new Error('the blob store could not remove it'); } });
  const guide = await images.styleGuide('book-1', null);
  await query('drop table metering_usage');
  await assert.rejects(images.make(guide, request(), costRef), (error: Error) => /metering_usage/.test(error.message) && !/blob store/.test(error.message));
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
});

test('AC1: the clean-up error that was swallowed stays on the rejected database error as its cause', async () => {
  const inner = blobs.localFolder(dir);
  const failure = new Error('the blob store could not remove it');
  blobs.close();
  blobs.connect({ ...inner, async remove() { throw failure; } });
  const guide = await images.styleGuide('book-1', null);
  await query('drop table metering_usage');
  await assert.rejects(images.make(guide, request(), costRef), (error: Error) => /metering_usage/.test(error.message) && error.cause === failure);
});

test('AC2: a control character after the drawn words does not refuse the picture; a NUL anywhere still does', async () => {
  const guide = await images.styleGuide('book-1', null);
  const words = Array.from({ length: 26 }, (_, i) => `w${i}`).join(' ');
  const drawn = await images.make(guide, request({ description: `${words} \u0001` }), costRef);
  assert.equal(drawn.ok, true, '26 words then U+0001');
  const eighth = await images.make(guide, request({ description: 'a b c d e f g h\u000Bi' }), costRef);
  assert.equal(eighth.ok, true, 'a vertical tab between the 8th and 9th word');
  const inside = await images.make(guide, request({ description: 'a b\u0001c d' }), costRef);
  assert.equal(inside.ok, false, 'a control character inside the drawn words');
  const nul = await images.make(guide, request({ description: `${words} \u0000` }), costRef);
  assert.equal(nul.ok, false, 'a NUL past the drawn words cannot be stored');
  if (!nul.ok) assert.equal(nul.failure.kind, 'failed');
});

test('AC1: a description with a control character the picture cannot carry answers a typed failure, never a throw, and stores and meters nothing', async () => {
  const guide = await images.styleGuide('book-1', null);
  for (const description of ['ctrl \u0001 char', 'nul \u0000 char', 'bell \u0007 and escape \u001b', 'not a character \uFFFE', 'half a pair \uD800 here']) {
    const made = await images.make(guide, request({ description }), costRef);
    assert.equal(made.ok, false, JSON.stringify(description));
    if (made.ok) continue;
    assert.deepEqual(made.failure, { kind: 'failed', placeRef: 'cover', attempt: 1, reason: made.failure.reason });
    assert.match(made.failure.reason, /description/);
  }
  const bad = await images.make(guide, request({ placeRef: 'cover\u0001' }), costRef);
  assert.equal(bad.ok, false, 'a control character in the place name');
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
  assert.equal((await query('select count(*)::int as n from metering_usage'))[0].n, 0);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : [], [], 'no picture was stored');
});

test('AC1: a place name or a reference name with a character the picture cannot carry answers a typed failure, never a throw, and stores and meters nothing', async () => {
  const guide = await images.styleGuide('book-1', null);
  const asked = [
    request({ placeRef: 'cover\u000B' }),
    request({ placeRef: 'a\u000Cb' }),
    request({ references: [{ kind: 'character', name: 'Ann\u0001' }] }),
    request({ references: [{ kind: 'character', name: 'Ann\u000B' }] }),
  ];
  for (const one of asked) {
    const made = await images.make(guide, one, costRef);
    assert.equal(made.ok, false, JSON.stringify(one));
    if (!made.ok) assert.equal(made.failure.kind, 'failed');
  }
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
  assert.equal((await query('select count(*)::int as n from metering_usage'))[0].n, 0);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()) : [], [], 'no picture was stored');
});

test('AC1: a vertical tab or form feed between the drawn words is white space, never drawn, so the picture is made', async () => {
  const guide = await images.styleGuide('book-1', null);
  for (const description of ['a\u000Bb', 'a\u000Cb', 'a \u000B\u000C b c']) {
    const made = await images.make(guide, request({ description }), costRef);
    assert.equal(made.ok, true, JSON.stringify(description));
  }
});

test('AC1: a description with tabs, newlines and other white space is still drawn', async () => {
  const guide = await images.styleGuide('book-1', null);
  const made = await images.make(guide, request({ description: 'tab\there and\nnewline and\rcarriage return' }), costRef);
  assert.equal(made.ok, true);
});

test('AC3: a request that is not a whole picture size is refused before anything is stored or metered', async () => {
  const guide = await images.styleGuide('book-1', null);
  await assert.rejects(images.make(guide, request({ widthPx: 0 }), costRef), RangeError);
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
  assert.equal((await query('select count(*)::int as n from metering_usage'))[0].n, 0);
});

test('AC5: a place the fake is told to fail on that attempt answers a typed failure, and nothing is stored or metered', async () => {
  images.close();
  images.connect({ adapter: images.fakeAdapter({ failOn: [{ placeRef: 'chapter-1.opener', attempt: 1 }] }), costMinorPerImage: 5 });
  const guide = await images.styleGuide('book-1', null);
  const failed = await images.make(guide, request({ placeRef: 'chapter-1.opener' }), costRef);
  assert.deepEqual(failed, { ok: false, failure: { kind: 'failed', placeRef: 'chapter-1.opener', attempt: 1, reason: 'the test fake was told to fail this place on this attempt' } });
  assert.equal((await query('select count(*)::int as n from images_assets'))[0].n, 0);
  assert.equal((await query('select count(*)::int as n from metering_usage'))[0].n, 0);
  const again = await images.make(guide, request({ placeRef: 'chapter-1.opener', attempt: 2 }), costRef);
  assert.equal(again.ok, true);
  assert.equal((await query('select count(*)::int as n from metering_usage'))[0].n, 1);
});

test('make before connect is refused, naming connect', async () => {
  images.close();
  await assert.rejects(images.styleGuide('book-1', null), /connect/);
});
