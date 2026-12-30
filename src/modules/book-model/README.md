# book-model

This module owns the app's copy of the book schema and what reads it: the types (`BookContent`, `Profile`, `PartRef`, ...),
`versionTime(ms)` (the RFC 3339 time, at India's offset `+05:30`, a maker stamps on a version; the one place that offset is written), `validate(content, createdAt)` (the schema, plus a table row's cells against its columns and `copyrightPage.year` against `createdAt`,
every problem naming its part; the year is the calendar year at the offset written in `createdAt`), `sectionsOf('course')`, `sectionsOf('reference-case-book')`
(a case chapter: title bar, cases, extras), `sectionsOf('how-to-guide')` (a how-to chapter: title, achieve, needs, steps, mistakes,
check, extras), `casePartsOf(set)` and `caseSectionsOf(set)` (a case's seven parts by heading set, medical or general, and its page:
title, photo, the seven parts), and `pageRange(n)`.
It also owns the JSON Schema check (`schemaProblem`, `unsupportedKeyword`, `strictSchema`, in `schema-check.ts`), which `ai-text` uses for the
answers it gets. `book-model` imports nothing outside itself (a test loads it and lists what it loaded). `BookType`, the types a template is built for, is still Course alone: the case book and the how-to join it with their layouts
(`p6-f05-04`, `-06`); picture books come with `p6-f05-05`.

`book-schema.json` is a byte-for-byte copy of `projects/ebook-generator/architecture/book-schema.json` in the knowledge repo
(the owner of the schema). The app's tests read this copy, never the other repo.

To refresh it after the schema changes there: `cp ../knowledge-repo/projects/ebook-generator/architecture/book-schema.json src/modules/book-model/book-schema.json`,
then run `npm test`. `test/book-schema-copy.test.ts` fails while the two differ, and is skipped, with a message naming the path, when no
knowledge repo sits beside this app.
