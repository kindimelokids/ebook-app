-- One row per payment. The amount is the quote's, in whole minor units (paise, cents), and is never changed by an event.
-- A payment is `created` until a provider event moves it; the states are the map's `outcomes`.
create table billing_payments (
  payment_id text primary key,
  user_id text not null,
  purpose text not null check (purpose in ('book')),
  ref text not null,
  quote_id text not null,
  minor bigint not null check (minor > 0),
  currency text not null check (currency in ('INR', 'USD')),
  -- {topic, tierId}, kept for the receipt; erasing the user blanks the topic and keeps the tier (account-deletion.md)
  item jsonb not null,
  state text not null check (state in (
    'created', 'authorized', 'failed', 'captured', 'unclaimed', 'auto-refunded', 'delivered',
    'refund-owed', 'refund-pending', 'refunded', 'refunded-by-owner'
  )),
  -- null from the intent row until the provider has made its order
  provider_order_id text unique,
  captured_at bigint,
  created_at bigint not null
);
create index billing_payments_user on billing_payments (user_id);
create index billing_payments_ref on billing_payments (ref);

-- Every provider event id seen, spent once, in the transaction that handled the event: a rollback spends nothing.
create table billing_event_ids (
  event_id text primary key,
  payment_id text not null references billing_payments (payment_id),
  at bigint not null
);
