// File D (Q1): p4-10's print.typ (app a25b29c) in the same look, with only the changes QUESTION.md names:
//   [1] every colour and the text fill in cmyk();  [2] pictures as CMYK JPEGs, and a photo to the bleed edge;
//   [3] heading(bookmarked: false);  [4] a contents page whose entries carry no link.
// Variant from sys.inputs.variant ("1" = D1). D2/D3 only if a row fails, each change named here first.
//   D2 (after D1 failed row 9 on one run, the 17 pt level-2 heading in the accent colour):
//   [5] text of 24 pt or less in ink only: level-2 headings in ink, not accent. A theme choice, not the engine's
//       (p2-09-feature-08-library.m1 leaves it to the owner); D2 shows the engine can meet the row.
//   typst compile d-print-cmyk.typ D.pdf   (photo-cmyk.jpg, diagram-cmyk.jpg, bleed-cmyk.jpg beside it)
#let variant = sys.inputs.at("variant", default: "1")
#let accent = cmyk(rgb("#0B5C63"))                  // [1]
#let accent-tint = cmyk(rgb("#E2F0F0"))             // [1]
#let key = cmyk(rgb("#F4B740"))                     // [1]
#let ink = cmyk(0%, 0%, 0%, 100%)                   // [1] text: K only
#let paper = cmyk(0%, 0%, 0%, 0%)                   // [1] white on colour
#let body-font = ("Charter", "Georgia")
#let head-font = ("Avenir Next", "Helvetica Neue", "Helvetica")
#let bleed = 0.125in
#let filler = lorem(260)

#set document(title: "Personal finance basics", author: "Sample author")
#set page(paper: "a4", binding: left,
  margin: (inside: 20mm, outside: 18mm, top: 22mm, bottom: 24mm),
  bleed: (top: bleed, bottom: bleed, outside: bleed, inside: 0pt),
  footer: context {
    let n = here().page()
    set text(font: head-font, size: 9pt, fill: ink)
    if n > 2 { if calc.odd(n) { align(right, str(n)) } else { align(left, str(n)) } }
  })
#set text(font: body-font, size: 11pt, fill: ink)
#set par(justify: true, leading: 0.6em, spacing: 1em)
#set heading(bookmarked: false)                     // [3]
#show heading: set text(font: head-font, fill: accent, weight: "bold")
#show heading.where(level: 1): set text(size: 30pt)
#show heading.where(level: 2): set text(size: 17pt)
#show heading.where(level: 2): set text(fill: ink) if variant == "2"   // [5] D2 only (a later show-set wins)
#set table(stroke: 0.5pt + ink)
// [4] an entry is its text, dots and page number, with no link() around it
#show outline.entry: it => block(it.indented(it.prefix(), [#it.body() #box(width: 1fr, repeat[.]) #it.page()]))

// page 1: title page
#align(center + horizon)[
  #text(font: head-font, size: 44pt, weight: "bold", fill: accent)[Personal finance basics]
  #v(6mm)
  #text(font: head-font, size: 14pt)[for first-time earners]
]
#pagebreak()

// page 2: contents [4], with the copyright line at the foot (print.typ's page 2)
#outline(title: text(font: head-font, fill: accent)[Contents])
#align(bottom)[#text(size: 9pt)[Copyright 2026 Sample author. All rights reserved.]]
#pagebreak()

// page 3: a chapter opener whose colour band runs off the top and outside edges into the bleed
#place(top + left, dx: -20mm, dy: -22mm - bleed,
  rect(width: 210mm + bleed, height: 90mm + bleed, fill: accent))
#place(top + left, dy: 20mm, text(font: head-font, size: 96pt, weight: "bold", fill: paper)[1])
#v(80mm)
= Your first salary
#filler

// page 4-5: body, a full-width photo at 300 ppi, a callout, a diagram, a table
#pagebreak()
== Where it goes
#lorem(120)
#figure(image("photo-cmyk.jpg", width: 2008 / 300 * 1in), caption: text(size: 9pt)[A photograph, 300 ppi at print size.])
#block(fill: accent-tint, inset: 4mm, stroke: (left: 1.5mm + accent), width: 100%,
  text(font: head-font, size: 10pt)[Tip: write down every spend for one month before you make a budget.])
#lorem(90)
#pagebreak()
#figure(image("diagram-cmyk.jpg", width: 2008 / 300 * 1in), caption: text(size: 9pt)[A diagram, 300 ppi at print size.])
#table(columns: 3, fill: (_, y) => if y == 0 { key },
  [*Item*], [*Share*], [*Example (Rs)*],
  [Needs], [50%], [12,500], [Wants], [30%], [7,500], [Savings], [20%], [5,000])
#lorem(150)
#pagebreak()
#lorem(400)
#pagebreak()

// page 7 [2]: a chapter opener whose photo runs off the top and outside edges into the bleed (odd page: outside = right)
#place(top + left, dx: -20mm, dy: -22mm - bleed, image("bleed-cmyk.jpg", width: 210mm + bleed))
#v(80mm)
= Saving the first thousand
#filler
