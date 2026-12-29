create table metering_usage (
  id bigserial primary key,
  at timestamptz not null,
  cost_ref jsonb not null,
  book_id text,
  kind text not null,
  units jsonb not null,
  cost_minor integer
);
create index metering_usage_book on metering_usage (book_id, at);
