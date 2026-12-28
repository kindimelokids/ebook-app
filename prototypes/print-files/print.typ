// File B: a Typst print interior in the Course workbook's look (demo/theme/course.css tokens), made only to be
// checked against the print rules. A4 trim, 0.125 in bleed on top, bottom and the outside edge (not the binding
// side), binding left. Pictures: photo.jpg and diagram.png, each 2008x1340 px placed 170 mm wide (300 ppi).
//   typst compile print.typ B-typst.pdf      (photo.jpg and diagram.png beside this file)
#let accent = rgb("#0B5C63")
#let accent-tint = rgb("#E2F0F0")
#let key = rgb("#F4B740")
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
    set text(font: head-font, size: 9pt)
    if n > 2 { if calc.odd(n) { align(right, str(n)) } else { align(left, str(n)) } }
  })
#set text(font: body-font, size: 11pt, fill: black)
#set par(justify: true, leading: 0.6em, spacing: 1em)
#show heading: set text(font: head-font, fill: accent, weight: "bold")
#show heading.where(level: 1): set text(size: 30pt)
#show heading.where(level: 2): set text(size: 17pt)

// page 1: title page (the print interior's first page has no cover art, feature-05 AC25)
#align(center + horizon)[
  #text(font: head-font, size: 44pt, weight: "bold", fill: accent)[Personal finance basics]
  #v(6mm)
  #text(font: head-font, size: 14pt)[for first-time earners]
]
#pagebreak()

// page 2: copyright
#align(bottom)[#text(size: 9pt)[Copyright 2026 Sample author. All rights reserved.]]
#pagebreak()

// page 3: a chapter opener whose colour band runs off the top and outside edges into the bleed
#place(top + left, dx: -20mm, dy: -22mm - bleed,
  rect(width: 210mm + bleed, height: 90mm + bleed, fill: accent))
#place(top + left, dy: 20mm, text(font: head-font, size: 96pt, weight: "bold", fill: white)[1])
#v(80mm)
= Your first salary
#filler

// page 4-5: body, a full-width photo at 300 ppi, a callout, a diagram, a table
#pagebreak()
== Where it goes
#lorem(120)
#figure(image("photo.jpg", width: 2008 / 300 * 1in), caption: text(size: 9pt)[A photograph, 300 ppi at print size.])
#block(fill: accent-tint, inset: 4mm, stroke: (left: 1.5mm + accent), width: 100%,
  text(font: head-font, size: 10pt)[Tip: write down every spend for one month before you make a budget.])
#lorem(90)
#pagebreak()
#figure(image("diagram.png", width: 2008 / 300 * 1in), caption: text(size: 9pt)[A diagram, 300 ppi at print size.])
#table(columns: 3, fill: (_, y) => if y == 0 { key },
  [*Item*], [*Share*], [*Example (Rs)*],
  [Needs], [50%], [12,500], [Wants], [30%], [7,500], [Savings], [20%], [5,000])
#lorem(150)
#pagebreak()
#lorem(400)
