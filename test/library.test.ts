// p6-f03-02 AC1-AC4, written first: `library` keeps a book being made, then its versions with their files, through `blob-store`.
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { connect, close, migrate, query, tx } from '../src/modules/db/index.ts';
import * as blobs from '../src/modules/blob-store/index.ts';
import * as library from '../src/modules/library/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { CREATED_AT, profileOf, sampleContent } from './helpers/course-book.ts';

let testPg: TestPg;
let probe: pg.Client;
let dir: string;
type Put = { prefix: string; key: string; cacheMaxAge: number | undefined; openTx: number; bytes: string };
let puts: Put[];

before(async () => {
  testPg = await startTestPg();
  connect(testPg.url);
  probe = new pg.Client({ connectionString: testPg.url });
  await probe.connect();
  dir = mkdtempSync(join(tmpdir(), 'ebook-library-blobs-'));
});
after(async () => {
  await probe.end();
  await close();
  await testPg.stop();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  await library.setup();
  rmSync(dir, { recursive: true, force: true });
  puts = [];
  blobs.close();
  const inner = blobs.localFolder(dir);
  blobs.connect({
    ...inner,
    async put(prefix, key, bytes, options) {
      const open = await probe.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid() and state like 'idle in transaction%'`);
      puts.push({ prefix, key, cacheMaxAge: options?.cacheMaxAge, openTx: open.rows[0].n, bytes: new TextDecoder().decode(bytes) });
      return inner.put(prefix, key, bytes, options);
    },
  });
});

const profile = () => profileOf('en') as never;
const content = (title = 'Beekeeping') => {
  const c = sampleContent('en');
  c.cover.title = title;
  return c as never;
};
const pdf = (text = 'pdf-1') => ({ screenPdf: new TextEncoder().encode(text) });
const ref = (jobId = 'job-1', attempt = 1) => ({ jobId, attempt });
const opts = (originRef = ref(), extra: object = {}) => ({ originRef, createdAt: CREATED_AT, checkRecord: { passed: true as const, attempt: originRef.attempt }, ...extra });
const newBook = async () => tx(() => library.createBook('user-1', profile()));
const add = (bookId: string, o: { text?: string; originRef?: ReturnType<typeof ref>; origin?: 'order' | 'edit'; madeFrom?: string | null; rev?: number; body?: unknown; extra?: object } = {}) =>
  library.addVersion(bookId, (o.body ?? content()) as never, pdf(o.text), o.origin ?? 'order', o.madeFrom ?? null, o.rev ?? 0, opts(o.originRef ?? ref(), o.extra));
const rows = (table: string) => query(`select * from ${table}`);
/** Waits until `count` lock requests are queued (a row lock wait is one request not granted, in `pg_locks`). */
const waitForLockWaiters = async (count: number) => {
  for (let i = 0; i < 400; i++) {
    const r = await probe.query(`select count(*)::int as n from pg_locks where not granted`);
    if (r.rows[0].n >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`fewer than ${count} lock requests ever queued`);
};
const waitForLockWaiter = () => waitForLockWaiters(1);
const filesOnDisk = () => {
  try {
    return readdirSync(join(dir, 'library'), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
  } catch {
    return 0;
  }
};

test('AC1: createBook in a caller\'s tx makes a book with no version when the tx commits', async () => {
  const bookId = await newBook();
  assert.equal(typeof bookId, 'string');
  const books = await rows('library_books');
  assert.equal(books.length, 1);
  assert.equal(books[0].book_id, bookId);
  assert.equal(books[0].user_id, 'user-1');
  assert.deepEqual(books[0].profile, profile());
  assert.equal((await rows('library_versions')).length, 0);
});

test('AC1: when the caller\'s tx rolls back, no book exists', async () => {
  await assert.rejects(() => tx(async () => {
    await library.createBook('user-1', profile());
    throw new Error('the order failed');
  }), /the order failed/);
  assert.equal((await rows('library_books')).length, 0);
});

test('AC1: library\'s migration makes library_* tables only', async () => {
  const names = (await query(`select table_name from information_schema.tables where table_schema = 'public' order by table_name`)).map((r) => String(r.table_name));
  assert.ok(names.length >= 3);
  for (const n of names) assert.ok(n.startsWith('library_') || n === 'db_migrations', `${n} is not library's`);
  await library.setup();
  assert.deepEqual((await query(`select module from db_migrations group by module`)).map((r) => r.module), ['library']);
});

test('AC2: addVersion outside any tx keeps version 1 with its content, check record and screen file, put under library with a cache age of 60', async () => {
  const bookId = await newBook();
  const body = content('Beekeeping for everyone');
  const answer = await library.addVersion(bookId, body, pdf('the-screen-pdf'), 'order', null, 0, opts());
  assert.ok('versionId' in answer);
  assert.equal(answer.number, 1);
  const v = await library.version(answer.versionId);
  assert.ok(v);
  assert.equal(v.number, 1);
  assert.equal(v.bookId, bookId);
  assert.equal(v.origin, 'order');
  assert.equal(v.madeFrom, null);
  assert.equal(v.createdAt, CREATED_AT, 'stored as the maker gave it, never stamped by library');
  assert.deepEqual(v.content, body);
  assert.deepEqual(v.checkRecord, { passed: true, attempt: 1 });
  assert.equal(v.files.length, 1);
  assert.equal(v.files[0].format, 'screen');
  assert.equal(puts.length, 1);
  assert.equal(puts[0].prefix, 'library');
  assert.equal(puts[0].key, v.files[0].key);
  assert.equal(puts[0].cacheMaxAge, 60);
  assert.equal(puts[0].openTx, 0, 'the file was put with no db.tx open');
  assert.equal(new TextDecoder().decode((await blobs.get('library', v.files[0].key, { fresh: true }))!), 'the-screen-pdf');
});

test('AC2: each version\'s file goes under a key never used before', async () => {
  const bookId = await newBook();
  await add(bookId, { originRef: ref('job-1', 1), text: 'one' });
  await add(bookId, { originRef: ref('job-2', 1), text: 'two' });
  assert.equal(new Set(puts.map((p) => p.key)).size, 2);
  assert.equal(filesOnDisk(), 2);
  const keys = (await rows('library_files')).map((r) => r.blob_key);
  assert.deepEqual([...keys].sort(), puts.map((p) => p.key).sort());
});

test('AC2: called inside a db.tx, addVersion refuses and puts and keeps nothing', async () => {
  const bookId = await newBook();
  await assert.rejects(() => tx(() => add(bookId)), /db\.tx|transaction/i);
  await assert.rejects(() => tx(async () => {
    await query('select 1');
    return add(bookId);
  }), /db\.tx|transaction/i);
  assert.equal(puts.length, 0);
  assert.equal((await rows('library_versions')).length, 0);
  assert.equal(filesOnDisk(), 0);
});

test('AC2: a createdAt that is missing or not a date-time is refused before anything is put', async () => {
  const bookId = await newBook();
  for (const createdAt of [undefined, '', 'yesterday', 1766455200000]) {
    await assert.rejects(() => library.addVersion(bookId, content(), pdf(), 'order', null, 0, { originRef: ref(), createdAt, checkRecord: { passed: true } } as never), /createdAt/);
  }
  assert.equal(puts.length, 0);
  assert.equal((await rows('library_versions')).length, 0);
});

test('AC3: the same addVersion repeated with the same originRef returns the version kept, with no second version or file, and checks before any put', async () => {
  const bookId = await newBook();
  const first = await add(bookId, { text: 'once' });
  const again = await add(bookId, { text: 'once' });
  const third = await add(bookId, { text: 'different bytes, same origin' });
  assert.deepEqual(again, first);
  assert.deepEqual(third, first);
  assert.equal(puts.length, 1, 'no put on a repeat');
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal((await rows('library_files')).length, 1);
  assert.equal(filesOnDisk(), 1);
});

test('AC3: two runs of one origin that both put a file and meet at the book\'s lock keep one version and one file, and both answer the version kept', async () => {
  const bookId = await newBook();
  await probe.query('begin');
  await probe.query('select 1 from library_books where book_id = $1 for update', [bookId]);
  const runs = [add(bookId, { text: 'a' }), add(bookId, { text: 'b' })];
  try {
    await waitForLockWaiters(2);
    assert.equal(puts.length, 2, 'both found no version before the lock, so both put a file');
  } finally {
    await probe.query('commit');
  }
  const answers = await Promise.all(runs);
  assert.ok('versionId' in answers[0]);
  assert.deepEqual(answers[0], answers[1]);
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal((await rows('library_files')).length, 1);
  assert.equal(filesOnDisk(), 1, 'the run that lost removes its file');
});

test('AC3: seal with no version records the seal, and that job\'s addVersion then keeps nothing, puts nothing and answers sealed, at every try', async () => {
  const bookId = await newBook();
  assert.deepEqual(await tx(() => library.seal(bookId, 'job-1')), { sealed: true });
  assert.deepEqual(await tx(() => library.seal(bookId, 'job-1')), { sealed: true }, 'sealing twice is the same answer');
  for (let attempt = 1; attempt <= 3; attempt++) assert.deepEqual(await add(bookId, { originRef: ref('job-1', attempt) }), { sealed: true });
  assert.equal(puts.length, 0);
  assert.equal((await rows('library_versions')).length, 0);
  const other = await add(bookId, { originRef: ref('job-2', 1) });
  assert.ok('versionId' in other, 'another job\'s save is not sealed');
});

test('AC3: seal after the job\'s version was kept answers kept with that version, records no seal, and the job\'s repeat still returns the version', async () => {
  const bookId = await newBook();
  const kept = await add(bookId);
  assert.ok('versionId' in kept);
  assert.deepEqual(await tx(() => library.seal(bookId, 'job-1')), { kept: kept.versionId });
  assert.equal((await rows('library_seals')).length, 0);
  assert.deepEqual(await add(bookId), kept);
});

test('AC3: seal of a book that is not there answers sealed', async () => {
  assert.deepEqual(await tx(() => library.seal('no-such-book', 'job-1')), { sealed: true });
});

test('AC3: a save that sat behind the seal\'s lock reads the seal after the lock is granted and answers sealed, removing the file it put', async () => {
  const bookId = await newBook();
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const sealing = tx(async () => {
    const answer = await library.seal(bookId, 'job-1');
    entered();
    await gate;
    return answer;
  });
  await inside;
  const saving = add(bookId);
  await waitForLockWaiter();
  release();
  assert.deepEqual(await sealing, { sealed: true });
  assert.deepEqual(await saving, { sealed: true });
  assert.equal((await rows('library_versions')).length, 0);
  assert.equal(puts.length, 1, 'it put before the lock, as the map says: files outside the lock');
  assert.equal(filesOnDisk(), 0, 'and removed it when it kept nothing');
  assert.equal(await blobs.get('library', puts[0].key), null);
});

test('AC3: a seal that sat behind a save\'s lock reads the versions after the lock is granted and answers kept, not sealed', async () => {
  const bookId = await newBook();
  await probe.query('begin');
  await probe.query('select 1 from library_books where book_id = $1 for update', [bookId]);
  const sealing = tx(() => library.seal(bookId, 'job-1'));
  await waitForLockWaiter();
  await probe.query(
    `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at, origin_job, origin_attempt)
     values ('v-just-kept', $1, 1, '{}'::jsonb, null, 'order', null, $2, 'job-1', 1)`,
    [bookId, CREATED_AT],
  );
  await probe.query('commit');
  assert.deepEqual(await sealing, { kept: 'v-just-kept' });
  assert.equal((await rows('library_seals')).length, 0, 'no seal beside a kept version');
});

test('AC3: library reads no clock', () => {
  const src = join(import.meta.dirname, '..', 'src', 'modules', 'library');
  for (const e of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!e.isFile() || !/\.(ts|tsx)$/.test(e.name)) continue;
    const body = readFileSync(join(e.parentPath, e.name), 'utf8');
    assert.doesNotMatch(body, /Date\.now|new Date\(|performance\.now|clock_timestamp|\bnow\(\)/i, e.name);
  }
});

test('AC3: dropUnmade removes a book with no version and answers dropped, then gone', async () => {
  const bookId = await newBook();
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'dropped');
  assert.equal((await rows('library_books')).length, 0);
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'gone');
  assert.equal(await tx(() => library.dropUnmade('never-was')), 'gone');
});

test('AC3: dropUnmade of a book with a version removes nothing and answers has-version, never an error', async () => {
  const bookId = await newBook();
  await add(bookId);
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'has-version');
  assert.equal((await rows('library_books')).length, 1);
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal((await rows('library_files')).length, 1);
});

test('AC3: dropUnmade rolls back with its caller\'s tx, and takes the seals of the book with it', async () => {
  const bookId = await newBook();
  await tx(() => library.seal(bookId, 'job-1'));
  await assert.rejects(() => tx(async () => {
    assert.equal(await library.dropUnmade(bookId), 'dropped');
    throw new Error('the refund failed');
  }), /the refund failed/);
  assert.equal((await rows('library_books')).length, 1);
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'dropped');
  assert.equal((await rows('library_seals')).length, 0);
  assert.deepEqual(await add(bookId), { sealed: true }, 'a late save to a dropped book keeps nothing');
  assert.equal(filesOnDisk(), 0);
});

test('AC4: a later version is numbered the book\'s highest plus one, with no gap, even when saved at once', async () => {
  const bookId = await newBook();
  const one = await add(bookId, { originRef: ref('job-1') });
  assert.ok('number' in one && one.number === 1);
  const later = await Promise.all([2, 3, 4].map((n) => add(bookId, { originRef: ref(`job-${n}`), origin: 'edit', madeFrom: 'versionId' in one ? one.versionId : null })));
  const numbers = later.map((a) => ('number' in a ? a.number : -1)).sort();
  assert.deepEqual(numbers, [2, 3, 4]);
  const v = await library.version('versionId' in later[0] ? later[0].versionId : '');
  assert.equal(v!.origin, 'edit');
  assert.equal(v!.madeFrom, 'versionId' in one ? one.versionId : null);
});

test('AC4: a profile other than version 1\'s is refused naming the rule, and nothing is kept or left behind', async () => {
  const bookId = await newBook();
  await add(bookId);
  const other = sampleContent('en');
  other.profile = { ...other.profile, topic: 'A different topic' };
  assert.deepEqual(await add(bookId, { originRef: ref('job-2'), body: other }), { refused: true, rule: 'profile' });
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal(filesOnDisk(), 1);
  const reordered = sampleContent('en');
  reordered.profile = Object.fromEntries(Object.entries(reordered.profile).reverse());
  const ok = await add(bookId, { originRef: ref('job-3'), body: reordered });
  assert.ok('number' in ok && ok.number === 2, 'the same profile with its keys in another order is the same profile');
});

test('AC4: only the profile and the number are enforced here: a version of other content, shape or origin is kept', async () => {
  const bookId = await newBook();
  await add(bookId);
  const other = sampleContent('en');
  other.body.chapters = other.body.chapters.slice(0, 1);
  const answer = await add(bookId, { originRef: ref('job-2'), body: other, origin: 'edit' });
  assert.ok('number' in answer && answer.number === 2);
});

test('AC4: a save made against another disclaimer revision than the book\'s is refused naming the rule', async () => {
  const bookId = await newBook();
  assert.deepEqual(await add(bookId, { rev: 1 }), { refused: true, rule: 'disclaimer' });
  assert.equal(puts.length, 1, 'the revision is read under the lock, after the file was put');
  assert.equal(filesOnDisk(), 0);
  assert.equal((await rows('library_versions')).length, 0);
});

test('AC4: version(id) of an id nothing has answers null', async () => {
  assert.equal(await library.version('no-such-version'), null);
});

test('AC1-AC4: library\'s index exports the calls the map names for this part, and nothing of the adapters', () => {
  for (const name of ['setup', 'createBook', 'addVersion', 'seal', 'dropUnmade', 'version']) assert.equal(typeof (library as Record<string, unknown>)[name], 'function', name);
});

// p6-f08-12 AC1, AC2, AC4, AC5, written first: `screenPdf(userId, versionId)`, the local route's one read of a version's file.
/** Connects the store again with a reader that records each `get`'s options, and answers the list of them. */
const recordGets = () => {
  const gets: { prefix: string; key: string; fresh: boolean | undefined }[] = [];
  blobs.close();
  const inner = blobs.localFolder(dir);
  blobs.connect({
    ...inner,
    async get(prefix, key, options) {
      gets.push({ prefix, key, fresh: options?.fresh });
      return inner.get(prefix, key, options);
    },
  });
  return gets;
};

test('p6-f08-12 AC1: screenPdf gives the owner the stored file byte for byte and the book\'s title, read fresh from library/', async () => {
  const bookId = await newBook();
  const kept = await add(bookId, { text: '%PDF-1.7 the screen file', body: content('Bees & Hives') });
  assert.ok('versionId' in kept);
  const gets = recordGets();
  const answer = await library.screenPdf('user-1', kept.versionId);
  assert.ok('pdf' in answer, JSON.stringify(answer));
  assert.equal(new TextDecoder().decode(answer.pdf), '%PDF-1.7 the screen file');
  assert.equal(answer.title, 'Bees & Hives');
  assert.deepEqual(gets.map((g) => [g.prefix, g.fresh]), [['library', true]], 'one fresh read of library/ (ADR 0006)');
});

test('p6-f08-12 AC2: another user\'s version, an unknown id and a string that is not an id answer one and the same refusal, and read no file', async () => {
  const bookId = await newBook();
  const kept = await add(bookId);
  assert.ok('versionId' in kept);
  const gets = recordGets();
  const answers = await Promise.all(
    [['user-2', kept.versionId], ['user-1', '00000000-0000-4000-8000-000000000000'], ['user-1', 'not an id'], ['user-1', '../../etc/passwd'], ['user-1', '']].map(([user, id]) =>
      library.screenPdf(user, id),
    ),
  );
  for (const a of answers) assert.deepEqual(a, { refused: 'not-found' });
  assert.equal(gets.length, 0, 'a refused request reads no file');
});

test('p6-f08-12 AC4: the owner\'s version whose file is gone from storage answers file-missing, and nothing is made again', async () => {
  const bookId = await newBook();
  const kept = await add(bookId);
  assert.ok('versionId' in kept);
  rmSync(join(dir, 'library'), { recursive: true, force: true });
  const before = puts.length;
  assert.deepEqual(await library.screenPdf('user-1', kept.versionId), { refused: 'file-missing' });
  assert.equal(puts.length, before, 'no file was put');
  assert.equal(filesOnDisk(), 0);
  assert.equal((await rows('library_files')).length, 1, 'the file row is left as it was');
});

test('p6-f08-12 AC1: library\'s index exports screenPdf', () => {
  assert.equal(typeof (library as Record<string, unknown>).screenPdf, 'function');
});

// p6-f03-02.m1-gathered AC1-AC4, written first: the races against dropUnmade, the cleanup that fails, version 1's profile, the insert that fails.
test('m1 AC1: a save queued on the book\'s lock while dropUnmade removes the book answers sealed, and removes the file it put', async () => {
  const bookId = await newBook();
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const dropping = tx(async () => {
    const answer = await library.dropUnmade(bookId);
    entered();
    await gate;
    return answer;
  });
  await inside;
  const saving = add(bookId);
  await waitForLockWaiter();
  assert.equal(puts.length, 1, 'the save found the book open, put its file and now waits for the lock');
  release();
  assert.equal(await dropping, 'dropped');
  assert.deepEqual(await saving, { sealed: true });
  assert.equal((await rows('library_versions')).length, 0);
  assert.equal(filesOnDisk(), 0);
});

test('m1 AC1: dropUnmade takes the book\'s row lock: it waits for a save in flight and then answers has-version, never deleting a book a version is joining', async () => {
  const bookId = await newBook();
  await probe.query('begin');
  await probe.query('select 1 from library_books where book_id = $1 for update', [bookId]);
  const dropping = tx(() => library.dropUnmade(bookId));
  await waitForLockWaiter();
  await probe.query(
    `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at, origin_job, origin_attempt)
     values ('v-just-kept', $1, 1, '{}'::jsonb, null, 'order', null, $2, 'job-1', 1)`,
    [bookId, CREATED_AT],
  );
  await probe.query('commit');
  assert.equal(await dropping, 'has-version');
  assert.equal((await rows('library_books')).length, 1);
  assert.equal((await rows('library_versions')).length, 1);
});

/** Connects the store again with a `remove` that always fails. */
const failingRemove = () => {
  blobs.close();
  const inner = blobs.localFolder(dir);
  blobs.connect({
    ...inner,
    async remove() {
      throw new Error('the store refused the removal');
    },
  });
};

test('m1 AC2: a cleanup removal that fails leaves a record of the file, and the answer is still the one the save earned', async () => {
  const bookId = await newBook();
  failingRemove();
  assert.deepEqual(await add(bookId, { rev: 1 }), { refused: true, rule: 'disclaimer' });
  assert.equal(filesOnDisk(), 1, 'the file the store would not remove is still there');
  const strays = await rows('library_stray_files');
  assert.equal(strays.length, 1);
  assert.match(String(strays[0].blob_key), new RegExp(`^${bookId}/[0-9a-f-]+\\.pdf$`));
  assert.ok(await blobs.get('library', String(strays[0].blob_key), { fresh: true }), 'the recorded key names the file that is still there');
  assert.match(String(strays[0].reason), /the store refused the removal/);
});

test('m1 AC2: a failed cleanup never turns a kept version into an error: the run that lost the race still answers the version kept', async () => {
  const bookId = await newBook();
  await probe.query('begin');
  await probe.query('select 1 from library_books where book_id = $1 for update', [bookId]);
  const runs = [add(bookId, { text: 'a' }), add(bookId, { text: 'b' })];
  try {
    await waitForLockWaiters(2);
    failingRemove();
  } finally {
    await probe.query('commit');
  }
  const answers = await Promise.all(runs);
  assert.ok('versionId' in answers[0]);
  assert.deepEqual(answers[0], answers[1]);
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal((await rows('library_stray_files')).length, 1, 'the loser\'s file is recorded');
  assert.equal(filesOnDisk(), 2);
});

test('m1 AC2: when the store will not remove the file and the record cannot be written either, the run that lost the race still answers the version kept, and the log names the key', async () => {
  const bookId = await newBook();
  await query(`create function library_test_fail_stray() returns trigger language plpgsql as $$ begin raise exception 'the record was refused'; end $$`);
  await query('create trigger library_test_fail_stray before insert on library_stray_files for each row execute function library_test_fail_stray()');
  const logged: unknown[][] = [];
  const log = mock.method(console, 'error', (...args: unknown[]) => void logged.push(args));
  try {
    await probe.query('begin');
    await probe.query('select 1 from library_books where book_id = $1 for update', [bookId]);
    const runs = [add(bookId, { text: 'a' }), add(bookId, { text: 'b' })];
    try {
      await waitForLockWaiters(2);
      failingRemove();
    } finally {
      await probe.query('commit');
    }
    const answers = await Promise.all(runs);
    assert.ok('versionId' in answers[0]);
    assert.deepEqual(answers[0], answers[1]);
  } finally {
    log.mock.restore();
  }
  assert.equal((await rows('library_versions')).length, 1);
  assert.equal((await rows('library_stray_files')).length, 0, 'nothing could be recorded');
  assert.equal(filesOnDisk(), 2, 'the loser\'s file is still there');
  assert.equal(logged.length, 1, 'the last place left was written to once');
  assert.match(String(logged[0][0]), new RegExp(`${bookId}/[0-9a-f-]+\\.pdf`));
});

test('m1 AC2: a cleanup that works records nothing', async () => {
  const bookId = await newBook();
  await add(bookId, { rev: 1 });
  assert.equal(filesOnDisk(), 0);
  assert.equal((await rows('library_stray_files')).length, 0);
});

test('m1 AC3: a version 1 whose profile is not the profile stored on the book is refused naming the rule, and keeps nothing', async () => {
  const bookId = await newBook();
  const other = sampleContent('en');
  other.profile = { ...other.profile, topic: 'A different topic' };
  assert.deepEqual(await add(bookId, { body: other }), { refused: true, rule: 'profile' });
  assert.equal((await rows('library_versions')).length, 0);
  assert.equal(filesOnDisk(), 0, 'the file it put is removed');
  const reordered = sampleContent('en');
  reordered.profile = Object.fromEntries(Object.entries(reordered.profile).reverse());
  const ok = await add(bookId, { originRef: ref('job-2'), body: reordered });
  assert.ok('number' in ok && ok.number === 1, 'the same profile with its keys in another order is the same profile');
});

test('m1 AC4: a file put by a save whose locked step throws after the put is removed, and no version is kept', async () => {
  const bookId = await newBook();
  await query(`create function library_test_fail() returns trigger language plpgsql as $$ begin raise exception 'the connection dropped'; end $$`);
  await query('create trigger library_test_fail before insert on library_files for each row execute function library_test_fail()');
  await assert.rejects(() => add(bookId), /the connection dropped/);
  assert.equal(puts.length, 1, 'the file was put before the failure');
  assert.equal(filesOnDisk(), 0, 'and removed after it');
  assert.equal((await rows('library_versions')).length, 0);
  assert.equal((await rows('library_stray_files')).length, 0);
});

// p6-f03-02.m2-stray-rows-of-dropped-books AC1, written first: a stray file is recorded with its book's user, so the erasure of that user
// finds and removes it after its book is dropped, also when the stray was written after the drop.
/** Connects the store again with nothing changed, as a store that removes again would be. */
const plainStore = () => {
  blobs.close();
  blobs.connect(blobs.localFolder(dir));
};
const strayKeys = async () => (await rows('library_stray_files')).map((r) => String(r.blob_key));

test('m2 AC1: a dropped book\'s stray row and file are found and removed by the erasure of its user', async () => {
  const bookId = await newBook();
  failingRemove();
  assert.deepEqual(await add(bookId, { rev: 1 }), { refused: true, rule: 'disclaimer' });
  const [key] = await strayKeys();
  assert.ok(key, 'the file the store would not remove is recorded');
  plainStore();
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'dropped');
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  assert.deepEqual(await strayKeys(), []);
  assert.equal(await blobs.get('library', key, { fresh: true }), null);
  assert.equal(filesOnDisk(), 0);
});

test('m2 AC1: the race in the finding: a save sealed under a job\'s seal, whose file the store will not remove, then dropUnmade: erasure of the user still removes the row and the file', async () => {
  const bookId = await newBook();
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const sealing = tx(async () => {
    const answer = await library.seal(bookId, 'job-1');
    entered();
    await gate;
    return answer;
  });
  await inside;
  const saving = add(bookId);
  await waitForLockWaiter();
  assert.equal(puts.length, 1, 'the late attempt put its file and waits for the lock');
  failingRemove();
  release();
  assert.deepEqual(await sealing, { sealed: true });
  assert.deepEqual(await saving, { sealed: true });
  const [key] = await strayKeys();
  assert.equal(key, puts[0].key, 'the stray row names the file the save put');
  plainStore();
  assert.equal(await tx(() => library.dropUnmade(bookId)), 'dropped');
  assert.equal((await rows('library_books')).length, 0, 'library.books no longer lists the book');
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  assert.deepEqual(await strayKeys(), []);
  assert.equal(await blobs.get('library', key, { fresh: true }), null);
  assert.equal(filesOnDisk(), 0);
});

test('m2 AC1: a stray written after the drop (a save queued behind dropUnmade, whose file the store will not remove) is found and removed by the erasure of the user', async () => {
  const bookId = await newBook();
  let entered!: () => void;
  const inside = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const dropping = tx(async () => {
    const answer = await library.dropUnmade(bookId);
    entered();
    await gate;
    return answer;
  });
  await inside;
  const saving = add(bookId);
  await waitForLockWaiter();
  failingRemove();
  release();
  assert.equal(await dropping, 'dropped');
  assert.deepEqual(await saving, { sealed: true });
  const [key] = await strayKeys();
  assert.equal(key, puts[0].key, 'the stray was written after the book was gone');
  plainStore();
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  assert.deepEqual(await strayKeys(), []);
  assert.equal(filesOnDisk(), 0);
});

test('m2 AC1: erasure of one user removes only that user\'s strays, and a user with none removes nothing', async () => {
  const mine = await newBook();
  const theirs = await tx(() => library.createBook('user-2', profile()));
  failingRemove();
  await add(mine, { rev: 1 });
  await add(theirs, { rev: 1 });
  plainStore();
  assert.deepEqual(await library.eraseStrayFiles('user-3'), { removed: 0 });
  assert.equal((await strayKeys()).length, 2);
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  const left = await strayKeys();
  assert.equal(left.length, 1);
  assert.ok(left[0].startsWith(`${theirs}/`), 'the other user\'s stray is left');
  assert.equal(filesOnDisk(), 1);
});

test('m2 AC1: when the store still will not remove a stray at erasure, its row is kept and the call fails, so the step can run again', async () => {
  const bookId = await newBook();
  failingRemove();
  await add(bookId, { rev: 1 });
  await tx(() => library.dropUnmade(bookId));
  await assert.rejects(() => library.eraseStrayFiles('user-1'), /1 stray file/);
  assert.equal((await strayKeys()).length, 1, 'the row stays, the one record of the file');
  assert.equal(filesOnDisk(), 1);
  plainStore();
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  assert.deepEqual(await strayKeys(), []);
  assert.equal(filesOnDisk(), 0);
});

test('m2 AC1: eraseStrayFiles refuses inside a db.tx and removes nothing', async () => {
  const bookId = await newBook();
  failingRemove();
  await add(bookId, { rev: 1 });
  plainStore();
  await assert.rejects(() => tx(() => library.eraseStrayFiles('user-1')), /db\.tx|transaction/i);
  assert.equal((await strayKeys()).length, 1);
  assert.equal(filesOnDisk(), 1);
});

test('m2 AC1: a stray row recorded before its user was kept gets the user of its book, when that book is still there', async () => {
  await query('drop schema public cascade');
  await query('create schema public');
  const earlier = mkdtempSync(join(tmpdir(), 'ebook-library-migrations-'));
  try {
    const src = join(import.meta.dirname, '..', 'src', 'modules', 'library', 'migrations');
    for (const f of ['001-library.sql', '002-stray-files.sql']) writeFileSync(join(earlier, f), readFileSync(join(src, f)));
    await migrate('library', earlier);
  } finally {
    rmSync(earlier, { recursive: true, force: true });
  }
  await query(`insert into library_books (book_id, user_id, profile) values ('b-1', 'user-1', '{}'::jsonb), ('b-10', 'user-2', '{}'::jsonb)`);
  await query(`insert into library_stray_files (blob_key, reason) values ('b-1/a.pdf', 'refused'), ('b-10/b.pdf', 'refused'), ('b-gone/c.pdf', 'refused')`);
  await library.setup();
  const users = Object.fromEntries((await rows('library_stray_files')).map((r) => [String(r.blob_key), r.user_id]));
  assert.deepEqual(users, { 'b-1/a.pdf': 'user-1', 'b-10/b.pdf': 'user-2', 'b-gone/c.pdf': null }, 'each row gets its own book\'s user, whatever order the rows match in');
  assert.deepEqual(await library.eraseStrayFiles('user-1'), { removed: 1 });
  assert.deepEqual((await strayKeys()).sort(), ['b-10/b.pdf', 'b-gone/c.pdf'], 'b-1/ does not match the start of b-10/');
});

test('m2 AC1: library\'s index exports eraseStrayFiles', () => {
  assert.equal(typeof (library as Record<string, unknown>).eraseStrayFiles, 'function');
});
