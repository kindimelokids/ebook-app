-- A download link (p6-f08-04; f08 plan §Library interface row 3, Risk 3): one row per link, the token kept only as its SHA-256 (hex of the
-- token's text), so the table holds nothing that opens a file. issued_at and expires_at are library's clock's, never the database's
-- now(). A link goes with its version: account-deletion.md deletes it with the user's or the book's versions.
create table library_links (
  token_hash text primary key,
  version_id text not null references library_versions (version_id) on delete cascade,
  format text not null,
  requester_kind text not null check (requester_kind in ('user', 'admin')),
  requester_id text not null,
  issued_at timestamptz not null,
  expires_at timestamptz not null
);
create index library_links_version on library_links (version_id);
