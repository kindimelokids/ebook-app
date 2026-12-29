# book-model

This module owns the app's copy of the book schema and what reads it: the types (`BookContent`, `Profile`, `PartRef`, ...),
`validate(content, createdAt)` (the schema, plus a table row's cells against its columns and `copyrightPage.year` against `createdAt`,
every problem naming its part), `sectionsOf('course')` and `pageRange(n)`. Only the Course type so far; the other three come with `p5-04`.

`book-schema.json` is a byte-for-byte copy of `projects/ebook-generator/architecture/book-schema.json` in the knowledge repo
(the owner of the schema). The app's tests read this copy, never the other repo.

To refresh it after the schema changes there: `cp ../knowledge-repo/projects/ebook-generator/architecture/book-schema.json src/modules/book-model/book-schema.json`,
then run `npm test`. `test/book-schema-copy.test.ts` fails while the two differ, and is skipped, with a message naming the path, when no
knowledge repo sits beside this app.
