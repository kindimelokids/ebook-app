# book-model

This module owns the app's copy of the book schema and what reads it: the types (`BookContent`, `Profile`, `PartRef`, ...),
`versionTime(ms)` (the RFC 3339 time, at India's offset `+05:30`, a maker stamps on a version; the one place that offset is written), `validate(content, createdAt)` (the schema, plus a table row's cells against its columns and `copyrightPage.year` against `createdAt`,
every problem naming its part; the year is the calendar year at the offset written in `createdAt`), `sectionsOf('course')`, `sectionsOf('reference-case-book')`
(a case chapter: title bar, cases, extras), `sectionsOf('how-to-guide')` (a how-to chapter: title, achieve, needs, steps, mistakes,
check, extras), `casePartsOf(set)` and `caseSectionsOf(set)` (a case's seven parts by heading set, medical or general, and its page:
title, photo, the seven parts), `sectionsOf('picture-book')` (its story parts, then "Let's talk and play") and `storyPartSectionsOf()` (a
story part: its title, then its pages), and `pageRange(n)`. `StoryRef` names a picture book's story part and its "Let's talk and play" for
`writer`; it joins `PartRef` when `generation` makes picture books (`p6-f05-09`).
It also owns the JSON Schema check (`schemaProblem`, `unsupportedKeyword`, `strictSchema`, in `schema-check.ts`), which `ai-text` uses for the
answers it gets. `book-model` imports nothing outside itself (a test loads it and lists what it loaded). `BookType`, the types a template is built for, is still Course alone: the case book, the how-to and the picture book join it with their layouts
(`p6-f05-04`, `-06`, `-07`).

`book-schema.json` is a byte-for-byte copy of `projects/ebook-generator/architecture/book-schema.json` in the knowledge repo
(the owner of the schema). The app's tests read this copy, never the other repo.

The copy is schema 2.0 (`$id` `urn:ebook-generator:schema:book:2`), and `validate` reads every 1.x and 2.0 document as stored, by its
shapes, never by its `schemaVersion`. The app still writes 1.1-shaped content on it: `writer/schemas.ts` asks for 5 MCQs with no marks,
3 QnA, a worksheet of `items` and no worked example, as 1.1 did, until the practice put-back card brings the 2.0 shapes to `writer`,
`layout` and `render` together (known-issues-f05 §7 bullet 11; `p6-f05-12`). 2.0 accepts that content.

To refresh it after the schema changes there: `cp ../knowledge-repo/projects/ebook-generator/architecture/book-schema.json src/modules/book-model/book-schema.json`,
then run `npm test`. `test/book-schema-copy.test.ts` fails while the two differ, and is skipped, with a message naming the path, when no
knowledge repo sits beside this app.
