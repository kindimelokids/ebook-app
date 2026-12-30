alter table validator_reports add column kind text not null default 'free-checks';
alter table validator_reports add column report jsonb;
