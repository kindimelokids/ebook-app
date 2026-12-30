# VERIFY — f08 download link: a version's screen PDF through a 15-minute link (p6-f08-01)

Failing tests, written before the link exists. `p6-f08-04` makes them pass unchanged (its AC1). The shapes are feature-08 plan
§Library interface rows 1-5 and module-map rows `library`, `blob-store`; the behaviour is feature-08 AC7-AC12 and D6.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Settled interfaces
5. Criteria to tests
6. Run

## Fixtures

- **Real:** `db` on a throwaway Postgres 17 (one database per file), `library` and `blob-store` on a temp folder (`LOCAL_BLOB_DIR`),
  connected by the app's own `libraryStore()`, and the app's route handlers called in this process, as Next calls them. `library`'s
  and `billing`'s migrations run before every test, so a charge would show as a row.
- **Versions** are kept by `library.createBook` and `library.addVersion` (`p6-f03-02`), with the schema's sample Course content
  (English, and Hindi for one case); no generation runs.
- **Files:** a 0-byte file; a 40-page middle case (about 1.6 MB); a 300-page book's file (24 MB, Premium's maximum, at 80 kB a page:
  ADR 0006's 25 MB is `UNVERIFIED`). Each is a deterministic `%PDF-1.7` header, page markers and xorshift bytes.
- **Tokens that are no link:** an unknown well-formed token; the real token with its last character changed (the top of its 6 bits
  flipped, so its decoded bytes always differ: changing only the 2 unused low bits would decode to the real token's bytes), upper-cased,
  one character short and one long; `abc`; base64 with `+ / =`; a path `../../library/x.pdf`; unicode (`टोकन-✓-ü`); 10,000 characters;
  an SQL fragment; a NUL byte; the token's SHA-256 (what the database holds).
- **Tampered storage addresses:** `sig` with one digit changed, removed or empty; `exp` one second or a day later, removed or not a
  number; another file's key; another prefix; the key with a character added.
- **Who asks:** the signed-in user and a visitor are the local stand-in's sessions (`accounts.session`: no cookie, and
  `local_visitor=1`), which f01 plan Risk 3 keeps in the test runner. The owner is the signed-in user; "user B" is the signed-in user
  asking for a version kept for `user-a-f08`, who has no session; the admin is `library.download({admin: 'admin-f08'}, …)`.
- **Clock.** `Date` is mocked (node:test MockTimers) before any app module loads, so `library`'s clock in the app's wiring is the
  suite's. T0 is 2027-03-01T04:30:00Z, far from the real date: a time read from the database's `now()` gives a wrong answer.
  Offsets tried: 0, 1 ms, 1 s, 450 s, 898.999 s, 899 s, 899.999 s, 900 s, 900.001 s, 901 s, 1 h, 7 days.

## Invariants

1. **The window.** A link is served exactly while now − issuedAt < 900 s, at millisecond precision, opened any number of times; from
   900 s on it is `expired` for good (feature-08 AC9, AC10, D2).
2. **A fresh token each time.** Every request mints a new 32-byte base64url token and one row; no two tokens or hashes repeat, and
   each link has its own 900 s from its own issue.
3. **Nothing else is written.** Asking for a link adds exactly one `library_links` row and changes no other table (no billing, credit
   or count: AC8, D2); a refused request (user B, a visitor, no such version) writes nothing.
4. **The address lives 60 s.** Every opening inside the window leads to a new address whose `exp` is within 60 s of the opening, that
   serves the stored bytes unchanged until `exp` and answers 403 after it.
5. **The token is the permission.** A link's answer depends on the token and the time only: the owner, user B and a visitor get the
   same answer for the same token at the same moment (AC11, AC12).
6. **The token is never stored.** No column of `library_links` holds the token or its bytes; `token_hash` is its SHA-256.

## Output contract

| Request | Answer |
|---|---|
| `POST /api/library/download {versionId, format: 'screen'}`, the owner | `200`, JSON exactly `{link, expiresAt}`: `link` `/d/<43 base64url characters>`, `expiresAt` ISO 8601 UTC, issue + 900 s |
| the same, user B for A's version, or no such version | `404 {error: 'not-found'}`, one and the same answer (status, content type and body) |
| the same, a visitor | `401 {error: 'sign-in'}` |
| `GET /d/<token>`, now − issuedAt < 900 s | `302`, `Location` on the app: `/blob/library/<key>?exp=<unix seconds>&sig=<64 lower-case hex>`, `exp` and `sig` only |
| the same, at 900 s or later | `302`, `Location` `/link-refused?reason=expired` |
| the same, unknown or malformed token | `302`, `Location` `/link-refused?reason=invalid` |
| `GET` the storage address before its `exp` | `200`, the stored bytes unchanged |
| after its `exp`, or `sig`, key, prefix or `exp` changed | `403`, no file |
| `library.download({userId}, versionId, 'screen')` | `{link, expiresAt}`; another's or no version `{refused: 'not-found'}` |
| `library.download({admin: adminId}, versionId, 'screen')` | `{link, expiresAt}` for any version; no version `{refused: 'not-found'}` |
| table `library_links` | one row per link: `token_hash`, `version_id`, `format` `screen`, `requester_kind` `user` or `admin`, `requester_id`, `issued_at`, `expires_at` (the app clock's) |

## Settled interfaces

Names this suite fixes where the plan leaves them open, each in one place of `support.ts`:

- **Route files** are Next's for the plan's paths: `src/app/api/library/download/route.ts` (`POST`), `src/app/d/[token]/route.ts`
  (`GET`, `params.token` decoded), `src/app/blob/[...path]/route.ts` (`GET`, `params.path` the segments after `/blob/`).
- **`library.download`** is a function of `library`'s index, as `addVersion` and the others are. If `p6-f08-04` builds `library`
  with `{clock, render}` instead, `libraryDownload()` in `support.ts` is the one place to change.
- **The clock** of the app's wiring is the system clock, read at each call; the suite moves it by mocking `Date`.
- **Stores** are connected by `src/app/composition.ts`'s `libraryStore()`, as the routes connect them.
- **`token_hash`** may hold the SHA-256 of the token's text or of its 32 bytes, as hex, base64url, base64 or `bytea`.
- **Non-canonical encodings are not required to be refused.** A 43-character token whose last character differs only in its 2 unused
  bits decodes to the same 32 bytes; a build that hashes the bytes may accept it. No criterion asks for its refusal, so no test
  checks it, and every bad-token fixture is checked to decode to other bytes than the real token (owner-delegated 2026-12-30:
  recommended option, `p6-f08-01` round 1 High 1).
- **Times** in `library_links` may be `timestamptz` or ISO text; they are compared as instants.

## Criteria to tests

| AC | Tests |
|---|---|
| AC1 | `link.test.ts`: the `{link, expiresAt}` answer; the one row and its hash; nothing written but the row; the bytes unchanged for each fixture file. `invariants.test.ts`: fresh tokens; one row or none; the address serves the stored bytes |
| AC2 | `link.test.ts`: 899 s served, 900 s and later `expired`; `expired` for anyone; bad tokens `invalid`. `invariants.test.ts`: the window at every offset; the answer independent of who opens |
| AC3 | `address.test.ts`: the address's shape and 60 s; fetched at 930 s, the 300-page file whole; 403 after `exp`; 403 when tampered; each opening its own address |
| AC4 | `who.test.ts`: user B `404` as no version; visitor `401`; a link given in the last 15 minutes serves a visitor and user B; `library.download` for the owner and for the admin |
| AC5 | the run below, before `p6-f08-04` |

Error paths: an expired link, a bad token, a tampered or old storage address, another user's version, a visitor.

## Run

```
cd ebook-app
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f08-download/**/*.test.ts'
```

No key, no network; about 45 s (most of it the Postgres start). `tests/PENDING` lists the directory until `p6-f08-04` removes its line;
`npm test` skips it meanwhile, and the run above must report `tests > 0`. Expected before `p6-f08-04`: 24 tests, all fail; 22 name
`POST /api/library/download (the 15-minute link) is not implemented yet: src/app/api/library/download/route.ts does not exist`, and
2 name `library does not export download(requester, versionId, format)`.
