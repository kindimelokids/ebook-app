-- An order accepted in local mode with no price and no payment (milestone A, p6-f02-17), and which text AI checked its topic.
-- checked_by is the text AI that computed topic_check: 'live' (a provider) or 'stand-in' (local mode's fake, which knows no topic);
-- null for an outcome kept before this column, or none kept. An outcome not computed by the live AI is checked again before a book starts.
-- accepted_at is when the order left 'open' (ms since the epoch); made_locally marks an order accepted with no payment, which only
-- local mode does; book_id and job_id are the library's book and generation's job made for it, in the same transaction.
alter table orders_orders
  add column checked_by text check (checked_by in ('live', 'stand-in')),
  add column accepted_at bigint,
  add column made_locally boolean not null default false,
  add column book_id text,
  add column job_id text;
