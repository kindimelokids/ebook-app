# VERIFY — f05 types: an attempt that makes a case, how-to or picture book (p6-f05-08)

Failing tests, written before `generation` makes the three other types. They make `p6-f05-09` pass "unchanged" (its AC1). The
interface is plan `feature-05-book-types.md` §Type interface and plan `feature-03-generation.md` §Generation interface; nothing else.

## INDEX
1. Fixtures
2. Invariants
3. Output contract
4. Criteria to tests
5. Run

## Fixtures

- **Real:** `db` (a throwaway Postgres 17), `generation`'s steps and `status`, `library` and `blob-store` (a temp folder),
  `validator.freeChecks`, `layout.imagePlaces` (each type's frames) and `book-model.validate`. In `how-to-bias.test.ts` also Typst 0.15.1
  with the themes' fonts, `layout.compose` and `render` through `createRender`, the placeholder pictures and `metering`, and the writer's
  own how-to outline (its plan) through `ai-text`'s fake adapter.
- **Fakes** (`support.ts` `world`): the writer, the pictures, the render and the judge. The writer answers each type's outline and parts
  in the writer's shapes, copied from the schema's samples (`test/helpers/*-book.ts`), and refuses, with a `WriterError` naming the parts
  the type has, any part the type does not have (as `writer` does). The render counts pages by a model: N+1+`delta`, one page more or
  less for each case or story page added or removed (a fixed box: words move no page); for a how-to whose words a test sets
  (`howToWords`), N+1+`delta` and each chapter's pages against its outline target's, a chapter starting a page and taking one for every
  250 words (`HOWTO_WORDS_PER_PAGE`); or any count a test gives. Each picture made and
  each render after the first picture log `generation.status`.
- **Books:** a Basic how-to (T 5, K 7) of 3 chapters of 3 steps at N = 24 with every extra; a 30-case Basic case book (5 chapters of 6)
  at N = 44; a Premium picture book (T 10, K 45) of 19 story pages (parts of 5, 5, 5, 4) at N = 30; a 7-chapter Basic Course at N = 50
  (f03-10's, unchanged); a Premium Hindi case book at N = 300 with no extra (38 chapters, 290 cases); a picture book at N = 24 with every
  extra a picture book takes (16 story pages, parts of 4: p6-f05-07 round 2, Medium 2).
- **Hindi:** every type in both AC1 tests, and Hindi case and picture books among the fit cases.
- **Ugly inputs:** a first render N−3, N−2, N+3, N+5 and N+6; a render stuck outside N to N+2 (N+5, N−3) whatever the fit does; a case
  part far longer than its box (`LONG_PART`, the render lists it in `overflows` as `{kind: 'case', chapter, case}`); a story page of 4
  sentences (`FOUR_SENTENCES`, listed as `body.parts[p].pages[q]`, render's string).
- **Biased writer (AC3):** on real Typst, every chapter written at its target × 1.75 or × 0.71 (p4-08's +75% and −29%), at N = 24
  (every extra), 50 (every extra) and 300 (Premium, none). On the fakes (`how-to-fit.test.ts`, round 1 High 1), a 50-page Basic how-to of
  5 chapters, English and Hindi: 75% over at each chapter's first write and then what it is asked (first render over N+2), and 29%
  short on every write with two pages of front matter more than planned (first render under N).

## Invariants

1. **m = max(T, R)** with R from plan §Type interface: 1 + cases (case), 1 (how-to), 1 + story pages (picture), 1 + chapters (Course);
   exactly m pictures made, no picture thrown away.
2. **Required places first**, then the optional ones (how-to steps, Course sections) in book order, up to m; every required place filled.
3. **Each picture at its place's size**: the frame `layout.imagePlaces(type, 'screen')` gives the place's kind.
4. **Fit first** (case, picture): every render before the first picture is a fit render; none is given a picture (empty frames);
   at most 6; each follows a change of whole cases or story pages; the fit ends at the first render in N to N+2.
5. **m fixed:** from the first picture on, `status().images.total` = m, at stage `images` while pictures are made; no case or story
   page is written after the first picture.
6. **Never outside:** a book answered is in N to N+2; one still outside after its fit renders fails the attempt on `page-fit`, with no
   picture made, no check run and no version saved.
7. **A how-to is fitted by words** (f03-10 AC2's loop, 09 AC4): a first render outside N to N+2 is followed by at least one more fit
   render; before each, named chapters are regenerated, each with a word target of its own; at most 2 regenerations a chapter; the
   book lands in N to N+2 or the attempt fails on the page fit. Which way a target moves is not checked: f03-10's `askFor` corrects
   each aim for the writer's bias (uncorrected at the first change) and asks the least words once more, so a cut may ask for more
   words than were last written or asked, or the same target again (round 2, High 1); a page-fit failure on real Typst shows 2 fit
   renders or more and a regeneration. The fit renders are those up to the first in N to N+2 (`fitRendersOf`): a render with the
   pictures after the fit is not one of the 6 (round 1, Low 4).
8. **A fixed box's overflow is no page:** the fit neither adds nor removes for it, and the overflow reaches the book answered.
9. Every book answered is valid against `book-model.validate` at its `createdAt`.

## Output contract

- `gen.attempt(job)` answers `{ok: true, content, createdAt, rendered: {bytes, pages, overflows}, …}` (the last render's bytes, with
  every picture) or `{ok: false, failure: {stage, kind, reason}}`; a page-fit failure has `kind: 'page-fit'`.
- `writer.writePart(spec, ref, feedback?)` with plan §Type interface's refs only: `{kind: 'case', chapter, case}` (`case` equal to the
  chapter's case count is one more), `{kind: 'extras', chapter}`, `{kind: 'howto-chapter', chapter}`, `{kind: 'story-part', part, pages}`,
  `{kind: 'lets-talk-and-play'}`, `{kind: 'back-cover'}`; Course `{kind: 'chapter', chapter}`.
- `render(content, 'screen', {costRef, pictures})`: a fit render's `pictures` hold none of the content's assets.
- `generation.status(jobId).images.total` and `.stage`. A book that never fits is read on attempt 1 only: run again, a failed attempt
  answers the failure it recorded (`index.ts` `attempt`), `kind: 'page-fit'`; whether the job then ends or starts attempt 2 is the
  caller's policy (`p6-f03-12`), which the suite does not read (round 1, Medium 2).
- Not fixed here, for `p6-f05-09` to choose: the placeRef strings, how many units one fit change moves, which chapter or part gains or
  loses them (only the last cases of a chapter, or the last pages of a part's last write, may go), the titles of new cases.

## Criteria to tests

| Card AC | Test (file: name starts) | 09 criterion |
|---|---|---|
| AC1 | `pictures.test.ts`: "09 AC2: m = max(T, R) pictures …" (English, Hindi) | AC2 |
| AC2 | `whole-page-fit.test.ts`: "09 AC3: a case book short of N …", "… over N+2 …", "a picture book short of N …", "… over N+2 …", "… still outside N to N+2 …" | AC3 |
| AC3 | `how-to-bias.test.ts`: "09 AC4: a how-to of N = 24 / 50 / 300 …, its writer +75% / −29% …" (renders in the report); `how-to-fit.test.ts`: "09 AC4: a how-to over N+2 / under N at its first render … is fitted by words …" (English, Hindi) | AC4 |
| AC4 | the fixtures above; "09 AC3: a case part longer than its box …", "… a picture-book page of 4 sentences …" | AC3 |
| AC5 | every test fails today: §Run | AC1 |

## Run

```sh
node --import ./test/helpers/tsx-register.ts --test --test-concurrency=1 'tests/f05-types/**/*.test.ts'
```

The `tests/PENDING` header's command sets the two variables (round 1, Medium 3). With `RENDER_TYPST_PATH` and `RENDER_FONT_DIR` set (Typst 0.15.1; a folder with Avenir Next, Charter, Devanagari Sangam MN and
Kohinoor), the 6 tests of `how-to-bias.test.ts` run; without them they are skipped, as `test/generation.test.ts`'s real engine tests are.
`npm test` skips the directory while `tests/PENDING` lists it.
