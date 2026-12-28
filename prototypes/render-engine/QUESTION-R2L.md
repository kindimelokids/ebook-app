# p4-13 round 1, High 1 — what sets `/ViewerPreferences /Direction` in Typst? (committed before code and results)

Round 1 found ADR 0003 Decision 6 inferred the all-Urdu case from `p4-04`'s mixed book (language set per chapter,
`/L2R`). This asks the rule directly. Typst 0.15.1, the same sha256-checked binary; this Mac; no account or key.

## Q5 — Which documents get `/Direction /R2L`, and does the same rule move the binding side?

Five small files (`g-r2l.typ`, chosen by `--input case=…`), each with an A5 page, `binding: auto`, 3 mm bleed on
top, bottom and outside, so the TrimBox shows the binding side. Two Urdu pages and, where named, an English title page:

| Case | Document-level `set text(lang:)` | Content |
|---|---|---|
| G1 | `ur`, first line | all Urdu |
| G2 | none (default `en`) | a mixed book: English chapter, Urdu chapter, each `set text(lang:)` inside its chapter (the bench's way) |
| G3 | none | English title page first, then Urdu chapters, each with `lang: "ur"` inside the chapter |
| G4 | `ur`, first line | English title page in `text(lang: "en")`, then Urdu (the template rule a book would use) |
| G5 | `ur`, but written after the English title page | English title page, then Urdu |

Read from each PDF with pypdf: the catalog's `/ViewerPreferences /Direction`, `/Lang`, and page 1's and page 2's
TrimBox within the MediaBox (bleed on the left means binding on the right).

**Answer:** the rule that sets `/Direction`, and whether binding follows it. **Stop rule:** one compile per case, no
change to the file after the first results; a case that does not compile is recorded as such.
