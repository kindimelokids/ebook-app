-- Runs after pg-boss has installed its own schema (`jobs.start()` does that first): the guard below is a trigger on
-- pgboss.job, which exists only then (adr/known-issues-adr.md, ADR 0002 fix card .f1-retention-sweep, finding 6).

-- Every key ever used to enqueue. Never deleted: one entry per key, ever (ADR 0002 Decision 3). A key is built from ids,
-- a slot or a provider key, never content or a contact.
create table jobs_keys (
  key text primary key,
  at bigint not null
);

-- A waiting entry that was deleted by anything but `jobs` (pg-boss's own retention sweep, an operator), copied here by
-- the guard so its last step can still run (ADR 0002 §Queues).
create table jobs_lost (
  job_id uuid primary key,
  queue text not null,
  data jsonb,
  state text not null,
  lost_at timestamptz not null default now()
);

create function jobs_on_delete() returns trigger language plpgsql as $$
begin
  insert into public.jobs_lost (job_id, queue, data, state) values (old.id, old.name, old.data, old.state::text)
  on conflict do nothing;
  return old;
end $$;

-- Only a row still waiting (created, retry). A finished or running row is deleted by `jobs` itself, or moved by pg-boss
-- (a retry deletes the active row and inserts it again), and is no loss.
create trigger jobs_lost_guard before delete on pgboss.job
  for each row when (old.state < 'active'::pgboss.job_state) execute function jobs_on_delete();
