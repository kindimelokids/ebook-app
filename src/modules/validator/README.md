# validator

Judges a draft or version. This part (`p6-f03-06`) holds `freeChecks(content, pageCounts, overflows, ctx)`, which names every part that
fails a free check generation needs before delivery. Later cards add the other free checks, `results`, readability and the AI judge.

- `ctx` is required: `{costRef?, createdAt}`. `createdAt` is the `Version.createdAt` the version will carry; a missing or malformed one fails the
  `schema` check (`partRef: 'createdAt'`), never `not-checked` (A24).
- `pageCounts` is `{screen: number}`, the screen PDF's page count.
- Answers `{passed, failures: [{partRef, check, detail}]}`. `check` is `schema` (every `book-model.validate` problem, in every defective part, `detail: {part, problem}`,
  one failure for each part, on the chapter, the back cover, `cover` or `copyrightPage` it is in), `counts` (an ordered MCQ list of other than 5,
  or QnA list of other than 3, in a chapter's extras or a picture book's Let's talk and play (`partRef: 'letsTalkAndPlay'`), one failure for each such
  list, `detail: {part, extra, found, wanted}`; schema 2.0 leaves the count to the validator, feature-04 AC8; an extra not ordered, missing or not a list
  is the `schema` check's; a book with a curriculum is not counted here: its counts are per book, the practice validator card's), `page-count` (`partRef: 'book'`, N to N+2 of `profile.pagesOrdered`), `overflow` (one failure per
  listed overflow, `detail: {neededPt, boxPt}`) or `image-missing` (a place with no made picture, `detail: {place}`; a figure left `null` is an
  unfilled optional place, not a failure). Only the Course places are read (cover, chapter opener, section figure); case photos, how-to step
  figures and picture-book pictures are not, and the planner of feature 05 carries the check for those types.
- When `ctx.costRef` names a book, the report is stored in `validator_reports` (book, job, attempt, passed, failures), made by this module's
  own migration; `setup()` creates it and start-up calls it once after `db.connect`.

## The AI judge (`p6-f03-07`)

`createValidator({ai, concurrency?}).judge(content, parts?, costRef, marks?)` scores each chapter (all, or `parts`) 1 to 5 on simplicity (for the book's language and
reader level), accuracy, repetition and topic fit, through `ai-text`'s `judge` purpose, and lists the medical, legal or financial kinds found.
A chapter passes only with 4 or more on each. Answers `{passed, chapters: [{partRef, scores, kinds, passed, reason}], images: [{placeRef, result}]}`.

- An invalid answer is asked for once more; then, or on a provider failure, the report is `{passed: false, unavailable: true, reason, chapters: []}`.
- `concurrency` is the chapters asked at once: default 6, a whole number 1 or more, else `createValidator` throws; 1 asks them one after another.
  The report keeps the order asked. Once a chapter cannot be answered no new one is begun, the calls under way finish (up to `concurrency`
  calls, each with its own retry), and the reason is the first such chapter's in the order asked.
- `marks` is `{[placeRef]: {standIn}}`: a stand-in is `skipped: stand-in`, a real picture `not-checked` (no picture goes to a model here).
- When `costRef.bookId` is set the report is stored in `validator_reports` with `kind: 'judge'` (the free checks' rows are `free-checks`); `failures`
  names each failing chapter with the judge's `reason`, `report` holds the whole answer. Migration 002 adds the `kind` and `report` columns.
- Tests drive it with `ai-text`'s `fakeJudge({fail: [{chapter, call, criterion?}], kinds?})`.
