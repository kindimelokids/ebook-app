// The element library: draws a composed Course book (layout's RenderInput, read as JSON) as the screen PDF, in the arrangement
// of the approved sample (design/book-themes/course-workbook/sample-screen.pdf and its style-spec.md).
// Every value comes from the input: sizes, faces, weights, colours and lengths are the theme's as layout resolved them;
// the book's language and binding side are set by the main file before this library is read (ADR 0003 Decision 6).
// Text is set as strings from the JSON, never parsed as markup.

#let mm(x) = x * 1mm
#let colour(c) = rgb(c.rgb)
// The theme's spacing steps s1 to s7 are steps 0 to 6.
#let step(input, i) = mm(input.spacingMm.steps.at(i))
#let hair(input) = mm(input.spacingMm.ruleHair) + colour(input.colours.rule)
#let ink-hair(input) = mm(input.spacingMm.ruleHair) + colour(input.colours.ink)
#let bar(input, c) = mm(input.spacingMm.ruleBar) + colour(c)
#let radius(input) = mm(input.spacingMm.radius)
// The height of a page's text area: what a block kept whole must fit in.
#let text-height(input) = mm(input.page.heightMm - input.page.margins.topMm - input.page.margins.bottomMm)

// One run of text in its style, inline: pieces of one line are set side by side with it. The line box is exactly 1em tall.
#let span(input, run) = {
  let s = input.styles.at(run.style)
  set text(
    font: s.family,
    size: s.sizePt * 1pt,
    weight: s.weight,
    style: if s.italic { "italic" } else { "normal" },
    fill: colour(s.colour),
    lang: run.lang,
    dir: if run.dir == "rtl" { rtl } else { ltr },
    top-edge: 0.8em,
    bottom-edge: -0.2em,
  )
  run.text
}

// Lines set in a style's leading, so the leading gives the style's line height. A paragraph rule ends the paragraph it is in,
// so a line of several pieces is set inside one of these, and each piece with `span`.
#let lines(input, style, body) = {
  let s = input.styles.at(style)
  let gap = (s.lineHeight - 1) * s.sizePt * 1pt
  set par(leading: gap, spacing: gap, justify: false)
  body
}

// One run of text in its style, as a paragraph of its own.
#let txt(input, run) = lines(input, run.style, span(input, run))

// A run with other text in place of its own, in the run's style, language and direction; or in another style.
#let retext(run, text, style: none) = (text: text, style: if style == none { run.style } else { style }, lang: run.lang, dir: run.dir)

// A paragraph: a run as a block, with the theme's step `after` below it (none: nothing below it).
#let para(input, run, after: 1) = block(width: 100%, spacing: 0pt, below: if after == none { 0pt } else { step(input, after) }, txt(input, run))

// A heading that is also a bookmark (the screen PDF keeps bookmarks, ADR 0003 Decision 4), labelled for the contents to link to.
#let marked(input, body, level, id) = [#heading(level: level, outlined: false, bookmarked: true, body)#label(id)]

// A heading with the accent rule under it (the sample's h2: contents, extras, answer key titles). Sticky: it stays with what follows.
#let ruled(input, body) = block(
  width: 100%,
  spacing: 0pt,
  below: step(input, 2),
  inset: (bottom: step(input, 0)),
  stroke: (bottom: bar(input, input.colours.accent)),
  sticky: true,
  body,
)

// A picture in its frame, or the frame alone, in the frame's ground, when the picture is not given yet.
#let picture(input, el, ground: none) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  let fill = if ground == none { colour(input.colours.accentTint) } else { ground }
  block(width: w, height: h, radius: radius(input), clip: true, fill: fill, spacing: 0pt, if "file" in el { image(el.file, width: w, height: h, fit: "cover") })
}

// A fixed box: its text is clipped to the box, and an overflow is marked for the adapter to read (ADR 0003 Decision 5).
#let fixed-box(ref, height, body) = layout(size => {
  let needed = measure(block(width: size.width, body)).height
  block(width: size.width, height: height, clip: true, {
    if needed > height { [#metadata((partRef: ref, neededPt: needed.pt(), boxPt: height.pt()))<overflow>] }
    body
  })
})

// A grey field to write in, `lines` write lines high, on a base rule.
#let write-field(input, lines) = block(
  width: 100%,
  height: lines * mm(input.spacingMm.writeLine),
  spacing: 0pt,
  fill: colour(input.colours.write),
  radius: radius(input),
  stroke: (bottom: mm(input.spacingMm.rule) + colour(input.colours.rule)),
)

#let tick-box(input) = box(width: step(input, 2), height: step(input, 2), radius: step(input, 0), stroke: mm(input.spacingMm.rule) + colour(input.colours.ink))

// A line to tick: a box, then its cells side by side.
#let tick-line(input, ..cells) = block(spacing: 0pt, below: step(input, 1), grid(
  columns: (auto,) * cells.pos().len() + (1fr,),
  column-gutter: step(input, 1),
  align: horizon,
  tick-box(input), ..cells.pos(),
))

// Whether the outer side of page `n` is its right side: the binding is on the left of an ltr book, on the right of an rtl one,
// as the main file sets it.
#let outer-right(input, n) = calc.odd(n) == (input.language.dir != "rtl")
// The side column with its gap: the room a chapter's pages keep on their outer side.
#let side-room(input) = mm(input.page.columns.sideMm + input.page.columns.gapMm)

// `body` widened over the side column, on the outer side of the page it is on.
#let over-side(input, body) = context pad(..if outer-right(input, here().page()) { (right: -side-room(input)) } else { (left: -side-room(input)) }, body)

// `body` in the side column, level with the place it is put in the main column.
#let aside(input, body) = context {
  let cols = input.page.columns
  let dx = if outer-right(input, here().page()) { mm(cols.mainMm + cols.gapMm) } else { -side-room(input) }
  place(left, dx: dx, block(width: mm(cols.sideMm), spacing: 0pt, body))
}

// A part's pages. A part with a folio shows its running head, over a hairline, and the page number, both on the outer side.
// `margin` replaces the page's margins (the covers are set on the theme's s7 all round). A part with `side` keeps the side
// column on the outer side of each page, out of its text area: the text runs in the main column, on the inner side, on every
// page it reaches, and the running head and folio reach over the side column.
#let part-page(input, part, body, fill: none, margin: none, side: false) = {
  let p = input.page
  let m = p.margins
  let head = input.styles.runningHead
  let line-box = head.sizePt * head.lineHeight * 1pt
  let rule-box = line-box + step(input, 0) + mm(input.spacingMm.ruleHair)
  let outer(odd, content) = align(if odd { end } else { start }, content)
  let wide(content) = if side { over-side(input, content) } else { content }
  page(
    width: mm(p.widthMm),
    height: mm(p.heightMm),
    margin: if margin != none { margin } else {
      (top: mm(m.topMm), bottom: mm(m.bottomMm), inside: mm(m.innerMm), outside: mm(m.outerMm) + if side { side-room(input) } else { 0pt })
    },
    fill: fill,
    header-ascent: mm(m.topMm - p.headFromEdgeMm) - rule-box,
    footer-descent: mm(m.bottomMm - p.headFromEdgeMm) - line-box,
    header: if part.folio {
      context {
        let odd = calc.odd(here().page())
        wide(block(width: 100%, spacing: 0pt, inset: (bottom: step(input, 0)), stroke: (bottom: ink-hair(input)),
          outer(odd, txt(input, if odd { part.runningHead.odd } else { part.runningHead.even }))))
      }
    },
    footer: if part.folio {
      context {
        let n = here().page()
        wide(outer(calc.odd(n), txt(input, (text: str(n), style: "folio", lang: part.runningHead.odd.lang, dir: part.runningHead.odd.dir))))
      }
    },
    body,
  )
}

// A short bar in a colour, the covers' and title page's mark.
#let mark(input, c) = block(width: step(input, 6), height: mm(input.spacingMm.ruleBar), fill: colour(c), spacing: 0pt)

// The front cover: the bar, the title first, the subtitle, the picture on paper, and the author at the foot under a key rule.
#let cover(input, part) = part-page(input, part, fill: colour(input.styles.coverTitle.reversedOn), margin: step(input, 6), {
  mark(input, input.colours.key)
  v(step(input, 4))
  para(input, part.title, after: none)
  if part.subtitle != none { v(step(input, 3)); para(input, part.subtitle, after: none) }
  v(step(input, 6))
  align(center, picture(input, part.image, ground: colour(input.colours.paper)))
  v(1fr)
  block(width: 100%, spacing: 0pt, inset: (top: step(input, 2)), stroke: (top: mm(input.spacingMm.rule) + colour(input.colours.key)), txt(input, part.author))
})

// The title page: the bar, title, subtitle and author, set a third of the way down.
#let title-page(input, part) = part-page(input, part, {
  v(3 * step(input, 6))
  mark(input, input.colours.accent)
  v(step(input, 4))
  para(input, part.title, after: none)
  if part.subtitle != none { v(step(input, 3)); para(input, part.subtitle, after: none) }
  v(3 * step(input, 6))
  para(input, part.author, after: 0)
})

#let copyright(input, part) = part-page(input, part, {
  v(1fr)
  para(input, part.line, after: 1)
  para(input, part.title, after: none)
})

// The disclaimer page: each wording's heading, ruled and kept with its first lines, then its paragraphs in the main column's
// measure. It runs onto further pages when it needs them; nothing on it is a fixed box (ADR 0003 Decision 5).
#let disclaimer(input, part) = part-page(input, part, {
  for (k, w) in part.wordings.enumerate() {
    if k > 0 { v(step(input, 4)) }
    ruled(input, txt(input, w.heading))
    block(width: mm(input.page.columns.mainMm), spacing: 0pt, for p in w.paragraphs { para(input, p, after: 1) })
  }
})

// A contents row: its text, a dotted leader, and the page its target starts on.
#let contents-row(input, run, target, indent: 0pt, above: 0pt) = block(width: 100%, spacing: 0pt, above: above, pad(left: indent, link(target, lines(input, run.style, {
  span(input, run)
  h(step(input, 1))
  box(width: 1fr, line(length: 100%, stroke: (thickness: mm(input.spacingMm.ruleHair), paint: colour(input.colours.ink), dash: "dotted")))
  h(step(input, 1))
  context span(input, retext(run, str(locate(target).page())))
}))))

// The line naming a chapter's extras, in the contents and on its opener: their headings, in order.
#let extras-text(part) = part.extras.map(e => e.heading.text).join(" · ")
#let extras-label(part) = label(part.id + "-extras")

// The contents: chapters, their sections and an extras line each, then the answer key, with leaders to their pages.
#let contents(input, part) = part-page(input, part, {
  ruled(input, txt(input, part.title))
  let chapters = input.parts.filter(p => p.kind == "chapter")
  let extras-row(c) = if c != none and c.extras.len() > 0 {
    contents-row(input, retext(c.extras.first().heading, extras-text(c), style: "contentsSection"), extras-label(c), indent: step(input, 4), above: step(input, 0))
  }
  // The chapter whose rows are being set: its extras line follows its last section.
  let current = none
  for entry in part.entries {
    let number = if entry.number != none { entry.number + "  " } else { "" }
    let run = retext(entry.text, number + entry.text.text)
    if entry.level == "section" {
      contents-row(input, run, label(entry.target), indent: step(input, 4), above: step(input, 1))
    } else {
      extras-row(current)
      current = chapters.find(c => c.id == entry.target)
      contents-row(input, run, label(entry.target), above: step(input, if entry.level == "chapter" { 4 } else { 6 }))
    }
  }
  extras-row(current)
})

// A callout: its label over its text, on a tinted ground with a bar on its inner edge.
#let callout(input, label, body, key: false) = block(
  width: 100%,
  spacing: 0pt,
  below: step(input, 2),
  inset: (x: step(input, 2), y: step(input, 1)),
  radius: (right: radius(input)),
  fill: colour(if key { input.colours.keyTint } else { input.colours.accentTint }),
  stroke: (left: bar(input, if key { input.colours.key } else { input.colours.accent })),
  { para(input, label, after: 0); txt(input, body) },
)

// A block of the main column: `head`, then `body`, with `side` in the side column level with the head. The head and the side
// column are kept together on a page with the start of the body, so neither is left at a page's foot nor runs off it; the block
// is at least as tall as its side column, so the next one starts below it. A side column taller than a page could not be kept
// on one, so it is set in the main column under the head instead, where it can break. Either may be none.
#let beside(input, head, body, side, gap: 1, after: 4) = context {
  let cols = input.page.columns
  let hh = if head == none { 0pt } else { measure(block(width: mm(cols.mainMm), head)).height }
  let hs = if side == none { 0pt } else { measure(block(width: mm(cols.sideMm), side)).height }
  let (body, side, hs) = if hs > text-height(input) { ({ side; body }, none, 0pt) } else { (body, side, hs) }
  let hb = measure(block(width: mm(cols.mainMm), body)).height
  block(width: 100%, spacing: 0pt, below: step(input, after), {
    if head != none or side != none {
      let top = calc.max(hh, hs)
      block(width: 100%, height: top, spacing: 0pt, breakable: false, sticky: true, { if side != none { aside(input, side) }; head })
      v(hh - top)
      if head != none { v(step(input, gap)) }
    }
    body
    if hs > hh + hb { v(hs - hh - hb) }
  })
}

// A section: its heading with the number in a chip over an accent bar, its paragraphs and its figure in the main column, its
// callouts in the side column.
#let section(input, s) = {
  let number = span(input, retext(s.heading, s.number))
  let chip = context {
    let w = calc.max(measure(number).width + 2 * step(input, 0), step(input, 5))
    box(width: w, inset: (x: step(input, 0)), fill: colour(input.colours.accentTint), stroke: (bottom: bar(input, input.colours.accent)), number)
  }
  beside(
    input,
    block(width: 100%, spacing: 0pt, marked(input, lines(input, s.heading.style, [#chip#h(step(input, 1))#span(input, s.heading)]), 2, s.id)),
    {
      for p in s.paragraphs { para(input, p, after: 1) }
      if s.figure != none {
        block(width: 100%, spacing: 0pt, breakable: false, {
          picture(input, s.figure.image)
          v(step(input, 0))
          txt(input, s.figure.caption)
        })
      }
    },
    if s.callouts.len() > 0 { for c in s.callouts { callout(input, c.label, c.text, key: c.variant != "tip") } },
  )
}

#let numbered(input, n, run) = txt(input, retext(run, str(n) + ". " + run.text))

// A group kept on one page: a question with its options or its field, a tip, a label with what answers it. A group taller
// than a page cannot be kept whole, so it breaks across pages rather than run off the foot of one.
#let together(input, after, body) = block(width: 100%, spacing: 0pt, below: step(input, after), layout(size => {
  let whole = measure(block(width: size.width, body)).height <= text-height(input)
  block(width: 100%, breakable: not whole, spacing: 0pt, body)
}))

// A table kept whole when it fits on a page below `lead`, the height of the sticky heading set right before it; a longer one breaks,
// repeating its header row on every page it runs onto, so no row is shown without its column names and the heading is never
// left alone at a page's foot.
#let headed-table(input, columns, header, lead: 0pt, ..rest) = layout(size => {
  let t = table(
    columns: columns,
    stroke: ink-hair(input),
    inset: (x: step(input, 1), y: step(input, 0)),
    ..rest.named(),
    table.header(..header.map(c => table.cell(fill: colour(input.colours.accentTint), txt(input, c)))),
    ..rest.pos(),
  )
  let whole = measure(block(width: size.width, t)).height + lead <= text-height(input)
  block(width: 100%, breakable: not whole, spacing: 0pt, t)
})

// A worksheet table cell: its text, or a grey cell to write in when it has none.
#let table-cell(input, run) = if run.text == "" {
  table.cell(fill: colour(input.colours.write), block(height: step(input, 3) - 2 * step(input, 0)))
} else { txt(input, run) }

// A tip: its number in a key-colour disc, then its heading and text.
#let tip(input, n, t, label-run) = together(input, 2, grid(
  columns: (step(input, 5), 1fr),
  {
    let d = step(input, 4)
    box(width: d, height: d, radius: 50%, fill: colour(input.colours.key), align(center + horizon, txt(input, retext(label-run, str(n), style: "calloutLabel"))))
  },
  {
    if t.heading != none { para(input, t.heading, after: 0) }
    txt(input, t.text)
  },
))

// One extra in the main column, under its ruled heading; the worksheet's instructions are its note in the side column.
#let extra(input, part, e, first: false) = context {
  let heading-run = if e.kind == "worksheet" and e.title != none { retext(e.heading, e.heading.text + ": " + e.title.text) } else { e.heading }
  let head = ruled(input, lines(input, heading-run.style, [#span(input, heading-run)#if first [#metadata(none)#extras-label(part)]]))
  let side = if e.kind == "worksheet" and e.instructions != none {
    callout(input, retext(e.heading, e.heading.text, style: "calloutLabel"), retext(e.instructions, e.instructions.text, style: "calloutText"))
  } else { none }
  // What stands above a table that comes first, as `beside` sets it: the head, or the side note beside it if taller, and the
  // gap under the head. A side note taller than a page is set under the head, so it stands between them.
  let cols = input.page.columns
  let hs = if side == none { 0pt } else { measure(block(width: mm(cols.sideMm), side)).height }
  let lead = if hs > text-height(input) { 0pt } else { calc.max(measure(block(width: mm(cols.mainMm), head)).height, hs) + step(input, 2) }
  beside(input, head, {
    if e.kind == "tips" {
      for (k, t) in e.tips.enumerate() { tip(input, k + 1, t, e.heading) }
    } else if e.kind == "worksheet" {
      for (k, item) in e.items.enumerate() {
        if item.kind == "write" {
          together(input, 1, { para(input, item.label, after: 0); write-field(input, 1) })
        } else if item.kind == "choose" {
          together(input, 1, { para(input, item.label, after: 0); for o in item.options { tick-line(input, txt(input, o)) } })
        } else if item.kind == "table" {
          let n = item.columns.len()
          headed-table(
            input,
            if n == 1 { (1fr,) } else { (auto,) + (1fr,) * (n - 1) },
            item.columns,
            lead: if k == 0 { lead } else { 0pt },
            ..item.rows.flatten().map(c => table-cell(input, c)),
            ..range(item.blankRows * n).map(_ => table-cell(input, retext(item.columns.first(), ""))),
          )
          v(step(input, 1))
        } else if item.kind == "draw" {
          together(input, 1, {
            para(input, item.label, after: 0)
            rect(width: 100%, height: 60mm, stroke: hair(input), radius: radius(input))
          })
        }
      }
    } else if e.kind == "mcqs" {
      for q in e.questions {
        together(input, 1, {
          block(width: 100%, spacing: 0pt, below: step(input, 0), numbered(input, q.number, q.question))
          pad(left: step(input, 5), grid(
            columns: (1fr, 1fr),
            column-gutter: step(input, 2),
            ..q.options.map(o => pad(y: step(input, 0) / 2, grid(
              columns: (step(input, 3), 1fr),
              txt(input, retext(o.label, o.label.text + ".")),
              txt(input, o.text),
            ))),
          ))
        })
      }
    } else if e.kind == "qna" {
      for q in e.questions {
        together(input, 2, { block(width: 100%, spacing: 0pt, below: step(input, 0), numbered(input, q.number, q.question)); write-field(input, 3) })
      }
    } else if e.kind == "checklist" {
      let box-col = step(input, 6)
      headed-table(
        input,
        (1fr, box-col, box-col, box-col),
        e.columns,
        lead: lead,
        align: (start + horizon, center + horizon, center + horizon, center + horizon),
        ..e.statements.map(s => (txt(input, s), tick-box(input), tick-box(input), tick-box(input))).flatten(),
      )
    }
  }, side, gap: 2)
}

// A chapter's opener, over both columns: its numeral beside its kicker and title, its lead, its picture, and the ruled list of
// what the chapter holds.
#let opener(input, part) = over-side(input, {
  grid(
    columns: (auto, 1fr),
    column-gutter: step(input, 4),
    align: bottom,
    txt(input, part.numeral),
    { para(input, part.kicker, after: none); block(width: 100%, spacing: 0pt, marked(input, txt(input, part.title), 1, part.id)) },
  )
  v(step(input, 3))
  if part.intro != none { para(input, part.intro, after: none) }
  v(step(input, 4))
  picture(input, part.image)
  v(step(input, 4))
  let item(number, run) = block(width: 100%, spacing: 0pt, inset: (y: step(input, 0)), stroke: (bottom: hair(input)), grid(
    columns: (step(input, 5), 1fr),
    txt(input, retext(run, number, style: "contentsSection")),
    txt(input, retext(run, run.text, style: "contentsSection")),
  ))
  for s in part.sections { item(s.number, s.heading) }
  if part.extras.len() > 0 { item("•", retext(part.extras.first().heading, extras-text(part))) }
})

// A chapter: its opener on a page of its own, then its sections, summary and extras in the main column.
#let chapter(input, part) = part-page(input, part, side: true, {
  opener(input, part)
  pagebreak(weak: true)
  for s in part.sections { section(input, s) }
  block(width: 100%, spacing: 0pt, below: step(input, 4), inset: (x: step(input, 3), y: step(input, 2)), radius: (bottom: radius(input)),
    fill: colour(input.colours.accentTint), stroke: (top: bar(input, input.colours.accent)), {
      para(input, part.summary.label, after: 0)
      for p in part.summary.paragraphs { para(input, p, after: none) }
    })
  for (k, e) in part.extras.enumerate() { extra(input, part, e, first: k == 0) }
})

// The answer key: in two columns, each chapter kept together: its quiz letters as chips, then its model answers. When the
// chapters fit on one page, the columns are balanced: the first ends after the chapter that brings it nearest half the height.
#let answer-key(input, part) = part-page(input, part, {
  let title = ruled(input, marked(input, txt(input, part.title), 1, part.id))
  title
  let group(c) = {
    block(width: 100%, spacing: 0pt, below: step(input, 1), inset: (bottom: step(input, 0)), stroke: (bottom: ink-hair(input)), txt(input, c.title))
    let chips = c.mcqs.filter(m => m.answer != none)
    if chips.len() > 0 {
      block(width: 100%, spacing: 0pt, below: step(input, 1), {
        set par(leading: step(input, 0), justify: false)
        chips.map(m => box(inset: (x: step(input, 1)), radius: radius(input), fill: colour(input.colours.accentTint), txt(input, retext(m.answer, str(m.number) + ". " + m.answer.text)))).join(h(step(input, 2)))
      })
    }
    for m in c.mcqs.filter(m => m.explanation != none) { para(input, retext(m.explanation, str(m.number) + ". " + m.explanation.text), after: 1) }
    for q in c.qna { para(input, retext(q.modelAnswer, str(q.number) + ". " + q.modelAnswer.text), after: 1) }
  }
  context {
    let gutter = step(input, 4)
    let width = (mm(input.page.widthMm - input.page.margins.innerMm - input.page.margins.outerMm) - gutter) / 2
    let room = text-height(input) - measure(title).height - step(input, 2)
    let heights = part.chapters.map(c => measure(block(width: width, group(c))).height + step(input, 3))
    let total = heights.sum(default: 0pt)
    let (split, left) = (none, 0pt)
    for k in range(1, part.chapters.len()) {
      left += heights.at(k - 1)
      if split == none or calc.max(left, total - left) < split.at(1) { split = (k, calc.max(left, total - left)) }
    }
    let after = if split != none and split.at(1) <= room { split.at(0) } else { none }
    columns(2, gutter: gutter, for (k, c) in part.chapters.enumerate() {
      together(input, 3, group(c))
      if k + 1 == after { colbreak() }
    })
  }
})

// The back cover: title, a key bar, the description no wider than the main column, and the author at the foot. Its text is one
// fixed box, the page inside the theme's s7 all round: a description too long for it is clipped and marked.
#let back-cover(input, part) = part-page(input, part, fill: colour(input.styles.backCoverTitle.reversedOn), margin: step(input, 6), {
  fixed-box((kind: "back-cover"), mm(input.page.heightMm) - 2 * step(input, 6), {
    para(input, part.title, after: none)
    v(step(input, 4))
    mark(input, input.colours.key)
    v(step(input, 4))
    block(width: mm(input.page.columns.mainMm), spacing: 0pt, for d in part.description { para(input, d, after: 3) })
    v(1fr)
    para(input, part.author, after: none)
  })
})

#let draw = (
  "cover": cover,
  "title-page": title-page,
  "copyright": copyright,
  "disclaimer": disclaimer,
  "contents": contents,
  "chapter": chapter,
  "answer-key": answer-key,
  "back-cover": back-cover,
)

// The document's title, for its metadata: the title on the cover.
#let title-of(input) = input.parts.find(p => p.kind == "cover").title.text

// The book: each part on pages of its own, in book order (feature-05 AC3). The root face is the theme's body face.
#let book(input) = {
  set text(font: input.styles.body.family, size: input.styles.body.sizePt * 1pt, fill: colour(input.colours.ink))
  show heading: it => it.body
  for part in input.parts { (draw.at(part.kind))(input, part) }
}
