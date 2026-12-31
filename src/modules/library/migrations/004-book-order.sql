-- The order books were made in, for list's newest book first (p6-f03-15). A sequence, not a time: library reads no clock (module map A24).
-- Books kept before this column are numbered in no particular order among themselves, and before every book made after it.
alter table library_books add column made_order bigint generated always as identity;
