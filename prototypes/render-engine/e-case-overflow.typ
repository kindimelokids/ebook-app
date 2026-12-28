// File E (Q2): one case page, seven parts in fixed-height rows. Each row measures its text and writes a metadata
// mark <overflow> when the text is taller than the row; the text is clipped to its row, never drawn into the next.
// Row heights: p4-03's capacity in lines per part (ac3_part_capacity.csv). Words: the sample's mean per part.
//   typst compile --input fill=base|treat15|all2 e-case-overflow.typ E.pdf
//   typst query   --input fill=... e-case-overflow.typ "<overflow>" --field value
#let fill = sys.inputs.at("fill", default: "base")
#let parts = (
  // name, lines (capacity), sample mean words (rounded)
  ("Complaints", 4, 20), ("Diagnosis", 2, 10), ("Investigations", 3, 20), ("Treatment", 5, 39),
  ("Advice", 4, 18), ("Follow-up", 2, 13), ("Complications", 3, 18),
)
#let scale(name) = if fill == "all2" { 2.0 } else if fill == "treat15" and name == "Treatment" { 1.5 } else { 1.0 }
#let size = 10pt
#let lead = 0.65em
#set page(paper: "a4", margin: 20mm)
#set text(font: "Charter", size: size)
#set par(leading: lead, justify: false)

#let row(name, lines, words) = context {
  let pitch = measure[A].height + lead.to-absolute()
  let h = lines * pitch
  let body = lorem(int(calc.round(words * scale(name))))
  grid(columns: (32mm, 1fr), gutter: 3mm,
    text(weight: "bold")[#name],
    layout(sz => {
      let need = measure(block(width: sz.width, body)).height
      if need > h + 0.01pt {
        [#metadata((part: name, need_pt: need.pt(), row_pt: h.pt(), words: int(calc.round(words * scale(name))))) <overflow>]
      }
      block(width: 100%, height: h, clip: true, stroke: 0.3pt + gray, body)
    }))
  v(2mm)
}

= Case 7 (fill: #fill)
#for (name, lines, words) in parts { row(name, lines, words) }
