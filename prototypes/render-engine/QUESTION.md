# p4-13 render engine — questions and stop rule (committed before any code or result)

Card `p4-13-adr-render-engine`. Throwaway prototype (Phase 4); no app code builds on it. It informs ADR 0003; it
decides nothing. Machine: this Mac (Intel i7-8850H, 16 GB, macOS 15.7.9). Typst 0.15.1 release binary, sha256
7f9fdd9584866245de9a79e0add8f9236fae6f40a8a45e2c4771ccc14db4e0fa (as p4-04 and p4-10). No account, key or paid service.

The ADR leans on Typst (p4-04 rank 1). These are the assumptions it would rest on that no earlier card measured.

## Q1 — Can a Typst print interior pass the print rules both earlier files failed?

p4-10 graded file B (Typst) FAIL on rows 7 (Grayscale or CMYK), 8 (no ICC profiles), 9 (text <= 24 pt in 100% black)
and 13 (no bookmarks, comments, annotations), and its round-1 finding 2 found Typst tags pictures with an ICC profile.

File D = p4-10's `print.typ` (copied unchanged in look) with only these changes, each named in the file:
1. every theme colour and the text fill written with `cmyk()`; text `cmyk(0%, 0%, 0%, 100%)`;
2. each picture converted to a CMYK JPEG (Pillow, no ICC profile) before Typst reads it, and one photo placed to
   the bleed edge (p4-10 finding 3: only a vector band reached the bleed);
3. `heading(bookmarked: false)`;
4. a contents page (`outline()`), so row 13 is tested where annotations come from; entries without links.

Graded by p4-10's `check_pdf.py` and `grade.py` (app `a25b29c`), copied unchanged.
**Pass:** rows 7, 8, 9, 13 pass, and every row B passed still passes (2, 3, 4, 6, 10, 11, 14, 15, 16).
**Stop rule:** at most 3 variants of D (D1 as above; D2 and D3 only if a row fails, each change named before it runs).
A row still failing after D3 is recorded as a fail, with what was tried.

## Q2 — Can the renderer tell that text overflowed a fixed box, without counting pages?

p4-03 AC3: in Chrome's PDF a case part over its row is drawn over the next part, and the page count never changes, so
counting pages cannot find it. File E: one case page, seven parts in fixed-height rows at p4-03's capacities
(`ac3_part_capacity.csv` lines), each row measuring its text in Typst (`measure` inside `layout`) and writing a
`metadata` mark when the text is taller than the row; the text is clipped to its row.
Three fillings: every part at the sample's length; Treatment at 1.5x; every part at 2x.
**Pass:** `typst query` lists exactly the parts whose measured height exceeds the row, and the PNG of the page shows
no text drawn into another row. **Stop rule:** one file, three fillings, no tuning after the first run.

## Q3 — Is the output independent of the host's fonts, and is the Heavy heading face the port's or Typst's?

p4-04 found Typst embedded Avenir Next Bold where the theme asks weight 800 (Chrome: Heavy). `typst fonts --variants`
on this Mac lists Avenir Next Heavy as weight 900. File F: one page with headings at weight 800 and 900, Hindi in
Kohinoor Devanagari, Urdu in Noto Nastaliq Urdu, compiled twice: with system fonts, and with
`--ignore-system-fonts --font-path <dir>` holding only copies of the four families' files (not committed).
**Pass:** both compiles embed the same font names, and weight 900 embeds Avenir Next Heavy.
**Stop rule:** one file, two compiles.

## Q4 — Time and memory: re-run p4-04's numbers, and a 300-page book (N2's longest)

(a) Re-run p4-04's `run_all.sh` (app `ab859de`) unchanged in a scratch copy: 3 runs per renderer.
(b) The same book model with more chapters, so Typst lays it out at about 300 pages (chapters chosen by page count
before any timing, English/Hindi/Urdu in p4-04's 17:4:4 ratio): 3 timed Typst runs, `/usr/bin/time -l`.
**Pass:** none; numbers are recorded. N2's check is done in the ADR: worst fit-loop renders (p4-03: 6) times the
300-page time. **Stop rule:** one run of (a), three Typst runs of (b), no change to a port after its timed runs.

## Not asked

EPUB (decided later), a server or Vercel (`p4-07` deferred), a printed proof, a native reader of Hindi or Urdu.
