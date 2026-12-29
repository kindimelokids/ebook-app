// p6-f03-02 AC5, written first: `blob-store`'s local-folder adapter never overwrites, returns the bytes, and is the only reader of its folder.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as blobs from '../src/modules/blob-store/index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ebook-blobs-'));
  blobs.connect(blobs.localFolder(dir));
});
afterEach(() => {
  blobs.close();
  rmSync(dir, { recursive: true, force: true });
});

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (b: Uint8Array | null) => (b === null ? null : new TextDecoder().decode(b));

test('AC5: put answers created, and get returns the bytes put', async () => {
  assert.equal(await blobs.put('library', 'book-1/a.pdf', bytes('first'), { cacheMaxAge: 60 }), 'created');
  assert.equal(text(await blobs.get('library', 'book-1/a.pdf', { fresh: true })), 'first');
  assert.deepEqual([...(await blobs.get('library', 'book-1/a.pdf'))!], [...bytes('first')], 'the bytes are the bytes, with or without fresh');
});

test('AC5: put to a key already used answers exists and never overwrites', async () => {
  await blobs.put('library', 'k.pdf', bytes('first'));
  assert.equal(await blobs.put('library', 'k.pdf', bytes('second, longer than the first')), 'exists');
  assert.equal(text(await blobs.get('library', 'k.pdf')), 'first');
});

test('AC5: two puts to one key at once: one created, one exists, and the file is whole', async () => {
  const big = (c: string) => new Uint8Array(300_000).fill(c.charCodeAt(0));
  const answers = await Promise.all([blobs.put('library', 'race.bin', big('a')), blobs.put('library', 'race.bin', big('b'))]);
  assert.deepEqual([...answers].sort(), ['created', 'exists']);
  const got = (await blobs.get('library', 'race.bin'))!;
  assert.equal(got.length, 300_000);
  assert.ok(got.every((b) => b === got[0]), 'the file holds one writer\'s bytes, not a mix');
});

test('AC5: get of a key never put answers null, and an empty file is not null', async () => {
  assert.equal(await blobs.get('library', 'nothing-here.pdf'), null);
  await blobs.put('library', 'empty.bin', new Uint8Array(0));
  assert.equal((await blobs.get('library', 'empty.bin'))!.length, 0);
});

test('AC5: remove deletes the file, so the key is free to answer created again, and removing nothing is not an error', async () => {
  await blobs.put('library', 'gone.pdf', bytes('x'));
  await blobs.remove('library', 'gone.pdf');
  assert.equal(await blobs.get('library', 'gone.pdf'), null);
  await blobs.remove('library', 'gone.pdf');
  assert.equal(await blobs.put('library', 'gone.pdf', bytes('y')), 'created');
});

test('AC5: a prefix or key that could leave the folder, or is empty, is refused and nothing is written', async () => {
  for (const [prefix, key] of [['library', '../escape.pdf'], ['library', 'a/../../escape.pdf'], ['library', '/abs.pdf'], ['library', ''], ['library', 'a//b.pdf'], ['library', '.hidden'], ['..', 'x.pdf'], ['a/b', 'x.pdf'], ['', 'x.pdf']] as const) {
    await assert.rejects(() => blobs.put(prefix, key, bytes('x')), /prefix|key/i, `${prefix} ${key}`);
    await assert.rejects(() => blobs.get(prefix, key), /prefix|key/i, `get ${prefix} ${key}`);
  }
  assert.deepEqual(readdirSync(dir), []);
});

test('AC5: cacheMaxAge under 60 seconds is refused (the CDN\'s minimum, ADR 0006 Decision 3)', async () => {
  await assert.rejects(() => blobs.put('library', 'a.pdf', bytes('x'), { cacheMaxAge: 59 }), RangeError);
  await assert.rejects(() => blobs.put('library', 'a.pdf', bytes('x'), { cacheMaxAge: 60.5 }), RangeError);
  assert.equal(await blobs.put('library', 'a.pdf', bytes('x'), { cacheMaxAge: 60 }), 'created');
});

test('AC5: a file is in the folder only under its prefix and key, with no half-written file left beside it', async () => {
  await blobs.put('library', 'b1/v1.pdf', bytes('pdf'));
  const found: string[] = [];
  const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(join(d, e.name)) : found.push(join(d, e.name))));
  walk(dir);
  assert.deepEqual(found, [join(dir, 'library', 'b1', 'v1.pdf')]);
  assert.equal(readFileSync(found[0], 'utf8'), 'pdf');
});

test('AC5: before connect, a call says the store is not connected; after close, too', async () => {
  blobs.close();
  await assert.rejects(() => blobs.put('library', 'a.pdf', bytes('x')), /not connected/);
  await assert.rejects(() => blobs.get('library', 'a.pdf'), /not connected/);
  blobs.connect(blobs.localFolder(dir));
  assert.throws(() => blobs.connect(blobs.localFolder(dir)), /already connected/);
});

test('AC5: the folder start-up uses is git-ignored, and no module but blob-store imports the file system to reach it', () => {
  execFileSync('git', ['check-ignore', '-q', '.tmp/blobs'], { cwd: join(import.meta.dirname, '..') });
  const src = join(import.meta.dirname, '..', 'src', 'modules', 'library');
  const files = readdirSync(src, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(ts|tsx)$/.test(e.name));
  assert.ok(files.length > 0, 'library has code to read');
  for (const f of files) {
    const body = readFileSync(join(f.parentPath, f.name), 'utf8');
    assert.doesNotMatch(body, /from ['"](node:)?fs(\/promises)?['"]/, `${f.name} imports the file system`);
  }
});
