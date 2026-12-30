-- images' own tables (module map rule 2). A preset's palette is four colours, fixed per preset id: two for the picture's gradient, two for its shapes.
-- The names are the starting set (4 to 6 at launch, feature 06 O13); Phase 3 design and the admin's add and retire come in feature 06's later plan.
create table images_presets (
  preset_id text primary key,
  name text not null,
  palette jsonb not null,
  is_default boolean not null default false,
  sort integer not null unique
);
-- Exactly one preset is the default, the one an order that names none gets.
create unique index images_presets_one_default on images_presets (is_default) where is_default;

insert into images_presets (preset_id, name, palette, is_default, sort) values
  ('watercolour', 'Watercolour', '["#BFD8EA", "#E9F2F7", "#4A90B8", "#7FB3A0"]', true, 1),
  ('flat-colour', 'Flat colour', '["#F4B942", "#F28C28", "#D1495B", "#2E4057"]', false, 2),
  ('pencil-sketch', 'Pencil sketch', '["#E8E4DA", "#CFCBC0", "#6B6B6B", "#3A3A3A"]', false, 3),
  ('bold-comic', 'Bold comic', '["#E63946", "#FFD166", "#1D3557", "#06A77D"]', false, 4),
  ('soft-pastel', 'Soft pastel', '["#F7D6E0", "#D8C8F0", "#B5EAD7", "#FFDAC1"]', false, 5);

-- One guide per book: its preset and the model its pictures are made with, fixed when the guide is made (feature 06 AC2, AC3).
create table images_guides (
  guide_id text primary key,
  book_id text not null unique,
  preset_id text not null references images_presets (preset_id),
  model text not null
);

-- One row per picture made. blob_key is the key under blob-store's prefix images, never used for another picture. description is the prompt
-- made for the place, kept for a placeholder and a real image alike; stand_in is the mark callers pass to the judge (ADR 0005 Decision 7).
create table images_assets (
  asset_id text primary key,
  book_id text not null,
  guide_id text not null references images_guides (guide_id),
  place_ref text not null,
  attempt integer not null,
  description text not null,
  stand_in boolean not null,
  width_px integer not null,
  height_px integer not null,
  model text not null,
  blob_key text not null unique,
  created_at timestamptz not null default now()
);
create index images_assets_book on images_assets (book_id);
