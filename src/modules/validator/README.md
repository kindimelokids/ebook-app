# validator

Judges a draft or version. This part (`p6-f03-06`) holds `freeChecks(content, pageCounts, overflows, ctx)`, which names every part that
fails a free check generation needs before delivery. Later cards add the other free checks, `results`, readability and the AI judge.

- `ctx` is required: `{costRef?, createdAt}`. `createdAt` is the `Version.createdAt` the version will carry; a missing or malformed one fails the
  `schema` check (`partRef: 'createdAt'`), never `not-checked` (A24).
- `pageCounts` is `{screen: number}`, the screen PDF's page count.
- Answers `{passed, failures: [{partRef, check, detail}]}`. `check` is `schema` (every `book-model.validate` problem, `detail: {part, problem}`,
  on the chapter or the back cover it is in), `page-count` (`partRef: 'book'`, N to N+2 of `profile.pagesOrdered`), `overflow` (one failure per
  listed overflow, `detail: {neededPt, boxPt}`) or `image-missing` (a place with no made picture, `detail: {place}`; a figure left `null` is an
  unfilled optional place, not a failure).
- When `ctx.costRef` names a book, the report is stored in `validator_reports` (book, job, attempt, passed, failures), made by this module's
  own migration; `setup()` creates it and start-up calls it once after `db.connect`.
