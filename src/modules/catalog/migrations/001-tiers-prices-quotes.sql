-- One row per change of a tier's terms; a change adds a row and overwrites none. The latest row (highest id) is current.
-- changed_by is the admin who set the terms, or 'seed'; account erasure sets it to null.
create table catalog_tiers (
  id bigserial primary key,
  tier_id text not null,
  max_pages integer not null check (max_pages > 0),
  image_count integer not null check (image_count > 0),
  chapter_cap integer not null check (chapter_cap > 0),
  since bigint not null,
  changed_by text
);
create index catalog_tiers_tier on catalog_tiers (tier_id, id);

-- The prices that came with one row of catalog_tiers, in minor units (paise, cents), never rounded.
create table catalog_prices (
  id bigserial primary key,
  terms_id bigint not null references catalog_tiers (id),
  currency text not null check (currency in ('INR', 'USD')),
  minor bigint not null check (minor > 0),
  since bigint not null,
  unique (terms_id, currency)
);

-- A quote as given. Never updated; erased only with its user (account-deletion.md).
create table catalog_quotes (
  quote_id text primary key,
  user_id text not null,
  tier_id text not null,
  page_min integer not null,
  page_max integer not null,
  minor bigint not null check (minor > 0),
  currency text not null check (currency in ('INR', 'USD')),
  at bigint not null
);
create index catalog_quotes_user on catalog_quotes (user_id);
