-- One row per job `start` recorded: its spec (the order's ids, profile and author), the caller's policy, and its outcome. A job runs
-- until it is marked succeeded, with the version kept, or ended, with its reason; each is set once, under the row's lock. `late_at` and
-- `end_at` are kept as given: nothing acts on them until the attempt policy (p6-f03-11, -12).
create table generation_jobs (
  job_id uuid primary key,
  owner text not null,
  owner_ref text not null,
  user_id text not null,
  book_id text not null,
  spec jsonb not null,
  max_attempts integer not null check (max_attempts >= 1),
  late_at timestamptz not null,
  end_at timestamptz not null check (late_at < end_at),
  started_at timestamptz not null,
  state text not null default 'running' check (state in ('running', 'succeeded', 'ended')),
  ended_reason text check (ended_reason in ('attempts-failed', 'deadline', 'stopped')),
  version_id text,
  finished_at timestamptz,
  check ((state = 'running') = (finished_at is null)),
  check ((state = 'succeeded') = (version_id is not null)),
  check ((state = 'ended') = (ended_reason is not null))
);
create index generation_jobs_user on generation_jobs (user_id);
