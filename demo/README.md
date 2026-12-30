# Demo: topic in, Course workbook PDF out

> **A demo, not the product** (card `demo-01-course-workbook`). No production card builds on this folder without
> its own review. No accounts, payments, pictures, other book types or other languages.

## INDEX
1. [Run it](#run-it) — the key, the page, the command line, sample text
2. [Proof books](#proof-books) — time, pages, tokens and cost at 24, 60 and 120 pages: 2 of 3 met, with DeepSeek
3. [How the page count is met](#how-the-page-count-is-met) — the budget, the fit loop, what was measured
4. [Where this differs from the card](#where-this-differs-from-the-card)
5. [Files](#files)

## Run it

Needs Node 22 or later and Google Chrome. Nothing to install.

1. Put the AI provider's key in `ebook-app/.env.local` (git ignores it), with a spending cap or a small prepaid balance.
   DeepSeek is the default: `DEEPSEEK_API_KEY=...` is all it needs.
2. In this folder: `npm run demo`, then open http://localhost:4310.

### Choosing the AI

Set these in `ebook-app/.env.local`; a variable set in the shell wins. A `# comment` after a value (a space, then `#`) is ignored. Only `src/ai-config.js` holds the presets.

| Variable | Means | Default |
|---|---|---|
| `AI_PROVIDER` | `deepseek`, `anthropic`, `openai`, or any other name for an OpenAI-style API | `deepseek` |
| `<NAME>_API_KEY` or `AI_API_KEY` | The key: `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`… `AI_API_KEY` wins | — |
| `AI_MODEL` | The model | DeepSeek `deepseek-flash`, Anthropic `claude-sonnet-5-5`; OpenAI and others: must be set |
| `AI_BASE_URL` | The API address | DeepSeek, Anthropic and OpenAI preset; others: must be set |
| `AI_FORMAT` | `openai` (chat completions) or `anthropic` (Messages) | `anthropic` for Anthropic, else `openai` |
| `AI_PRICE_INPUT`, `AI_PRICE_OUTPUT` | USD per million tokens, for the cost in each record | DeepSeek and Anthropic preset; others: cost shows as unknown |

Examples:

```
# DeepSeek (default)
DEEPSEEK_API_KEY=sk-...

# Claude
AI_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...

# OpenAI
AI_PROVIDER=openai
OPENAI_API_KEY=sk-...
AI_MODEL=<model name>
AI_PRICE_INPUT=<USD per 1M in>
AI_PRICE_OUTPUT=<USD per 1M out>

# Any other OpenAI-style API
AI_PROVIDER=myprovider
MYPROVIDER_API_KEY=...
AI_BASE_URL=https://api.example.com/v1
AI_MODEL=<model name>
```

DeepSeek's JSON mode promises valid JSON but not its shape, so every answer is checked against the writer's schema
(`src/schema-check.js`); a broken or wrongly shaped answer is asked for once more, then fails the book. DeepSeek runs
with thinking off. Its recorded cost uses the peak, cache-miss price, so it is an upper bound: off-peak is half.

| Command | Does |
|---|---|
| `npm run demo` | The local page |
| `npm run book -- "<topic>" 24` | The same book from the command line |
| `DEMO_SAMPLE_TEXT=1 npm run demo` | The page with filler text: no key, no cost |
| `npm test` | Unit tests |
| `npm run calibrate 2` | The fit table below, in about a minute |

Each book leaves `out/<id>.pdf` and `out/<id>.json` (tokens of every call, time, cost). Git ignores `out/`.

## Proof books

Made 2026-12-28 on a MacBook Pro with DeepSeek `deepseek-flash` (thinking off), from `out/*.json`. Cost is at the peak,
cache-miss price, so an upper bound. These are DeepSeek's costs, not Claude's. The PDFs are not committed.

| Ordered | Topic | Pages | Fit renders | Time | Tokens in / out | Cost |
|---|---|---|---|---|---|---|
| 24 | Personal finance basics for first-time earners | 24, met | 1 (24) | 23 s | 5,492 / 5,948 | $0.0088 |
| 60 | Starting a small vegetable garden at home | 62, met | 2 (57, then 62; 4 chapters grown) | 66 s | 31,724 / 21,699 | $0.0356 |
| 120 | Public speaking for shy professionals | **125, missed** (120 to 122) | 2 (113, then 125; 8 chapters grown) | 91 s | 82,827 / 39,344 | $0.0721 |

**Two of three met; the 120-page book missed by 3 pages over.** DeepSeek's first drafts run short (the 24-page book
had 1,674 body words against a budget of about 2,800, and still filled 24 pages because the extras took the room). The
fit loop scales its "write more" request by that first-draft shortfall, but DeepSeek's "more" answers land closer to
what is asked, so the correction overshoots: the 60-page book landed on the top edge (62) and the 120-page book past it.
Not fixed here: damping the correction, or measuring the writer's miss on "more" requests separately, is the fix to try.

## How the page count is met

- **Budget** (`src/budget.js`): 400 body words a page and 2.5 pages of extras a chapter, measured in this layout.
- **Fit loop:** render, count, and if the count is outside N to N+2, change the chapters that need the fewest words, once, and render
  again. The rewrite request is corrected by how far the first draft missed its word target. At most 2 fit renders.
- **One more render** then prints the page numbers in the contents, which are known only after layout. It fails the book if the
  count moves. So a book takes 2 or 3 Chrome runs.
- **A miss is shown** on the page and in the record; the command line exits with 2.
- **A failed book still costs, and is recorded.** When one chapter fails, no further call starts, the calls already running
  are waited for, and only then is the record written, so its tokens and cost cover every call that was billed.
- **A reload keeps the book.** The page asks the server for the latest book (`GET /books`) and follows it again: still being
  made, or ready to download. A server restart forgets the books; the PDFs stay in `demo/out/`.
- **Added sections may repeat a topic.** When a chapter is grown to fit, the new sections are asked to cover what the chapter
  does not, but nothing checks that they do: in the 120-page proof book chapter 4 has "Opening, middle, close" and later
  "Opening with clarity". The repeated text counts towards the pages, as the 120-page overshoot above already shows.

Measured 2026-12-27 on a MacBook Air with sample text (`npm run calibrate 2`): **30 of 30 books in N to N+2**, over the 3 sizes, a writer that
misses every chapter by −25, −15, 0, +15 or +25%, ±15% noise on top, and 2 seeds. How far a real writer misses is in the proof-book table above (DeepSeek's first drafts ran at about 0.6 of the target); Claude's miss has not been measured.

## Where this differs from the card

| Card | Here | Why |
|---|---|---|
| Claude Sonnet 5.5 through the Anthropic API | DeepSeek by default; any provider by setting (above), Sonnet 5.5 with `AI_PROVIDER=anthropic` | Owner, 2026-12-28: no Anthropic API budget; DeepSeek for now, kept open to any provider. Costs measured here are DeepSeek's, not Claude's |
| 177.5 words a page; `fit_prototype.py`; `templates/course.css` | 400, measured here; the loop follows `card/p4-03-page-fit.m2-gathered`; the theme is the approved Phase 3 `theme.css` | Those three exist only on `bench/deepseek-p4-03`, which failed its review: its loop never varied the text length. The card's 177.5 is for pages with pictures; this demo has none |
| At most 2 renders | At most 2 fit renders, plus the contents-number render | Chrome cannot print a page number for a link target |
| Mirrored columns in the theme | The side column is always on the right | Chrome cannot mirror a grid by page side in flowing text |

## Files

| File | Holds |
|---|---|
| `src/ai-config.js` | Which provider, model, key and price: the presets and the `.env.local` reader |
| `src/ai.js` | Picks the client for the provider |
| `src/claude.js` | The Anthropic Messages API: plain `fetch`, no new dependency |
| `src/openai-client.js` | Any OpenAI-style chat-completions API (DeepSeek, OpenAI, others): plain `fetch` |
| `src/schema-check.js` | Checks an answer's shape where the provider's JSON mode does not |
| `src/writer.js` | The prompts and content checks |
| `src/budget.js`, `src/book.js` | Word budget and fit loop |
| `src/html.js`, `src/pdf.js`, `theme/course.css` | Layout, Chrome, page counting |
| `src/order.js`, `src/server.js`, `src/cli.js`, `public/` | Order checks, the page, the command line |
| `src/sample-writer.js`, `src/calibrate.js` | Filler text for tests and the fit table |
