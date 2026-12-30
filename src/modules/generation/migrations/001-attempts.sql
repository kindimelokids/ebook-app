-- One row per attempt of a job: the stage it is at and its counts, which `status` answers (feature-03 AC1, A6), and the failure
-- that ended it, if one did. Attempt k >= 2 is a row of its own, so its stages and counts start again (feature-03 D2).
create table generation_attempts (
  job_id uuid not null,
  attempt integer not null check (attempt >= 1),
  stage text not null check (stage in ('contents', 'chapters', 'images', 'checking', 'files', 'ready')),
  chapters_done integer not null default 0,
  chapters_total integer not null default 0,
  images_done integer not null default 0,
  images_total integer not null default 0,
  failure jsonb,
  primary key (job_id, attempt)
);

-- Each finished step of an attempt and its result, so a run after a crash reads it back instead of running it again (ADR 0002
-- Decision 4). `bytes` holds a picture's or a render's file, which no other module gives back yet.
create table generation_steps (
  job_id uuid not null,
  attempt integer not null,
  name text not null,
  result jsonb not null,
  bytes bytea,
  primary key (job_id, attempt, name),
  foreign key (job_id, attempt) references generation_attempts (job_id, attempt) on delete cascade
);
