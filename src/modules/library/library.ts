import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { get, put, remove } from '../blob-store/index.ts';
import { schemaProblem, type BookContent, type Profile } from '../book-model/index.ts';
import { inTx, migrate, query, tx } from '../db/index.ts';

// Not `new URL('./migrations', import.meta.url)`: the bundler reads that as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Where a version came from: the job and its attempt. A repeat of the same save carries the same one. */
export type OriginRef = { jobId: string; attempt: number };
/** The check record a passing attempt saves (f04's `ValidationRecord`; its fields are `p6-f04-07`'s). */
export type CheckRecord = { passed: true; [field: string]: unknown };
export type Origin = 'order' | 'edit' | 'rewrite' | 'fix';
/** `createdAt` is the maker's time (`book-model.versionTime`), stored as given; `library` reads no clock. */
export type AddVersionOptions = { originRef: OriginRef; createdAt: string; checkRecord: CheckRecord };

export type AddVersionAnswer =
  | { versionId: string; number: number }
  | { sealed: true }
  | { refused: true; rule: 'profile' | 'disclaimer' };

export type StoredVersion = {
  versionId: string;
  bookId: string;
  number: number;
  origin: Origin;
  madeFrom: string | null;
  createdAt: string;
  content: BookContent;
  checkRecord: CheckRecord | null;
  files: { format: 'screen'; key: string }[];
};

const PREFIX = 'library';
const CACHE_MAX_AGE = 60;

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('library', migrations);

/** Makes a book with no version, a book being made, in the caller's `db.tx`: it exists if that commits and not if it rolls back. */
export async function createBook(userId: string, profile: Profile): Promise<string> {
  const bookId = randomUUID();
  await query('insert into library_books (book_id, user_id, profile) values ($1, $2, $3::jsonb)', [bookId, userId, JSON.stringify(profile)]);
  return bookId;
}

/**
 * Whether the caller holds a transaction open. A statement outside one is its own transaction and gets a new id each time; inside one,
 * every statement has the transaction's. (`db` exposes no direct answer, and `addVersion` must know: map rule 9.)
 */
async function insideTx(): Promise<boolean> {
  const [first] = await query('select txid_current()::text as id');
  const [second] = await query('select txid_current()::text as id');
  return first.id === second.id;
}

const keptFor = async (bookId: string, { jobId, attempt }: OriginRef): Promise<{ versionId: string; number: number } | null> => {
  const [row] = await query('select version_id, number from library_versions where book_id = $1 and origin_job = $2 and origin_attempt = $3', [bookId, jobId, attempt]);
  return row ? { versionId: String(row.version_id), number: Number(row.number) } : null;
};

/**
 * Keeps `content` as the book's next version, with its screen file, check record and origin. Never inside a caller's `db.tx` (rule 9):
 * the file is put first, outside any lock, under a key no file has had; then one short `db.tx` takes the book's row lock and, in
 * statements of its own after the lock is granted, reads the seals, the versions and the revision, so what committed while it waited counts.
 * Repeated with the same `originRef` it answers the version kept and puts nothing; a sealed job keeps nothing. A file this call put and
 * did not keep is removed; one the store will not remove is recorded with the book's user, read before the put, so the user's erasure
 * finds it even after the book is dropped.
 */
export async function addVersion(
  bookId: string,
  content: BookContent,
  files: { screenPdf: Uint8Array },
  origin: Origin,
  madeFrom: string | null,
  disclaimerRev: number,
  { originRef, createdAt, checkRecord }: AddVersionOptions,
): Promise<AddVersionAnswer> {
  if (schemaProblem(createdAt, { type: 'string', format: 'date-time' })) throw new TypeError(`createdAt must be the maker's date-time, got ${JSON.stringify(createdAt)}.`);
  if (await insideTx()) throw new Error('addVersion runs outside any db.tx (module map rule 9): call it before or after the transaction, not in one.');

  const already = await keptFor(bookId, originRef);
  if (already) return already;
  const [open] = await query(
    'select (select user_id from library_books where book_id = $1) as user_id, (select count(*) from library_seals where book_id = $1 and job_id = $2) as seals',
    [bookId, originRef.jobId],
  );
  if (open.user_id === null || Number(open.seals) > 0) return { sealed: true };
  const userId = String(open.user_id);

  const key = `${bookId}/${randomUUID()}.pdf`;
  if ((await put(PREFIX, key, files.screenPdf, { cacheMaxAge: CACHE_MAX_AGE })) !== 'created') throw new Error(`The key ${key} was already used, which no key may be.`);

  let kept = false;
  try {
    const answer = await tx(async (): Promise<AddVersionAnswer> => {
      const [book] = await query('select disclaimer_rev, profile = $2::jsonb as same_profile from library_books where book_id = $1 for update', [bookId, JSON.stringify(content.profile ?? null)]);
      if (!book) return { sealed: true };
      const earlier = await keptFor(bookId, originRef);
      if (earlier) return earlier;
      const [seal] = await query('select 1 from library_seals where book_id = $1 and job_id = $2', [bookId, originRef.jobId]);
      if (seal) return { sealed: true };
      if (Number(book.disclaimer_rev) !== disclaimerRev) return { refused: true, rule: 'disclaimer' };
      const [first] = await query(`select content -> 'profile' = $2::jsonb as same from library_versions where book_id = $1 and number = 1`, [bookId, JSON.stringify(content.profile ?? null)]);
      if (first ? first.same !== true : book.same_profile !== true) return { refused: true, rule: 'profile' };
      const [next] = await query('select coalesce(max(number), 0) + 1 as number from library_versions where book_id = $1', [bookId]);
      const number = Number(next.number);
      const versionId = randomUUID();
      await query(
        `insert into library_versions (version_id, book_id, number, content, check_record, origin, made_from, created_at, origin_job, origin_attempt)
         values ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10)`,
        [versionId, bookId, number, JSON.stringify(content), JSON.stringify(checkRecord), origin, madeFrom, createdAt, originRef.jobId, originRef.attempt],
      );
      await query(`insert into library_files (file_id, version_id, format, blob_key) values ($1, $2, 'screen', $3)`, [randomUUID(), versionId, key]);
      kept = true;
      return { versionId, number };
    });
    return answer;
  } finally {
    if (!kept) await removeOrRecord(key, userId);
  }
}

/**
 * Removes a file this save put and did not keep. If the store will not, the key and the book's user go into `library_stray_files`
 * (the user, because the book may be dropped before erasure: `eraseStrayFiles`) and the save still
 * answers what it earned: a failed cleanup never turns a kept version (a repeat's, or the winner's of a race) into an error. If the
 * record cannot be written either, the key and both errors go to the log, the last place left.
 */
async function removeOrRecord(key: string, userId: string): Promise<void> {
  try {
    await remove(PREFIX, key);
  } catch (removal) {
    try {
      await query('insert into library_stray_files (blob_key, reason, user_id) values ($1, $2, $3) on conflict do nothing', [key, String(removal instanceof Error ? removal.message : removal), userId]);
    } catch (recording) {
      console.error(`library: the file ${key} was put and not kept, and neither its removal nor a record of it succeeded:`, removal, recording);
    }
  }
}

/**
 * In the caller's `db.tx`, database work only: under the book's row lock, answers `kept` with the version this job made, or records the
 * job's seal so none of its later saves is kept. Versions are read in a statement after the lock is granted, so a save that committed
 * while this waited is seen. A book that is not there is sealed.
 */
export async function seal(bookId: string, jobId: string): Promise<{ kept: string } | { sealed: true }> {
  return tx(async () => {
    const [book] = await query('select 1 from library_books where book_id = $1 for update', [bookId]);
    if (!book) return { sealed: true } as const;
    const [made] = await query('select version_id from library_versions where book_id = $1 and origin_job = $2 order by number limit 1', [bookId, jobId]);
    if (made) return { kept: String(made.version_id) };
    await query('insert into library_seals (book_id, job_id) values ($1, $2) on conflict do nothing', [bookId, jobId]);
    return { sealed: true } as const;
  });
}

/**
 * For the erasure of `userId`: removes every file `library_stray_files` records for the user's books, dropped books included, and each
 * row once its file is gone. Outside any `db.tx` (rule 9), as it calls the store. A row whose file the store still will not remove is kept,
 * the one record of that file, and the call fails after trying every row, so the erasure step runs it again.
 */
export async function eraseStrayFiles(userId: string): Promise<{ removed: number }> {
  if (inTx()) throw new Error('eraseStrayFiles runs outside any db.tx (module map rule 9): it removes files from the store.');
  const strays = await query('select blob_key from library_stray_files where user_id = $1 order by blob_key', [userId]);
  let removed = 0;
  const failures: string[] = [];
  for (const { blob_key } of strays) {
    const key = String(blob_key);
    try {
      await remove(PREFIX, key);
    } catch (error) {
      failures.push(`${key}: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    await query('delete from library_stray_files where blob_key = $1', [key]);
    removed += 1;
  }
  if (failures.length) throw new Error(`library: ${failures.length} stray file(s) of the user could not be removed and are still recorded: ${failures.join('; ')}`);
  return { removed };
}

/** In the caller's `db.tx`: removes a book with no version, with its seals. Answers rather than fails, so the caller's refund still commits. */
export async function dropUnmade(bookId: string): Promise<'dropped' | 'gone' | 'has-version'> {
  return tx(async () => {
    const [book] = await query('select 1 from library_books where book_id = $1 for update', [bookId]);
    if (!book) return 'gone';
    const [made] = await query('select 1 from library_versions where book_id = $1 limit 1', [bookId]);
    if (made) return 'has-version';
    await query('delete from library_seals where book_id = $1', [bookId]);
    await query('delete from library_books where book_id = $1', [bookId]);
    return 'dropped';
  });
}

/** One version whole: its content, number, files and check record; `null` when no version has this id. */
export async function version(versionId: string): Promise<StoredVersion | null> {
  const [v] = await query('select * from library_versions where version_id = $1', [versionId]);
  if (!v) return null;
  const files = await query('select format, blob_key from library_files where version_id = $1 order by format', [versionId]);
  return {
    versionId: String(v.version_id),
    bookId: String(v.book_id),
    number: Number(v.number),
    origin: v.origin as Origin,
    madeFrom: v.made_from === null ? null : String(v.made_from),
    createdAt: String(v.created_at),
    content: v.content as BookContent,
    checkRecord: v.check_record as CheckRecord | null,
    files: files.map((f) => ({ format: f.format as 'screen', key: String(f.blob_key) })),
  };
}

export type ScreenPdfAnswer = { pdf: Uint8Array; title: string } | { refused: 'not-found' } | { refused: 'file-missing' };

/**
 * The screen PDF of `versionId` for its book's owner, read `fresh` (ADR 0006), with the book's title. Another user's version and an id
 * no version has answer the same `not-found`, and read no file; a kept version whose file is gone answers `file-missing` and remakes
 * nothing. The local download's read only: milestone B's `download` link replaces it (feature 08 plan, `p6-f08-04`).
 */
export async function screenPdf(userId: string, versionId: string): Promise<ScreenPdfAnswer> {
  const [row] = await query(
    `select f.blob_key, v.content -> 'cover' ->> 'title' as title
       from library_versions v
       join library_books b on b.book_id = v.book_id
       join library_files f on f.version_id = v.version_id and f.format = 'screen'
      where v.version_id = $1 and b.user_id = $2`,
    [versionId, userId],
  );
  if (!row) return { refused: 'not-found' };
  const pdf = await get(PREFIX, String(row.blob_key), { fresh: true });
  if (!pdf) return { refused: 'file-missing' };
  return { pdf, title: String(row.title ?? '') };
}

/**
 * A version as My Library lists it: its number, what made it and when: `madeAt` is the maker's `createdAt` as an ISO 8601 UTC string, as
 * the f08 plan's §Library interface writes every time (the version keeps it at its own offset: A24). Converted by the database from the
 * stored text, so `library` still reads no clock and makes no date of its own.
 */
export type ListedVersion = { versionId: string; number: number; origin: Origin; madeAt: string };
/**
 * A book as My Library lists it: a made book by the cover title of its newest version, a book being made (no version yet) by its
 * order's topic; versions newest first.
 */
export type ListedBook = { bookId: string; title: string; made: boolean; versions: ListedVersion[] };

/** The user's books, newest first (the order they were made in), each with its versions, newest first. Another user's never. */
export async function list(userId: string): Promise<ListedBook[]> {
  const books = await query(`select book_id, profile ->> 'topic' as topic from library_books where user_id = $1 order by made_order desc`, [userId]);
  const versions = await query(
    `select v.version_id, v.book_id, v.number, v.origin, v.content -> 'cover' ->> 'title' as title,
            to_char(v.created_at::timestamptz at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as made_at
       from library_versions v join library_books b on b.book_id = v.book_id
      where b.user_id = $1
      order by v.number desc`,
    [userId],
  );
  return books.map((book) => {
    const own = versions.filter((v) => v.book_id === book.book_id);
    return {
      bookId: String(book.book_id),
      title: String(own[0]?.title ?? book.topic ?? ''),
      made: own.length > 0,
      versions: own.map((v) => ({ versionId: String(v.version_id), number: Number(v.number), origin: v.origin as Origin, madeAt: String(v.made_at) })),
    };
  });
}
