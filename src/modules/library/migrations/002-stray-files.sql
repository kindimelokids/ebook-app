-- A file addVersion put and could not remove, when its save kept no version (or a repeat's version): no library_files row points to it, so this
-- is the one record of it. `reason` is the store's own words. No time column: library reads no clock (module map A24).
create table library_stray_files (
  blob_key text primary key,
  reason text not null
);
