# Demo: topic in, Course workbook PDF out

> **A demo, not the product** (card `demo-01-course-workbook`). No production card builds on this folder without
> its own review. No accounts, payments, pictures, other book types or other languages.

## INDEX
1. [Run it](#run-it) — the key, the page, the command line, sample text
2. [Proof books](#proof-books) — time, pages, tokens and cost at 24, 60 and 120 pages: **not run yet**
3. [How the page count is met](#how-the-page-count-is-met) — the budget, the fit loop, what was measured
4. [Where this differs from the card](#where-this-differs-from-the-card)
5. [Files](#files)

## Run it

Needs Node 22 or later and Google Chrome. Nothing to install.

1. Put `ANTHROPIC_API_KEY=...` in `ebook-app/.env.local` (git ignores it). Give the key a spending cap in the Console.
2. In this folder: `npm run demo`, then open http://localhost:4310.

| Command | Does |
|---|---|
| `npm run demo` | The local page |
| `npm run book -- "<topic>" 24` | The same book from the command line |
| `DEMO_SAMPLE_TEXT=1 npm run demo` | The page with filler text: no key, no cost |
| `npm test` | Unit tests |
| `npm run calibrate 2` | The fit table below, in about a minute |

Each book leaves `out/<id>.pdf` and `out/<id>.json` (tokens of every call, time, cost). Git ignores `out/`.

## Proof books

**Not run yet: no API key on this machine.** No call to the real API has been made by this code. Fill in from `out/*.json`.

| Ordered | Topic | Pages | Fit renders | Time | Tokens in / out | Cost |
|---|---|---|---|---|---|---|
| 24 | | | | | | |
| 60 | | | | | | |
| 120 | | | | | | |

## How the page count is met

- **Budget** (`src/budget.js`): 400 body words a page and 2.5 pages of extras a chapter, measured in this layout.
- **Fit loop:** render, count, and if the count is outside N to N+2, change the chapters that need the fewest words, once, and render
  again. The rewrite request is corrected by how far the first draft missed its word target. At most 2 fit renders.
- **One more render** then prints the page numbers in the contents, which are known only after layout. It fails the book if the
  count moves. So a book takes 2 or 3 Chrome runs.
- **A miss is shown** on the page and in the record; the command line exits with 2.

Measured 2026-12-27 on a MacBook Air with sample text (`npm run calibrate 2`): **30 of 30 books in N to N+2**, over the 3 sizes, a writer that
misses every chapter by −25, −15, 0, +15 or +25%, ±15% noise on top, and 2 seeds. How far Claude really misses is unknown until the proof books run.

## Where this differs from the card

| Card | Here | Why |
|---|---|---|
| 177.5 words a page; `fit_prototype.py`; `templates/course.css` | 400, measured here; the loop follows `card/p4-03-page-fit.m2-gathered`; the theme is the approved Phase 3 `theme.css` | Those three exist only on `bench/deepseek-p4-03`, which failed its review: its loop never varied the text length. The card's 177.5 is for pages with pictures; this demo has none |
| At most 2 renders | At most 2 fit renders, plus the contents-number render | Chrome cannot print a page number for a link target |
| Mirrored columns in the theme | The side column is always on the right | Chrome cannot mirror a grid by page side in flowing text |

## Files

| File | Holds |
|---|---|
| `src/claude.js` | The only file that knows the API: plain `fetch`, no new dependency |
| `src/writer.js` | The prompts and content checks |
| `src/budget.js`, `src/book.js` | Word budget and fit loop |
| `src/html.js`, `src/pdf.js`, `theme/course.css` | Layout, Chrome, page counting |
| `src/order.js`, `src/server.js`, `src/cli.js`, `public/` | Order checks, the page, the command line |
| `src/sample-writer.js`, `src/calibrate.js` | Filler text for tests and the fit table |
