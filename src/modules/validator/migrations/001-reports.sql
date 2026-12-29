create table validator_reports (
  id bigserial primary key,
  at timestamptz not null default now(),
  book_id text not null,
  job_id text,
  attempt integer,
  passed boolean not null,
  failures jsonb not null
);
create index validator_reports_book on validator_reports (book_id, at);
