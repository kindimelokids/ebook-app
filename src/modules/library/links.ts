import { createHash, randomBytes } from 'node:crypto';
import { signedUrl } from '../blob-store/index.ts';
import { query } from '../db/index.ts';

/**
 * Who asks for a link (f08 plan §Library interface row 1): a user, for their own versions only, or the admin, for any version, which
 * only `admin` passes, after `admin.guard`. A route for users builds `{userId}` from the session and never from the request's body.
 */
export type Requester = { userId: string } | { admin: string };
export type DownloadAnswer = { link: string; expiresAt: string } | { refused: 'not-found' } | { refused: 'format' };
export type OpenAnswer = { url: string } | { expired: true } | { refused: true };

/** How long a link opens, from its issue (feature 08 D6: the 15 minutes bound the opening); and its storage address's life. */
const WINDOW_MS = 900_000;
const ADDRESS_SECONDS = 60;
const PREFIX = 'library';
/** A token is 32 random bytes in base64url: 43 characters. Anything else is no link, refused before the database is read. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** `{userId}` or `{admin}`, each a non-empty string and alone; anything else is a caller's mistake, thrown, never a link. */
function kindOf(requester: Requester): { kind: 'user' | 'admin'; id: string } {
  const r = requester as Record<string, unknown> | null;
  const keys = r && typeof r === 'object' ? Object.keys(r) : [];
  if (keys.length === 1 && keys[0] === 'userId' && typeof r!.userId === 'string' && r!.userId !== '') return { kind: 'user', id: r!.userId };
  if (keys.length === 1 && keys[0] === 'admin' && typeof r!.admin === 'string' && r!.admin !== '') return { kind: 'admin', id: r!.admin };
  throw new TypeError(`A requester is {userId} or {admin}, each a non-empty string; got ${JSON.stringify(requester)}.`);
}

/** `library`'s clock, in ms since the epoch: given by the app's wiring (`configure`), never read by `library` itself (map A24). */
let clock: (() => number) | null = null;

/**
 * Gives `library` what it is built with: `clock`, read at each call, by which a link is given and checked (never the database's time).
 * The app's wiring calls it before the first link; a later call replaces it.
 */
export function configure(options: { clock: () => number }): void {
  clock = options.clock;
}

const timeNow = (): number => {
  if (!clock) throw new Error("library has no clock: the app's wiring calls configure({clock}) before a link is given or opened.");
  return clock();
};

/**
 * A link to the version's file in `format` (`screen` only: render's name; any other is `{refused: 'format'}`) for 15 minutes from now:
 * a fresh token, stored only as its hash in one `library_links` row. A user's request for another user's version and a version that is
 * not there answer the same `not-found` and write nothing. Nothing is charged, credited or counted (feature 08 AC8, D2).
 */
export async function download(requester: Requester, versionId: string, format: string): Promise<DownloadAnswer> {
  const who = kindOf(requester);
  if (format !== 'screen') return { refused: 'format' };
  if (typeof versionId !== 'string' || versionId === '') return { refused: 'not-found' };
  const [file] = await query(
    `select v.version_id
       from library_versions v
       join library_books b on b.book_id = v.book_id
       join library_files f on f.version_id = v.version_id and f.format = $2
      where v.version_id = $1 and ($3::text is null or b.user_id = $3)`,
    [versionId, format, who.kind === 'user' ? who.id : null],
  );
  if (!file) return { refused: 'not-found' };
  const token = randomBytes(32).toString('base64url');
  const [row] = await query(
    `insert into library_links (token_hash, version_id, format, requester_kind, requester_id, issued_at, expires_at)
     values ($1, $2, $3, $4, $5, 'epoch'::timestamptz + $6::bigint * interval '1 millisecond', 'epoch'::timestamptz + ($6::bigint + $7) * interval '1 millisecond')
     returning to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as expires_at`,
    [hashOf(token), versionId, format, who.kind, who.id, timeNow(), WINDOW_MS],
  );
  const expiresAt = String(row.expires_at);
  return { link: `/d/${token}`, expiresAt };
}

/**
 * What a link opens to now: while now − issue < 900 s, a 60-second address of its file read from origin (ADR 0006 Decision 3); from
 * 900 s on `expired`; `refused` for a token that is no link, or whose version or file is gone. Whoever holds the token gets the same
 * answer (feature 08 AC12): the token is the permission.
 */
export async function open(token: string): Promise<OpenAnswer> {
  if (typeof token !== 'string' || !TOKEN.test(token)) return { refused: true };
  const [row] = await query(
    `select (extract(epoch from l.issued_at) * 1000)::bigint as issued_ms, f.blob_key
       from library_links l
       left join library_files f on f.version_id = l.version_id and f.format = l.format
      where l.token_hash = $1`,
    [hashOf(token)],
  );
  if (!row) return { refused: true };
  if (timeNow() - Number(row.issued_ms) >= WINDOW_MS) return { expired: true };
  if (row.blob_key === null) return { refused: true };
  return { url: await signedUrl(PREFIX, String(row.blob_key), ADDRESS_SECONDS, { fresh: true }) };
}


/** A book's title in ASCII for a file name: accents dropped, any other run of characters one hyphen, cut at 80; else `book`. */
function fileName(title: string): string {
  const ascii = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return `${ascii || 'book'}.pdf`;
}

/**
 * The name a stored file of `library/` downloads under: its version's cover title in ASCII (`fileName`, the rule milestone A's route
 * had), so only `[A-Za-z0-9-]` before `.pdf` and no header can be built from it; `null` for a key no version's file has. The app's
 * blob route asks it only after an address's signature holds (p6-f08-04.m1 AC3).
 */
export async function downloadName(key: string): Promise<string | null> {
  const [row] = await query(
    `select v.content -> 'cover' ->> 'title' as title
       from library_files f
       join library_versions v on v.version_id = f.version_id
      where f.blob_key = $1`,
    [key],
  );
  return row ? fileName(String(row.title ?? '')) : null;
}
