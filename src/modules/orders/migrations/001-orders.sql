-- One row per order. Until an order is accepted it is the user's open order: the form as entered and the outcome of its topic check.
-- form is the form as typed, whole, so a screen can show it again. topic_check is what content-policy answered for the form's
-- topic and language, kept as answered ({refused, category, reason}, {refused: false, kind?} or {unavailable}); null while none is kept.
-- checked_topic and checked_language are the topic and language that outcome was computed for: an outcome is used only while they equal
-- the form's, so a row never pairs a topic with another topic's outcome. Both are null while no outcome is kept.
-- Erased with its user (account-deletion.md): no other table holds the form.
create table orders_orders (
  order_id text primary key,
  user_id text not null,
  state text not null default 'open',
  form jsonb not null,
  topic_check jsonb,
  checked_topic text,
  checked_language text,
  created_at bigint not null,
  updated_at bigint not null
);
create index orders_orders_user on orders_orders (user_id);
