-- A stray file's user, read from its book before the file is put, so the user's erasure finds the row after the book is dropped
-- (p6-f03-02-first-version-in-library.m2-stray-rows-of-dropped-books). A row recorded before this column gets its book's user while that book is
-- still there; the trailing '/' keeps one book id from matching the start of another.
alter table library_stray_files add column user_id text;
update library_stray_files s set user_id = b.user_id from library_books b where starts_with(s.blob_key, b.book_id || '/');
create index library_stray_files_user on library_stray_files (user_id);
