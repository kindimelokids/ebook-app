# p4-10-print-files — the questions and the stop rules, committed before any result

> Card `p4-10-print-files` (research rows 19-20, P4-e), PDF half only (owner, 2026-12-28: local first; the
> question to print services is written, not sent). This file is committed before any check is run or any
> picture is encoded. Results go to `knowledge-repo/projects/ebook-generator/prototypes/print-files/README.md`.

## Q1 — Do the PDFs we generate pass the print services' published file rules?

**Files checked (two):**

- **A. The demo's PDF as it is today** (Chrome, `ebook-app/demo`, `DEMO_SAMPLE_TEXT=1`, a 24-page Course workbook):
  the only PDF the app generates now.
- **B. A Typst print interior made here** (`print.typ`): A4 trim plus 0.125 in bleed on the three outer edges, a
  TrimBox and BleedBox, body text, a full-width picture at 300 ppi, a picture to the bleed edge. Typst ranked first
  in `p4-04-renderer-bench`; no renderer ADR exists yet, so both are checked.

**Rules:** only rules quoted from a print service's own page, each with its URL: Amazon KDP and IngramSpark (the two
`feature-08` AC18 names) and Pothi.com (India). A rule with no published source is listed `UNVERIFIED` and not graded.

**Checks, each mechanical (`check_pdf.py`, and `raster.swift` for margins):** page count; MediaBox, TrimBox and
BleedBox against A4 and the bleed rule; every font embedded (FontFile, FontFile2 or FontFile3), and subset or full;
the colour spaces used by content and images (DeviceRGB, DeviceCMYK, DeviceGray, ICCBased); OutputIntent and PDF/X
marker; text colour (100% black only, IngramSpark, text of 24 pt or less); every placed image's effective ppi
(pixels over placed size); transparency (soft masks, constant alpha below 1, transparency groups); smallest text
size; annotations and bookmarks; the inked area's distance to the trim edge (margins), from a 72 dpi render.

**Answer:** per file and per rule, pass, fail or not applicable, with the measured value. Nothing is "fixed" here:
a fail is a finding for the renderer ADR.

## Q2 — How low can JPEG quality go before print suffers?

**Pictures (four), each 2008×1340 px = 170×113.4 mm at 300 ppi (the A4 text width with 20 mm margins):**
1. `photo-landscape`: macOS `/Library/Desktop Pictures/Mojave Day.jpg`, converted to sRGB, centre crop, downscaled.
2. `photo-detail`: macOS `/Library/Desktop Pictures/Flower 1.jpg`, the same way.
3. `flat-illustration`: drawn by `pictures.py`: flat colours, dark outlines, a smooth sky gradient (the likely look
   of a workbook illustration; JPEG's ringing shows on hard edges).
4. `labelled-diagram`: drawn by `pictures.py`: thin lines, 7-14 pt lettering at print size, coloured boxes.

**Steps:** JPEG quality 40, 50, 60, 70, 75, 80, 85, 90, 95, each at chroma subsampling 4:2:0 (the default of
libjpeg-turbo and of sharp, `image-consistency` C7.3) and 4:4:4, encoded with libjpeg-turbo through Pillow. The
reference is the lossless PNG.

**Comparison at print size:** each JPEG and the PNG are placed in a Typst A4 print PDF at exactly 300 ppi; the
embedded image bytes are checked to be the JPEG's own; each page is rendered at 300 dpi with macOS CoreGraphics and
the picture's area is cropped, so a pixel of the crop is a printed 1/300 in. Each crop is scored against the PNG
page's crop with SSIMULACRA2 (Python port `ssimulacra2` 0.3.0) and SSIM.

**Stop rule (the floor):** "no visible loss" = SSIMULACRA2 ≥ 85 against the reference, the score its authors define
as "distortion not noticeable by an average observer in the condition of in-place comparison"
(https://github.com/cloudinary/ssimulacra2). **The floor is the lowest step at which all four pictures score ≥ 85**,
given per subsampling. The floors at 80 ("side-by-side") and 90 ("flicker test") are reported beside it, not used.
Then one by-eye check: the worst picture's crops at the floor and one step below are looked at 1:1 (on screen
that is larger than print size, so stricter). If loss is seen at the floor, the floor moves up one step and that
is recorded. One run of the grid; no steps are added after the results.

**Not tested, stated in the README:** a physical print (no printer or paid proof is used: `UNVERIFIED` until a
proof copy is ordered); CMYK conversion of the pictures; AI-made pictures (none exist yet, `p4-09` deferred).
