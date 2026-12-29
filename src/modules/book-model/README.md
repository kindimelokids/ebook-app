# book-model

This module owns the app's copy of the book schema. Today it holds only the copy; the rest of the module (`BookContent`, `Profile`,
`validate`) is built by `p6-f03-01-write-course-book`.

`book-schema.json` is a byte-for-byte copy of `projects/ebook-generator/architecture/book-schema.json` in the knowledge repo
(the owner of the schema). The app's tests read this copy, never the other repo.

To refresh it after the schema changes there: `cp ../knowledge-repo/projects/ebook-generator/architecture/book-schema.json src/modules/book-model/book-schema.json`,
then run `npm test`. `test/book-schema-copy.test.ts` fails while the two differ, and is skipped, with a message naming the path, when no
knowledge repo sits beside this app.
