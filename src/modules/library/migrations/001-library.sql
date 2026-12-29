-- library's own tables (module map rule 2). A book with no version is a book being made; a version is kept whole with its content, its check
-- record and its files. profile is the order's, kept with the book. disclaimer_rev goes up when a version adds a disclaimer kind (feature 08's).
create table library_books (
  book_id text primary key,
  user_id text not null,
  profile jsonb not null,
  disclaimer_rev integer not null default 0
);
create index library_books_user on library_books (user_id);

-- created_at is the maker's time, as it gave it (module map A24): library never stamps one. origin_job and origin_attempt say which job's
-- attempt made the version, so a repeated save finds it and a seal finds the job's version; both null for a version no job made.
create table library_versions (
  version_id text primary key,
  book_id text not null references library_books (book_id),
  number integer not null,
  content jsonb not null,
  check_record jsonb,
  origin text not null,
  made_from text,
  created_at text not null,
  origin_job text,
  origin_attempt integer,
  unique (book_id, number)
);
create unique index library_versions_origin on library_versions (book_id, origin_job, origin_attempt) where origin_job is not null;

-- One row per version file. blob_key is the key under blob-store's prefix library, never used for another file.
create table library_files (
  file_id text primary key,
  version_id text not null references library_versions (version_id),
  format text not null,
  blob_key text not null unique,
  unique (version_id, format)
);

-- A job's end came before any version of it: its later saves keep nothing. Taken and read under the book's row lock.
create table library_seals (
  book_id text not null references library_books (book_id),
  job_id text not null,
  primary key (book_id, job_id)
);
