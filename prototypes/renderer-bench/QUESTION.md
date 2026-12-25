# p4-04 renderer bench: question, stop rule, ranking rule

Committed before any result (2026-12-25). Throwaway prototype: no app code builds on it.

## Question

Research row 7 (P4-b): for one ~200-page illustrated book in the Phase 3 Course / workbook theme,
with Hindi and Urdu chapters, how fast is each PDF renderer, how much memory does it use, how big
is its file, and does it set the things the themes need?

Renderers: Chrome 159 (installed), WeasyPrint (Homebrew), Typst (Homebrew), react-pdf
(`@react-pdf/renderer`, npm, in this folder only). Prince is not tested: commercial, and its free
build adds a watermark.

## What is measured

- AC1: wall time, peak memory (`/usr/bin/time -l`, plus the summed RSS of the process tree,
  sampled), output size. Three runs per renderer, interleaved round-robin, same machine, same
  `book.json` and the same images.
- AC2: Devanagari shaping, Nastaliq shaping, right-to-left pages, page numbers, running heads,
  image placement, print size with bleed. Judged by eye on rendered page images, and by the PDF's
  boxes read with PDFKit.

## Stop rule

Done when every installed renderer has three timed runs of the same book and its pages have been
looked at, or it failed to render (recorded as a failure, with the error). Time box: one session.
No tuning of one renderer's port after its timed runs.

## Ranking rule

Each AC2 feature is graded `yes` (native), `workaround` (works, with a stated trick) or `no`.
Rank first by the number of `no`, fewest first; then by median wall time; then by median peak
memory; then by median file size. Licence and cost are stated beside the rank, not folded into it.
