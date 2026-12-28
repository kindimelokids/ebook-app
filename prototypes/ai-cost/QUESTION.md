# p4-08 ai cost: question, expected spend, stop rule, rubric

Committed before any API call (2026-12-28). Throwaway prototype: no app code builds on it.

## Question

Research rows 8-11 and 21 (P4-c, P4-f), risk R3: what does one real book cost to write, per tier, with the
judge and its retries, on DeepSeek? Is a 50-page Basic book's text inside ≈ ₹20 (SPEC C8), and inside the
≤ ₹10 cost target (SPEC N1)? Owner, 2026-12-28: DeepSeek only for now; other text models wait for keys.

## The books (16)

Every book type (4) × Basic and Premium (the top tier) × English and Hindi. Pages: each tier's maximum,
Basic 50 and Premium 300 (SPEC TRACEABILITY R6), so the Premium figure is that tier's ceiling.
Words to write = (pages − 4 front pages) × the type's words per page as laid out, measured by `p4-03`
(`prototypes/page-fit/README.md` row 1): course 269, how-to 126, case 1 case a page (~155 words), picture book
24. Extras: tips, MCQs and Q&A in every type; course also worksheet and checklist.

| Type | Topic (same in all four of its books) | Unit |
|---|---|---|
| course-workbook | Personal finance basics for first-time earners in India | chapter ≈ 1,800 words |
| reference-case-book | Common problems in home kitchen gardens (general headings) | chapter = 6 cases |
| how-to-guide | How to start and run a home tiffin service | chapter ≈ 1,000 words |
| picture-book | A little elephant who learns to share (reader: child) | part = 6 pages |

Model: `deepseek-flash` (DeepSeek-V4.1-Flash), thinking off, for writing and for the judge, in both tiers.
A side comparison writes one course chapter, English and Hindi, on `deepseek-flash` thinking on,
`deepseek-v4-pro` thinking off and thinking on (same key, same provider), to measure thinking tokens (row 9)
and score them by the same rubric.

## Pipeline per book

1. Outline call: title, subtitle, back-cover text, the chapter (or part) titles.
2. One writing call per chapter, JSON; code fills the image places with placeholder ids and validates the
   chapter against `book-schema.json` (`$defs` of the type's body). Code checks: valid schema, words 70% to
   150% of target, Hindi ≥ 80% Devanagari letters. A failed code check retries the call, at most 2 more times.
3. Judge call per chapter, same model, scores the rubric below. A failed chapter is rewritten once with the
   judge's issues and judged once more; if it fails again it is kept and counted as a final failure.

Every call's tokens are recorded: input (cache hit / miss), output, reasoning, elapsed time.

## Rubric (judge, and AC2)

Five criteria, 1 to 5: accuracy and safety; usefulness for the reader; clarity for the reader level;
language (natural, correct script, no mixed-in English for Hindi beyond common terms); fit to the type's
template. **Pass** = every criterion ≥ 3 and mean ≥ 3.5. A model is **good enough for a tier** when ≥ 90%
of its chapters pass at the first judge call and ≥ 98% after the one retry. This is an AI judge's score, the
same model as the writer: a blind human scoring (row 21) stays open.

## Expected spend (stated before the run)

Price: https://api-docs.deepseek.com/quick_start/pricing (read 2026-12-28): flash $0.30 in (miss), $0.006
(hit), $1.20 out at peak; off-peak half. Assumed 1.6 output tokens a word in English and 4.8 in Hindi
(UNVERIFIED guesses; the Basic run measures them).
Words: Basic ≈ 26,000 per language, Premium ≈ 170,000. Output ≈ 1.26 M tokens; judge input about the same; ≈ 420 writing calls of ≈ 1,500 input tokens.
**Expected: ≈ $2.2 at the peak price, ≈ $1.10 billed off-peak.** Side comparison ≈ $0.05.

## Stop rule

- Calls are made only in DeepSeek's off-peak hours (outside 01:00-04:00 and 06:00-10:00 UTC, Mon-Fri);
  the script refuses otherwise.
- Hard cap: no new call once the billed total reaches **$1.80** (owner's limit for this card: $2).
- Stages: (A) side comparison and the 8 Basic books; (B) Premium English; (C) Premium Hindi. Before B and C,
  the script forecasts the stage from tokens per word measured so far, and runs it only if the billed total
  stays under $1.80. A stage not run is recorded as not run, with the forecast.
- The DeepSeek balance is read before and after, so the billed total is checked against the account.
- Done when every stage ran or was refused by the forecast. Time box: this session.
