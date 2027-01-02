// The element library: draws a composed book (layout's RenderInput, read as JSON) as the screen PDF, in the arrangement of its
// type's approved sample: a Course book's (design/book-themes/course-workbook/sample-screen.pdf and its style-spec.md), a case
// book's (design/book-themes/reference-case-book/sample-a4.pdf and its style-spec.md), a how-to's
// (design/book-themes/how-to-guide/sample-screen.pdf and its style-spec.md) and a picture book's
// (design/book-themes/picture-book/sample-screen.pdf and its STYLE.md).
// Every value comes from the input: sizes, faces, weights, colours and lengths are the theme's as layout resolved them, given to
// each function as `theme`, the input's page, styles, colours, spacingMm and language, never the whole input;
// the book's language and binding side are set by the main file before this library is read (ADR 0003 Decision 6).
// Text is set as strings from the JSON, never parsed as markup.

#let mm(x) = x * 1mm
#let colour(c) = rgb(c.rgb)
// The theme's spacing steps s1 to s7 are steps 0 to 6.
#let step(theme, i) = mm(theme.spacingMm.steps.at(i))
#let hair(theme) = mm(theme.spacingMm.ruleHair) + colour(theme.colours.rule)
#let ink-hair(theme) = mm(theme.spacingMm.ruleHair) + colour(theme.colours.ink)
#let bar(theme, c) = mm(theme.spacingMm.ruleBar) + colour(c)
#let radius(theme) = mm(theme.spacingMm.radius)
// The height of a page's text area: what a block kept whole must fit in.
#let text-height(theme) = mm(theme.page.heightMm - theme.page.margins.topMm - theme.page.margins.bottomMm)
// The width of a page's text area, the side column's room included.
#let text-width(theme) = mm(theme.page.widthMm - theme.page.margins.innerMm - theme.page.margins.outerMm)

// One run of text in its style, inline: pieces of one line are set side by side with it. Its line box is its style's line
// height, as CSS sets it: 1em, 0.8em of it above the baseline, with half the leading above it and half below. A line of pieces in
// several styles is as tall as the tallest. A style may set its text in capitals and space its letters (CSS's `text-transform`
// and `letter-spacing`); a script with no capitals is unchanged.
#let span(theme, run) = {
  let s = theme.styles.at(run.style)
  let half = (s.lineHeight - 1) / 2
  set text(
    font: s.family,
    size: s.sizePt * 1pt,
    weight: s.weight,
    style: if s.italic { "italic" } else { "normal" },
    fill: colour(s.colour),
    lang: run.lang,
    dir: if run.dir == "rtl" { rtl } else { ltr },
    top-edge: (0.8 + half) * 1em,
    bottom-edge: -(0.2 + half) * 1em,
    tracking: s.at("trackingEm", default: 0) * 1em,
  )
  if s.at("upper", default: false) { upper(run.text) } else { run.text }
}

// Lines set one on the next: each piece's line box (`span`) holds its style's leading, so nothing is added between lines. A
// paragraph rule ends the paragraph it is in, so a line of several pieces is set inside one of these, and each piece with `span`.
#let lines(body) = {
  set par(leading: 0pt, spacing: 0pt, justify: false)
  body
}

// One run of text in its style, as a paragraph of its own.
#let txt(theme, run) = lines(span(theme, run))

// A run with other text in place of its own, in the run's style, language and direction; or in another style.
#let retext(run, text, style: none) = (text: text, style: if style == none { run.style } else { style }, lang: run.lang, dir: run.dir)

// A paragraph: a run as a block, with the theme's step `after` below it (none: nothing below it).
#let para(theme, run, after: 1) = block(width: 100%, spacing: 0pt, below: if after == none { 0pt } else { step(theme, after) }, txt(theme, run))

// A heading that is also a bookmark (the screen PDF keeps bookmarks, ADR 0003 Decision 4), labelled for the contents to link to.
#let marked(theme, body, level, id) = [#heading(level: level, outlined: false, bookmarked: true, body)#label(id)]

// A title as CSS's `text-wrap: balance` sets it: in the narrowest width that keeps its number of lines, so its lines are as even as
// they can be (the sample's cover and title page break "Organise Your / Home in Small Steps"). With an `id`, the title is a heading
// of the first level labelled `id`; the heading holds the text itself, so its bookmark carries the title's words.
#let balanced(theme, run, id: none) = layout(size => {
  let body = txt(theme, run)
  let full = measure(block(width: size.width, body)).height
  let (narrow, wide) = (0pt, size.width)
  for _ in range(16) {
    let mid = (narrow + wide) / 2
    if measure(block(width: mid, body)).height <= full { wide = mid } else { narrow = mid }
  }
  block(width: wide, spacing: 0pt, if id == none { body } else { marked(theme, body, 1, id) })
})

// A heading with the accent rule under it (the sample's h2: contents, extras, answer key titles). Sticky: it stays with what follows.
// It is as tall as the h2's box: its line, s1, then the rule (drawn on the box's edge, so half of it below).
#let ruled(theme, body) = block(
  width: 100%,
  spacing: 0pt,
  below: step(theme, 2),
  inset: (bottom: step(theme, 0) + mm(theme.spacingMm.ruleBar)),
  stroke: (bottom: bar(theme, theme.colours.accent)),
  sticky: true,
  body,
)

// A picture in its frame, or the frame alone, in the frame's ground, when the picture is not given yet.
#let picture(theme, el, ground: none) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  let fill = if ground == none { colour(theme.colours.accentTint) } else { ground }
  block(width: w, height: h, radius: radius(theme), clip: true, fill: fill, spacing: 0pt, if "file" in el { image(el.file, width: w, height: h, fit: "cover") })
}

// A fixed box: its text is clipped to the box, and an overflow is marked for the adapter to read (ADR 0003 Decision 5). A text
// that needs the box's height to within a thousandth of a point, the rounding of lengths made in millimetres, fits it.
#let fixed-box(ref, height, body) = layout(size => {
  let needed = measure(block(width: size.width, body)).height
  block(width: size.width, height: height, clip: true, {
    if needed > height + 0.001pt { [#metadata((partRef: ref, neededPt: needed.pt(), boxPt: height.pt()))<overflow>] }
    body
  })
})

// A grey field to write in, `lines` write lines high, on a base rule.
#let write-field(theme, lines) = block(
  width: 100%,
  height: lines * mm(theme.spacingMm.writeLine),
  spacing: 0pt,
  fill: colour(theme.colours.write),
  radius: radius(theme),
  stroke: (bottom: mm(theme.spacingMm.rule) + colour(theme.colours.rule)),
)

#let tick-box(theme) = box(width: step(theme, 2), height: step(theme, 2), radius: step(theme, 0), stroke: mm(theme.spacingMm.rule) + colour(theme.colours.ink))

// A line to tick: a box, then its cells side by side.
#let tick-line(theme, ..cells) = block(spacing: 0pt, below: step(theme, 1), grid(
  columns: (auto,) * cells.pos().len() + (1fr,),
  column-gutter: step(theme, 1),
  align: horizon,
  tick-box(theme), ..cells.pos(),
))

// Whether the outer side of page `n` is its right side: the binding is on the left of an ltr book, on the right of an rtl one,
// as the main file sets it.
#let outer-right(theme, n) = calc.odd(n) == (theme.language.dir != "rtl")
// The side column with its gap: the room a chapter's pages keep on their outer side.
#let side-room(theme) = mm(theme.page.columns.sideMm + theme.page.columns.gapMm)

// `body` widened over the side column, on the outer side of the page it is on.
#let over-side(theme, body) = context pad(..if outer-right(theme, here().page()) { (right: -side-room(theme)) } else { (left: -side-room(theme)) }, body)

// `body` in the side column, level with the place it is put in the main column.
#let aside(theme, body) = context {
  let cols = theme.page.columns
  let dx = if outer-right(theme, here().page()) { mm(cols.mainMm + cols.gapMm) } else { -side-room(theme) }
  place(left, dx: dx, block(width: mm(cols.sideMm), spacing: 0pt, body))
}

// A running head's run in at most `width`, on one line: the run as it is when it fits; else its first words, the most that fit
// with an ellipsis after them, less a comma, colon or stop they end on; else, a first word too wide alone, its first letters, whole
// grapheme clusters, so a Devanagari syllable is never split. Its words are given whole on the pages the head repeats them from
// (the cover and title page, a chapter's bar and bands, the contents, the bookmarks), so a shortened head is no overflow: no part
// the book model names can give a shorter title, and the fit step would rewrite a case for it to no end.
#let one-line(theme, run, width) = {
  let fits(words) = measure(txt(theme, retext(run, words))).width <= width
  if fits(run.text) { return run }
  let first(pieces, glue) = range(1, pieces.len()).rev().map(n => pieces.slice(0, n).join(glue).trim(regex("[\\s,;:.–—।-]+"), at: end) + "…").find(fits)
  let words = first(run.text.split(" ").filter(w => w != ""), " ")
  retext(run, if words != none { words } else { first(run.text.clusters(), "") })
}

// A running head of a `left` and a `right` run, on one line: a side no wider than half the line keeps its width and the other side
// has the rest of it; two sides both wider each have half. A side wider than its share is shortened to it (`one-line`).
#let head-pair(theme, head) = layout(size => {
  let gap = step(theme, 2)
  let room = size.width - gap
  let (start-w, end-w) = (head.left, head.right).map(run => measure(txt(theme, run)).width)
  let widths = if start-w <= room / 2 { (start-w, room - start-w) } else if end-w <= room / 2 { (room - end-w, end-w) } else { (room / 2, room / 2) }
  grid(columns: widths, column-gutter: gap,
    align(start, txt(theme, one-line(theme, head.left, widths.at(0)))), align(end, txt(theme, one-line(theme, head.right, widths.at(1)))))
})

// A part's pages. A part with a folio shows its running head, over a hairline, and the page number, both on the outer side; a
// running head of a `left` and a `right` run shows them both on every page, at either end, on one line (`head-pair`), and a page
// whose theme sets the folio at the centre shows it centred, at its own distance from the foot when the theme gives one.
// `margin` replaces the page's margins (the covers are set on the theme's s7 all round). A part with `side` keeps the side
// column on the outer side of each page, out of its text area: the text runs in the main column, on the inner side, on every
// page it reaches, and the running head and folio reach over the side column.
#let part-page(theme, part, body, fill: none, margin: none, side: false) = {
  let p = theme.page
  let m = p.margins
  let head = theme.styles.runningHead
  let line-box = head.sizePt * head.lineHeight * 1pt
  let rule-box = line-box + step(theme, 0) + mm(theme.spacingMm.ruleHair)
  let outer(odd, content) = align(if odd { end } else { start }, content)
  let wide(content) = if side { over-side(theme, content) } else { content }
  page(
    width: mm(p.widthMm),
    height: mm(p.heightMm),
    margin: if margin != none { margin } else {
      (top: mm(m.topMm), bottom: mm(m.bottomMm), inside: mm(m.innerMm), outside: mm(m.outerMm) + if side { side-room(theme) } else { 0pt })
    },
    fill: fill,
    header-ascent: mm(m.topMm - p.headFromEdgeMm) - rule-box,
    footer-descent: mm(m.bottomMm - p.at("folioFromEdgeMm", default: p.headFromEdgeMm)) - line-box,
    header: if part.folio {
      context {
        let odd = calc.odd(here().page())
        let head = part.runningHead
        wide(block(width: 100%, spacing: 0pt, inset: (bottom: step(theme, 0)), stroke: (bottom: ink-hair(theme)),
          if "left" in head { head-pair(theme, head) } else { outer(odd, txt(theme, if odd { head.odd } else { head.even })) }))
      }
    },
    footer: if part.folio {
      context {
        let n = here().page()
        let any = if "left" in part.runningHead { part.runningHead.left } else { part.runningHead.odd }
        let number = txt(theme, (text: str(n), style: "folio", lang: any.lang, dir: any.dir))
        if p.at("folioAt", default: none) == "centre" { align(center, number) } else { wide(outer(calc.odd(n), number)) }
      }
    },
    body,
  )
}

// A short bar in a colour, the covers' and title page's mark.
#let mark(theme, c) = block(width: step(theme, 6), height: mm(theme.spacingMm.ruleBar), fill: colour(c), spacing: 0pt)

// The front cover: the bar, the title first, the subtitle, the picture on paper, and the author at the foot under a key rule.
#let cover(theme, part) = part-page(theme, part, fill: colour(theme.styles.coverTitle.reversedOn), margin: step(theme, 6), {
  mark(theme, theme.colours.key)
  v(step(theme, 4))
  balanced(theme, part.title)
  if part.subtitle != none { v(step(theme, 3)); para(theme, part.subtitle, after: none) }
  v(step(theme, 6))
  align(center, picture(theme, part.image, ground: colour(theme.colours.paper)))
  v(1fr)
  block(width: 100%, spacing: 0pt, inset: (top: step(theme, 2)), stroke: (top: mm(theme.spacingMm.rule) + colour(theme.colours.key)), txt(theme, part.author))
})

// The title page: the bar, title, subtitle and author, set a third of the way down.
#let title-page(theme, part) = part-page(theme, part, {
  v(3 * step(theme, 6))
  mark(theme, theme.colours.accent)
  v(step(theme, 4))
  balanced(theme, part.title)
  if part.subtitle != none { v(step(theme, 3)); para(theme, part.subtitle, after: none) }
  v(3 * step(theme, 6))
  para(theme, part.author, after: 0)
})

#let copyright(theme, part) = part-page(theme, part, {
  v(1fr)
  para(theme, part.line, after: 1)
  para(theme, part.title, after: none)
})

// The disclaimer page: each wording's heading, ruled and kept with its first lines, then its paragraphs in the main column's
// measure. It runs onto further pages when it needs them; nothing on it is a fixed box (ADR 0003 Decision 5).
#let disclaimer(theme, part) = part-page(theme, part, {
  for (k, w) in part.wordings.enumerate() {
    if k > 0 { v(step(theme, 4)) }
    ruled(theme, txt(theme, w.heading))
    block(width: mm(theme.page.columns.mainMm), spacing: 0pt, for p in w.paragraphs { para(theme, p, after: 1) })
  }
})

// A contents row: its text, a dotted leader, and the page its target starts on.
#let contents-row(theme, run, target, indent: 0pt, above: 0pt) = block(width: 100%, spacing: 0pt, above: above, pad(left: indent, link(target, lines({
  span(theme, run)
  h(step(theme, 1))
  box(width: 1fr, line(length: 100%, stroke: (thickness: mm(theme.spacingMm.ruleHair), paint: colour(theme.colours.ink), dash: "dotted")))
  h(step(theme, 1))
  context span(theme, retext(run, str(locate(target).page())))
}))))

// The contents: chapters, their sections and an extras line each, then the answer key, with leaders to their pages. A
// chapter's extras line, its entry's `extras`, follows the chapter's last section and points at its first extra.
#let contents(theme, part) = part-page(theme, part, {
  ruled(theme, txt(theme, part.title))
  let extras-row(entry) = if entry != none and entry.extras != none {
    contents-row(theme, entry.extras.text, label(entry.extras.target), indent: step(theme, 4), above: step(theme, 0))
  }
  // The chapter entry whose rows are being set: its extras line follows its last section.
  let current = none
  for entry in part.entries {
    let number = if entry.number != none { entry.number + "  " } else { "" }
    let run = retext(entry.text, number + entry.text.text)
    if entry.level == "section" {
      contents-row(theme, run, label(entry.target), indent: step(theme, 4), above: step(theme, 1))
    } else {
      extras-row(current)
      current = if entry.level == "chapter" { entry } else { none }
      contents-row(theme, run, label(entry.target), above: step(theme, if entry.level == "chapter" { 4 } else { 6 }))
    }
  }
  extras-row(current)
})

// A callout: its label over its text, on a tinted ground with a bar on its inner edge.
#let callout(theme, label, body, key: false) = block(
  width: 100%,
  spacing: 0pt,
  below: step(theme, 2),
  inset: (x: step(theme, 2), y: step(theme, 1)),
  radius: (right: radius(theme)),
  fill: colour(if key { theme.colours.keyTint } else { theme.colours.accentTint }),
  stroke: (left: bar(theme, if key { theme.colours.key } else { theme.colours.accent })),
  { para(theme, label, after: 0); txt(theme, body) },
)

// A block of the main column: `head`, then `body`, with `side` in the side column level with the head. The head and the side
// column are kept together on a page with the start of the body, so neither is left at a page's foot nor runs off it; the block
// is at least as tall as its side column, so the next one starts below it. A side column taller than a page could not be kept
// on one, so it is set in the main column under the head instead, where it can break. Either may be none; so may `after`, the
// step below the block.
#let beside(theme, head, body, side, gap: 1, after: 4) = context {
  let cols = theme.page.columns
  let hh = if head == none { 0pt } else { measure(block(width: mm(cols.mainMm), head)).height }
  let hs = if side == none { 0pt } else { measure(block(width: mm(cols.sideMm), side)).height }
  let (body, side, hs) = if hs > text-height(theme) { ({ side; body }, none, 0pt) } else { (body, side, hs) }
  let hb = measure(block(width: mm(cols.mainMm), body)).height
  block(width: 100%, spacing: 0pt, below: if after == none { 0pt } else { step(theme, after) }, {
    if head != none or side != none {
      let top = calc.max(hh, hs)
      block(width: 100%, height: top, spacing: 0pt, breakable: false, sticky: true, { if side != none { aside(theme, side) }; head })
      v(hh - top)
      if head != none { v(step(theme, gap)) }
    }
    body
    if hs > hh + hb { v(hs - hh - hb) }
  })
}

// A section: its heading with the number in a chip over an accent bar (the chip as tall as its line and the bar, as `h3 .num`
// is), its paragraphs and its figure in the main column, its callouts in the side column.
#let section(theme, s) = {
  let number = span(theme, retext(s.heading, s.number))
  let chip = context {
    let w = calc.max(measure(number).width + 2 * step(theme, 0), step(theme, 5))
    box(width: w, inset: (x: step(theme, 0), bottom: mm(theme.spacingMm.ruleBar)), fill: colour(theme.colours.accentTint), stroke: (bottom: bar(theme, theme.colours.accent)), number)
  }
  beside(
    theme,
    block(width: 100%, spacing: 0pt, marked(theme, lines([#chip#h(step(theme, 1))#span(theme, s.heading)]), 2, s.id)),
    {
      for p in s.paragraphs { para(theme, p, after: 1) }
      if s.figure != none {
        block(width: 100%, spacing: 0pt, breakable: false, {
          picture(theme, s.figure.image)
          v(step(theme, 0))
          txt(theme, s.figure.caption)
        })
      }
    },
    if s.callouts.len() > 0 { for c in s.callouts { callout(theme, c.label, c.text, key: c.variant != "tip") } },
  )
}

#let numbered(theme, n, run) = txt(theme, retext(run, str(n) + ". " + run.text))

// A group kept on one page, `below` above the next: a question with its options or its field, a tip, a label with what answers
// it. A group taller than a page cannot be kept whole, so it breaks across pages rather than run off the foot of one.
#let keep(theme, below, body) = block(width: 100%, spacing: 0pt, below: below, layout(size => {
  let whole = measure(block(width: size.width, body)).height <= text-height(theme)
  block(width: 100%, breakable: not whole, spacing: 0pt, body)
}))

// The same, the theme's step `after` above the next.
#let together(theme, after, body) = keep(theme, step(theme, after), body)

// A table kept whole when it fits on a page below `lead`, the height of the sticky heading set right before it; a longer one breaks,
// repeating its header row on every page it runs onto, so no row is shown without its column names and the heading is never
// left alone at a page's foot.
#let headed-table(theme, columns, header, lead: 0pt, ..rest) = layout(size => {
  let t = table(
    columns: columns,
    stroke: ink-hair(theme),
    inset: (x: step(theme, 1), y: step(theme, 0)),
    ..rest.named(),
    table.header(..header.map(c => table.cell(fill: colour(theme.colours.accentTint), txt(theme, c)))),
    ..rest.pos(),
  )
  let whole = measure(block(width: size.width, t)).height + lead <= text-height(theme)
  block(width: 100%, breakable: not whole, spacing: 0pt, t)
})

// A worksheet table cell: its text, or a grey cell to write in when it has none.
#let table-cell(theme, run) = if run.text == "" {
  table.cell(fill: colour(theme.colours.write), block(height: step(theme, 3) - 2 * step(theme, 0)))
} else { txt(theme, run) }

// A tip: its number in a key-colour disc, then its heading and text.
#let tip(theme, n, t, label-run) = together(theme, 2, grid(
  columns: (step(theme, 5), 1fr),
  {
    let d = step(theme, 4)
    box(width: d, height: d, radius: 50%, fill: colour(theme.colours.key), align(center + horizon, txt(theme, retext(label-run, str(n), style: "tipNumber"))))
  },
  {
    if t.heading != none { para(theme, t.heading, after: 0) }
    txt(theme, t.text)
  },
))

// What an extra holds, in the main column, under its head: its tips, worksheet items, quiz questions, questions or checklist.
// `lead` is the height that stands above a table that comes first in it (`headed-table`).
#let extra-body(theme, e, lead) = {
  if e.kind == "tips" {
    for (k, t) in e.tips.enumerate() { tip(theme, k + 1, t, e.heading) }
  } else if e.kind == "worksheet" {
    for (k, item) in e.items.enumerate() {
      if item.kind == "write" {
        together(theme, 1, { para(theme, item.label, after: 0); write-field(theme, 1) })
      } else if item.kind == "choose" {
        together(theme, 1, { para(theme, item.label, after: 0); for o in item.options { tick-line(theme, txt(theme, o)) } })
      } else if item.kind == "table" {
        let n = item.columns.len()
        headed-table(
          theme,
          if n == 1 { (1fr,) } else { (auto,) + (1fr,) * (n - 1) },
          item.columns,
          lead: if k == 0 { lead } else { 0pt },
          ..item.rows.flatten().map(c => table-cell(theme, c)),
          ..range(item.blankRows * n).map(_ => table-cell(theme, retext(item.columns.first(), ""))),
        )
        // A table ends the worksheet with nothing under it (the sample's); an item after it starts a step below.
        if k + 1 < e.items.len() { v(step(theme, 1)) }
      } else if item.kind == "draw" {
        together(theme, 1, {
          para(theme, item.label, after: 0)
          rect(width: 100%, height: 60mm, stroke: hair(theme), radius: radius(theme))
        })
      }
    }
  } else if e.kind == "mcqs" {
    for q in e.questions {
      together(theme, 1, {
        // The number hangs in a column of its own, the question beside it, and the options right under it (`.mcq .q`).
        block(width: 100%, spacing: 0pt, grid(
          columns: (step(theme, 3), 1fr),
          column-gutter: step(theme, 1),
          txt(theme, retext(q.question, str(q.number) + ".", style: "quizNumber")),
          txt(theme, q.question),
        ))
        pad(left: step(theme, 5), grid(
          columns: (1fr, 1fr),
          column-gutter: step(theme, 2),
          ..q.options.map(o => pad(y: step(theme, 0) / 2, grid(
            columns: (step(theme, 3), 1fr),
            txt(theme, retext(o.label, o.label.text + ".")),
            txt(theme, o.text),
          ))),
        ))
      })
    }
  } else if e.kind == "qna" {
    for q in e.questions {
      together(theme, 2, { block(width: 100%, spacing: 0pt, below: step(theme, 0), numbered(theme, q.number, q.question)); write-field(theme, 3) })
    }
  } else if e.kind == "checklist" {
    let box-col = step(theme, 6)
    headed-table(
      theme,
      (1fr, box-col, box-col, box-col),
      e.columns,
      lead: lead,
      align: (start + horizon, center + horizon, center + horizon, center + horizon),
      ..e.statements.map(s => (txt(theme, s), tick-box(theme), tick-box(theme), tick-box(theme))).flatten(),
    )
  }
}

// One extra in the main column, under its ruled heading, labelled with its id for the contents to link to; its note in the side
// column. An extra that fits on a page is kept on one, as the sample sets each (pages 7 to 9); a longer one flows on.
#let extra(theme, e) = context {
  let heading-run = if e.kind == "worksheet" and e.title != none { retext(e.heading, e.heading.text + ": " + e.title.text) } else { e.heading }
  let head = ruled(theme, lines([#span(theme, heading-run)#metadata(none)#label(e.id)]))
  let side = callout(theme, e.note.label, e.note.text, key: e.note.variant != "tip")
  // What stands above a table that comes first in the main column, as `beside` sets it: the head and the gap under it. The side
  // note is beside the table, not above it; one taller than a page is set under the head, so it stands between them.
  let cols = theme.page.columns
  let hs = measure(block(width: mm(cols.sideMm), side)).height
  let lead = if hs > text-height(theme) { 0pt } else { measure(block(width: mm(cols.mainMm), head)).height + step(theme, 2) }
  together(theme, 4, beside(theme, head, extra-body(theme, e, lead), side, gap: 2, after: none))
}

// A chapter's opener, over both columns: its numeral beside its kicker and title, its lead, its picture, and the ruled list of
// what the chapter holds.
#let opener(theme, part) = over-side(theme, {
  grid(
    columns: (auto, 1fr),
    column-gutter: step(theme, 4),
    align: bottom,
    txt(theme, part.numeral),
    { para(theme, part.kicker, after: none); block(width: 100%, spacing: 0pt, marked(theme, txt(theme, part.title), 1, part.id)) },
  )
  v(step(theme, 3))
  if part.intro != none { para(theme, part.intro, after: none) }
  v(step(theme, 4))
  picture(theme, part.image)
  v(step(theme, 4))
  let item(number, run) = block(width: 100%, spacing: 0pt, inset: (y: step(theme, 0)), stroke: (bottom: hair(theme)), grid(
    columns: (step(theme, 5), 1fr),
    txt(theme, retext(run, number, style: "openerNumber")),
    txt(theme, retext(run, run.text, style: "contentsSection")),
  ))
  for s in part.sections { item(s.number, s.heading) }
  if part.openerExtras != none { item("•", part.openerExtras) }
})

// A chapter: its opener on a page of its own, then its sections, summary and extras in the main column.
#let chapter(theme, part) = part-page(theme, part, side: true, {
  opener(theme, part)
  pagebreak(weak: true)
  for s in part.sections { section(theme, s) }
  block(width: 100%, spacing: 0pt, below: step(theme, 4), inset: (x: step(theme, 3), y: step(theme, 2)), radius: (bottom: radius(theme)),
    fill: colour(theme.colours.accentTint), stroke: (top: bar(theme, theme.colours.accent)), {
      para(theme, part.summary.label, after: 0)
      for p in part.summary.paragraphs { para(theme, p, after: none) }
    })
  for e in part.extras { extra(theme, e) }
})

// An answer after its number, the number in a weight of its own: "1. A small task…" (`.key2 p b`).
#let answer(theme, n, run) = block(width: 100%, spacing: 0pt, below: step(theme, 1), lines({
  span(theme, retext(run, str(n) + ".", style: "answerKeyNumber"))
  span(theme, retext(run, " " + run.text))
}))

// The answer key: its title and opening line, then two columns, each chapter kept together: its quiz letters as chips, then its
// model answers. When the chapters fit on one page, the columns are balanced: the first ends after the chapter that brings it
// nearest half the height.
#let answer-key(theme, part) = part-page(theme, part, {
  let head = { ruled(theme, marked(theme, txt(theme, part.title), 1, part.id)); para(theme, part.note, after: 3) }
  head
  let group(c) = {
    block(width: 100%, spacing: 0pt, below: step(theme, 1), inset: (bottom: step(theme, 0)), stroke: (bottom: ink-hair(theme)), txt(theme, c.title))
    let chips = c.mcqs.filter(m => m.answer != none)
    if chips.len() > 0 {
      block(width: 100%, spacing: 0pt, below: step(theme, 1), {
        set par(leading: step(theme, 0), justify: false)
        chips.map(m => box(inset: (x: step(theme, 1)), radius: radius(theme), fill: colour(theme.colours.accentTint), txt(theme, retext(m.answer, str(m.number) + ". " + m.answer.text)))).join(h(step(theme, 2)))
      })
    }
    for m in c.mcqs.filter(m => m.explanation != none) { answer(theme, m.number, m.explanation) }
    for q in c.qna { answer(theme, q.number, q.modelAnswer) }
  }
  context {
    let gutter = step(theme, 4)
    let width = (mm(theme.page.widthMm - theme.page.margins.innerMm - theme.page.margins.outerMm) - gutter) / 2
    // The head measured at the text's width: a block of 100% measured with no width given would set it word by word.
    let room = text-height(theme) - measure(head, width: width * 2 + gutter).height - step(theme, 3)
    let heights = part.chapters.map(c => measure(block(width: width, group(c))).height + step(theme, 3))
    let total = heights.sum(default: 0pt)
    let (split, left) = (none, 0pt)
    for k in range(1, part.chapters.len()) {
      left += heights.at(k - 1)
      if split == none or calc.max(left, total - left) < split.at(1) { split = (k, calc.max(left, total - left)) }
    }
    let after = if split != none and split.at(1) <= room { split.at(0) } else { none }
    columns(2, gutter: gutter, for (k, c) in part.chapters.enumerate() {
      together(theme, 3, group(c))
      if k + 1 == after { colbreak() }
    })
  }
})

// The back cover: title (balanced, as the cover's), a key bar, the description no wider than the main column, and the author at the foot. Its text is one
// fixed box, the page inside the theme's s7 all round: a description too long for it is clipped and marked.
#let back-cover(theme, part) = part-page(theme, part, fill: colour(theme.styles.backCoverTitle.reversedOn), margin: step(theme, 6), {
  fixed-box((kind: "back-cover"), mm(theme.page.heightMm) - 2 * step(theme, 6), {
    balanced(theme, part.title)
    v(step(theme, 4))
    mark(theme, theme.colours.key)
    v(step(theme, 4))
    block(width: mm(theme.page.columns.mainMm), spacing: 0pt, for d in part.description { para(theme, d, after: 3) })
    v(1fr)
    para(theme, part.author, after: none)
  })
})

// ---- A reference / case book (the case theme's style-spec.md and sample-a4.pdf) ----

// A chapter's band, `--band-h` high at the top of the text area: on its first case page the bar, its kicker and title reversed out
// of the accent ground and labelled `id` for the contents and the bookmarks; on its later case pages and over its extras, the
// same box on the tint ground. The box is the same height on every page, so nothing below it moves. The title takes one line in
// its style; one that needs more is set in its long style, which holds two lines (round 1, High 2). A text the box still cannot
// hold is clipped to it and, on the bar (`ref` given), marked as an overflow of the page the bar is on (ADR 0003 Decision 5); the
// later bands set the same words in the same width, so the bar's mark stands for them. The mark names the chapter's first case,
// since a `PartRef` names no chapter title: the writer keeps a title within the two lines (`CASE_CHAPTER_TITLE_MAX`, writer's checks),
// so a title it kept never reaches the mark.
#let band(theme, frame, words, ground, id: none, ref: none) = block(
  width: 100%,
  height: mm(frame.bandMm),
  spacing: 0pt,
  radius: radius(theme),
  clip: true,
  fill: ground,
  inset: (x: step(theme, 3)),
  layout(size => {
    let s = theme.styles.at(words.title.style)
    let one = measure(block(width: size.width, txt(theme, words.title))).height <= s.sizePt * s.lineHeight * 1pt + 0.001pt
    let title = txt(theme, if one { words.title } else { words.titleLong })
    let body = { txt(theme, words.kicker); if id == none { title } else { marked(theme, title, 1, id) } }
    let needed = measure(block(width: size.width, body)).height
    if ref != none and needed > size.height + 0.001pt { [#metadata((partRef: ref, neededPt: needed.pt(), boxPt: size.height.pt()))<overflow>] }
    align(horizon, body)
  }),
)

// A bullet of a case's list: a dot of `--s-1` in the accent (in the alert colour on the alert ground), level with its first line.
#let bullet(theme, item, alert) = {
  let s = theme.styles.at(item.style)
  let d = step(theme, 0)
  block(width: 100%, spacing: 0pt, grid(
    columns: (step(theme, 2), 1fr),
    pad(top: (s.sizePt * s.lineHeight * 1pt - d) / 2, box(width: d, height: d, radius: 50%, fill: colour(if alert { theme.colours.alert } else { theme.colours.accent }))),
    txt(theme, item),
  ))
}

// A numbered line of a case's part, a row of a table such as doses (`.rx`): its number hanging, then its cells in one paragraph a
// space apart, in their styles (the dose bold), each after its label when the line has one (its column's name, small). A row costs
// a line of the body, as a bullet does; a long one wraps under itself.
#let numbered-line(theme, line) = {
  let labels = line.at("labels", default: none)
  let cell(k, c) = {
    let label = if labels == none { none } else { labels.at(k) }
    if label != none { span(theme, label); h(step(theme, 0)) }
    span(theme, c)
  }
  block(width: 100%, spacing: 0pt, grid(
    columns: (step(theme, 3), 1fr),
    txt(theme, line.number),
    lines(line.cells.enumerate().map(((k, c)) => cell(k, c)).join(h(step(theme, 1)))),
  ))
}

// A case's part's blocks, as the content holds them: paragraphs, bulleted lists and numbered lines, a step apart.
#let case-blocks(theme, blocks, alert) = for (k, b) in blocks.enumerate() {
  if k > 0 { v(step(theme, 0)) }
  if b.kind == "paragraph" { txt(theme, b.text) }
  else if b.kind == "list" { for item in b.items { bullet(theme, item, alert) } }
  else if b.kind == "numbered" { for line in b.lines { numbered-line(theme, line) } }
}

// One of a case's seven rows, `height` high: a rule over it, the heading in the `--label-w` column and the text beside it in a
// fixed box, clipped to it and marked when it overflows (ADR 0003 Decision 5). The alert row has the alert ground, a heavier rule
// in the alert colour, and its own padding at the sides.
#let case-row(theme, frame, ref, part, height) = {
  let pad = step(theme, 1)
  block(
    width: 100%,
    height: height,
    spacing: 0pt,
    breakable: false,
    inset: (y: pad, x: if part.alert { pad } else { 0pt }),
    radius: if part.alert { radius(theme) } else { 0pt },
    fill: if part.alert { colour(theme.colours.keyTint) } else { none },
    stroke: (top: if part.alert { mm(theme.spacingMm.rule) + colour(theme.colours.alert) } else { hair(theme) }),
    grid(columns: (mm(frame.labelMm), 1fr), txt(theme, part.heading), fixed-box(ref, height - 2 * pad, case-blocks(theme, part.blocks, part.alert))),
  )
}

// A case on its page, the text area's height, kept whole (feature-05 AC12): the band, the case's number and title in their fixed
// box, its photo (an empty frame of its size while it is not made), and the seven rows in the ratio of the frame's shares of what
// is left. Each box is fixed, so the case takes exactly one page whatever its text.
#let case-page(theme, part, c, first) = {
  let frame = part.frame
  let title = mm(frame.titleMm)
  let rows = text-height(theme) - mm(frame.bandMm) - step(theme, 2) - title - step(theme, 1) - mm(c.photo.heightMm) - step(theme, 2)
  let total = frame.rowShares.sum()
  block(width: 100%, height: text-height(theme), spacing: 0pt, breakable: false, {
    if first {
      band(theme, frame, part, colour(theme.colours.accent), id: part.id, ref: c.partRef)
    } else {
      band(theme, frame, part.band, colour(theme.colours.accentTint))
    }
    v(step(theme, 2))
    fixed-box(c.partRef, title, { txt(theme, c.number); marked(theme, txt(theme, c.title), 2, c.id) })
    v(step(theme, 1))
    picture(theme, c.photo)
    v(step(theme, 2))
    for (k, p) in c.parts.enumerate() { case-row(theme, frame, c.partRef, p, rows * frame.rowShares.at(k) / total) }
  })
}

// One extra of a case chapter, under its heading with the accent bar at its side (`.h3x`), labelled with its id for the contents
// to link to, then its note, when it has one, as a line of use (`.ws-intro`): tips as boxes side by side (`.tips`), each question
// with two ruled writing lines (`.lines`), the others as a Course chapter's. An extra that fits on a page is kept on one; a longer
// one flows on.
#let case-extra(theme, e) = context {
  let heading-run = if e.kind == "worksheet" and e.title != none { retext(e.heading, e.heading.text + ": " + e.title.text) } else { e.heading }
  let head = block(width: 100%, spacing: 0pt, below: step(theme, 1), inset: (left: step(theme, 2)), stroke: (left: bar(theme, theme.colours.key)), sticky: true,
    lines([#span(theme, heading-run)#metadata(none)#label(e.id)]))
  let note = if e.note != none { block(width: 100%, spacing: 0pt, below: step(theme, 1), sticky: true, lines({ span(theme, e.note.label); h(step(theme, 0)); span(theme, e.note.text) })) }
  let lead = measure(block(width: text-width(theme), { head; note })).height
  together(theme, 3, {
    head
    note
    if e.kind == "tips" {
      grid(
        columns: (1fr,) * e.tips.len(),
        column-gutter: step(theme, 2),
        ..e.tips.map(t => block(width: 100%, spacing: 0pt, inset: step(theme, 2), radius: radius(theme), fill: colour(theme.colours.accentTint), stroke: (left: bar(theme, theme.colours.accent)), {
          if t.heading != none { para(theme, t.heading, after: 0) }
          txt(theme, t.text)
        })),
      )
    } else if e.kind == "qna" {
      for q in e.questions {
        together(theme, 2, {
          numbered(theme, q.number, q.question)
          pad(left: step(theme, 3), for _ in range(2) { block(width: 100%, height: mm(theme.spacingMm.writeLine), spacing: 0pt, stroke: (bottom: hair(theme))) })
        })
      }
    } else { extra-body(theme, e, lead) }
  })
}

// A case book's chapter: each case on a page of its own, the first under the chapter's bar, then its extras from the next page,
// under the extras band (feature-05 AC11, Q10).
#let case-chapter(theme, part) = part-page(theme, part, {
  for (k, c) in part.cases.enumerate() {
    if k > 0 { pagebreak() }
    case-page(theme, part, c, k == 0)
  }
  if part.extras.len() > 0 {
    pagebreak()
    band(theme, part.frame, part.extrasBand, colour(theme.colours.accentTint))
    v(step(theme, 3))
    for e in part.extras { case-extra(theme, e) }
  }
})

// ---- A how-to / guide (the how-to theme's style-spec.md and sample-screen.pdf) ----

// One of the how-to's own lengths, as layout gives them on its page.
#let ht(theme, name) = mm(theme.page.howTo.at(name))

// Items one under the next, `gap` apart and `last` above what follows them, each kept on one page when it fits on one (a step, a
// tip, a question, a group of answers).
#let kept(theme, gap, items, last: 0pt) = for (k, item) in items.enumerate() { keep(theme, if k + 1 < items.len() { gap } else { last }, item) }

// A picture in its place, or its place alone on the tint while it is not given: the cover's art edge to edge, a step's in a frame
// with a line round it and small corners (`.frame`).
#let howto-picture(theme, el, framed: false) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  block(
    width: w,
    height: h,
    spacing: 0pt,
    clip: true,
    fill: colour(theme.colours.accentTint),
    radius: if framed { ht(theme, "radiusSmallMm") } else { 0pt },
    stroke: if framed { mm(theme.spacingMm.rule) + colour(theme.colours.rule) } else { none },
    if "file" in el { image(el.file, width: w, height: h, fit: "cover") },
  )
}

// A balanced title (`text-wrap: balance`) as a block with no spacing of its own around it: `layout` alone would bring a block's
// default spacing.
#let balanced-block(theme, run) = block(width: 100%, spacing: 0pt, balanced(theme, run))

// A page heading over a heading rule in the theme's colour (`.xhead`, `.toc h1`): the contents', an extra's and the answer key's.
#let howto-xhead(theme, body) = block(
  width: 100%,
  spacing: 0pt,
  below: step(theme, 3),
  inset: (bottom: step(theme, 2)),
  stroke: (bottom: mm(theme.spacingMm.ruleBar) + colour(theme.colours.accent)),
  sticky: true,
  body,
)

// A part heading (`h2`): its capitals under a heading rule in `rule`, or with none (the mistakes box's). Sticky: it stays with what
// follows.
#let howto-h2(theme, body, rule: none) = block(
  width: 100%,
  spacing: 0pt,
  below: step(theme, 2),
  inset: (top: if rule == none { 0pt } else { step(theme, 1) }),
  stroke: (top: if rule == none { none } else { mm(theme.spacingMm.ruleBar) + colour(rule) }),
  sticky: true,
  body,
)

// Paragraphs a step apart, nothing under the last (`p`).
#let paras(theme, runs) = for (k, p) in runs.enumerate() { para(theme, p, after: if k + 1 < runs.len() { 2 } else { none }) }

// A list with an orange dot before each item, level with its first line (`ul.dots`).
#let dots(theme, items) = for (k, item) in items.enumerate() {
  let s = theme.styles.at(item.style)
  let d = step(theme, 2)
  block(width: 100%, spacing: 0pt, below: if k + 1 < items.len() { step(theme, 1) } else { 0pt }, grid(
    columns: (step(theme, 4), 1fr),
    pad(top: s.lineHeight * s.sizePt * 0.5pt - step(theme, 0), box(width: d, height: d, radius: 50%, fill: colour(theme.colours.key))),
    txt(theme, item),
  ))
}

// A number in a round badge with an orange ring (`.badge`), on the orange tint or on paper (a tip's).
#let badge(theme, run, ground) = {
  let b = ht(theme, "badgeMm")
  box(width: b, height: b, radius: 50%, fill: ground, stroke: mm(theme.spacingMm.ruleBar) + colour(theme.colours.key), align(center + horizon, txt(theme, run)))
}

// A box to tick (`.cb`); in a line of text, lowered to sit centred on it, as `.opt` centres it.
#let tick(theme, baseline: 0pt) = {
  let b = ht(theme, "tickBoxMm")
  box(width: b, height: b, baseline: baseline, radius: ht(theme, "radiusSmallMm"), stroke: mm(theme.spacingMm.rule) + colour(theme.colours.ink))
}

// The front cover: the orange band, the art edge to edge, then the title and subtitle at the top of the teal and the author at its
// foot, `--cover-safe` from the edges (`.cover`).
#let howto-cover(theme, part) = part-page(theme, part, fill: colour(theme.styles.coverTitle.reversedOn), margin: 0pt, {
  let safe = ht(theme, "coverSafeMm")
  block(width: 100%, height: ht(theme, "coverBandMm"), spacing: 0pt, fill: colour(theme.colours.key))
  howto-picture(theme, part.image)
  v(step(theme, 5))
  pad(x: safe, {
    para(theme, part.title, after: none)
    if part.subtitle != none { v(step(theme, 3)); balanced-block(theme, part.subtitle) }
  })
  v(1fr)
  pad(x: safe, bottom: safe, para(theme, part.author, after: none))
})

// The title page: a short orange bar, the title, the subtitle and the author, centred on the page (`.titlepage`).
#let howto-title-page(theme, part) = part-page(theme, part, {
  set align(center)
  v(1fr)
  block(width: ht(theme, "numeralMm"), height: ht(theme, "calloutBarMm"), spacing: 0pt, fill: colour(theme.colours.key))
  v(step(theme, 5))
  para(theme, part.title, after: none)
  if part.subtitle != none { v(step(theme, 5)); balanced-block(theme, part.subtitle) }
  v(step(theme, 5))
  para(theme, part.author, after: none)
  v(1fr)
})

// The contents: a row a chapter and one for the answer key, each its number in a column of its own, its title and the page it
// starts on, over a dotted line (`.toc .item`).
#let howto-contents(theme, part) = part-page(theme, part, {
  howto-xhead(theme, txt(theme, part.title))
  for entry in part.entries {
    let target = label(entry.target)
    link(target, block(
      width: 100%,
      spacing: 0pt,
      below: step(theme, 3),
      inset: (y: step(theme, 2)),
      stroke: (bottom: (thickness: mm(theme.spacingMm.ruleHair), paint: colour(theme.colours.ink), dash: "dotted")),
      lines({
        box(width: ht(theme, "contentsNumberMm"), if entry.number != none { span(theme, retext(entry.text, entry.number, style: "contentsNumber")) })
        h(step(theme, 2))
        box(width: 1fr, span(theme, entry.text))
        h(step(theme, 2))
        context span(theme, retext(entry.text, str(locate(target).page()), style: "contentsPage"))
      }),
    ))
  }
})

// A step: its number in a badge, then its title, its text and, only when it has a picture, the picture in its frame with the caption
// beside it, at the frame's foot (`.step`, `figure`). A step with no picture has no frame: the next step follows its text.
#let howto-step(theme, s) = grid(
  columns: (ht(theme, "badgeMm"), 1fr),
  column-gutter: step(theme, 3),
  badge(theme, s.number, colour(theme.colours.keyTint)),
  {
    block(width: 100%, spacing: 0pt, below: step(theme, 0), txt(theme, s.title))
    paras(theme, s.paragraphs)
    if s.figure != none {
      v(step(theme, 2))
      grid(
        columns: (mm(s.figure.image.widthMm), 1fr),
        column-gutter: step(theme, 3),
        align: bottom,
        howto-picture(theme, s.figure.image, framed: true),
        txt(theme, s.figure.caption),
      )
    }
  },
)

// A worksheet's items in its outlined box (`.ws`): a label with boxes to tick, a label with a dashed line to write on, a table with
// rows to fill in, a label over a box to draw in.
#let howto-worksheet(theme, e) = block(
  width: 100%,
  spacing: 0pt,
  inset: step(theme, 5),
  radius: radius(theme),
  stroke: mm(theme.spacingMm.rule) + colour(theme.colours.accent),
  {
    let line-h = mm(theme.spacingMm.writeLine)
    let cell-y = step(theme, 1)
    let dashed = (thickness: mm(theme.spacingMm.ruleHair), paint: colour(theme.colours.ink), dash: "dashed")
    let items = e.items.map(item => {
      if item.kind == "choose" {
        // The label, then each option a box and its words (`.opt`): `--sp-4` after the label, `--sp-5` and `--sp-4` between options.
        lines({
          span(theme, item.label)
          for (k, o) in item.options.enumerate() {
            h(if k == 0 { step(theme, 3) } else { step(theme, 4) + step(theme, 3) })
            tick(theme, baseline: 30%)
            h(step(theme, 1))
            span(theme, o)
          }
        })
      } else if item.kind == "write" {
        grid(columns: (auto, 1fr), column-gutter: step(theme, 3), align: bottom, txt(theme, item.label), block(width: 100%, height: line-h, spacing: 0pt, stroke: (bottom: dashed)))
      } else if item.kind == "table" {
        let n = item.columns.len()
        // A row is `--line-h` high: a text cell's line stands on a strut of that height less the cell's inset; a row to fill is empty.
        let strut = box(width: 0pt, height: line-h - 2 * cell-y)
        table(
          columns: (1fr,) * n,
          stroke: mm(theme.spacingMm.ruleHair) + colour(theme.colours.accent),
          inset: (x: step(theme, 2), y: cell-y),
          table.header(..item.columns.map(c => table.cell(fill: colour(theme.colours.accentTint), txt(theme, c)))),
          ..item.rows.flatten().map(c => lines({ strut; span(theme, c) })),
          ..range(item.blankRows * n).map(_ => strut),
        )
      } else if item.kind == "draw" {
        para(theme, item.label, after: 2)
        block(width: 100%, height: ht(theme, "sketchMm"), spacing: 0pt, radius: radius(theme), fill: colour(theme.colours.accentTint), stroke: dashed)
      }
    })
    if e.title != none { items.insert(0, txt(theme, e.title)) }
    for (k, item) in items.enumerate() { block(width: 100%, spacing: 0pt, below: if k + 1 < items.len() { step(theme, 5) } else { 0pt }, item) }
  },
)

// One extra under its heading, labelled with its id, then the line the sample sets under it, then what it holds; kept on one page
// when it fits on one. The checklist's heading is a part heading (`h2`), the others' a page heading (`.xhead`).
#let howto-extra(theme, e) = {
  let heading = lines([#span(theme, e.heading)#metadata(none)#label(e.id)])
  let head = if e.kind == "checklist" { howto-h2(theme, heading, rule: theme.colours.key) } else { howto-xhead(theme, heading) }
  // The line under a page heading is a paragraph of the page's flow, its `--sp-3` and the flow's `--sp-4` under it; the checklist's
  // tick line (`.scale`) has `--sp-2`.
  let note = if e.note != none {
    block(width: 100%, spacing: 0pt, below: if e.kind == "checklist" { step(theme, 1) } else { step(theme, 2) + step(theme, 3) }, sticky: true, txt(theme, e.note))
  }
  let body = if e.kind == "tips" {
    // A tip: a card on the tint, its number in a badge on paper, its title and text (`.tip`).
    kept(theme, step(theme, 5), e.tips.enumerate().map(((k, t)) => block(width: 100%, spacing: 0pt, inset: step(theme, 5), radius: radius(theme), fill: colour(theme.colours.accentTint), grid(
      columns: (ht(theme, "badgeMm"), 1fr),
      column-gutter: step(theme, 3),
      badge(theme, retext(e.heading, str(k + 1), style: "tipNumber"), colour(theme.colours.paper)),
      { if t.heading != none { block(width: 100%, spacing: 0pt, below: step(theme, 1), txt(theme, t.heading)) }; txt(theme, t.text) },
    ))))
  } else if e.kind == "worksheet" {
    howto-worksheet(theme, e)
  } else if e.kind == "mcqs" {
    // A question: its number in a badge, the question, its options in two columns, each letter in a ring (`.mcq`, `.o`).
    let ring = step(theme, 5)
    kept(theme, step(theme, 4), e.questions.map(q => grid(
      columns: (ht(theme, "badgeMm"), 1fr),
      column-gutter: step(theme, 3),
      badge(theme, retext(q.question, str(q.number), style: "quizNumber"), colour(theme.colours.keyTint)),
      {
        block(width: 100%, spacing: 0pt, below: step(theme, 2), txt(theme, q.question))
        grid(columns: (1fr, 1fr), column-gutter: step(theme, 3), row-gutter: step(theme, 1), ..q.options.map(o => grid(
          columns: (ring, 1fr),
          column-gutter: step(theme, 2),
          box(width: ring, height: ring, radius: 50%, stroke: mm(theme.spacingMm.rule) + colour(theme.colours.accent), align(center + horizon, txt(theme, o.label))),
          txt(theme, o.text),
        )))
      },
    )))
  } else if e.kind == "qna" {
    // A question, numbered, over three writing lines (`.qna`, `.lines`).
    kept(theme, step(theme, 3), e.questions.map(q => {
      block(width: 100%, spacing: 0pt, below: step(theme, 1), numbered(theme, q.number, q.question))
      for _ in range(3) { block(width: 100%, height: mm(theme.spacingMm.writeLine), spacing: 0pt, stroke: (bottom: hair(theme))) }
    }))
  } else if e.kind == "checklist" {
    // A row a statement: a box to tick, the statement, a hairline under it (`.crow`).
    for s in e.statements {
      block(width: 100%, spacing: 0pt, breakable: false, inset: (y: step(theme, 2)), stroke: (bottom: hair(theme)), grid(
        columns: (ht(theme, "tickBoxMm"), 1fr),
        column-gutter: step(theme, 3),
        align: horizon,
        tick(theme),
        txt(theme, s),
      ))
    }
  }
  together(theme, 3, { head; note; body })
}

// A title held to `lines` lines of its style (`body` is how it is set): one that needs more is clipped to them and marked as an
// overflow of `ref` (ADR 0003 Decision 5), as the case band marks its own.
#let held(theme, run, lines, ref, body) = layout(size => {
  let s = theme.styles.at(run.style)
  let most = lines * s.sizePt * s.lineHeight * 1pt
  let needed = measure(block(width: size.width, body)).height
  if needed > most + 0.001pt {
    [#metadata((partRef: ref, neededPt: needed.pt(), boxPt: most.pt()))<overflow>]
    block(width: size.width, height: most, clip: true, spacing: 0pt, body)
  } else { body }
})

// A how-to chapter: its band on a new page, the teal bar with its numeral and its title of at most two lines (style-spec); what you
// will achieve in its tinted box beside what you need; the steps; common mistakes in the orange box; how to check it worked in the
// teal outline; then its extras. Each part is kept on one page when it fits on one, each step too, so a part's heading is never
// left at a page's foot.
#let howto-chapter(theme, part) = part-page(theme, part, {
  block(width: 100%, spacing: 0pt, below: step(theme, 3), breakable: false, radius: radius(theme), fill: colour(theme.colours.accent), inset: (x: step(theme, 4), y: step(theme, 2)), grid(
    columns: (ht(theme, "numeralMm"), 1fr),
    column-gutter: step(theme, 4),
    align: horizon,
    align(center, txt(theme, part.numeral)),
    held(theme, part.title, 2, part.partRef, balanced(theme, part.title, id: part.id)),
  ))
  context {
    let gap = ht(theme, "columnGapMm")
    let w = (text-width(theme) - gap) / 2
    let achieve(height) = block(width: 100%, height: height, spacing: 0pt, radius: radius(theme), fill: colour(theme.colours.accentTint), inset: (x: step(theme, 4), y: step(theme, 3)), {
      howto-h2(theme, txt(theme, part.achieve.heading), rule: theme.colours.accent)
      paras(theme, part.achieve.paragraphs)
    })
    let needs = { howto-h2(theme, txt(theme, part.needs.heading), rule: theme.colours.key); dots(theme, part.needs.items) }
    // The two columns are as tall as the taller, as a grid row stretches its boxes (`.cols`).
    let h = calc.max(measure(block(width: w, achieve(auto))).height, measure(block(width: w, needs)).height)
    keep(theme, step(theme, 3), grid(columns: (1fr, 1fr), column-gutter: gap, achieve(h), needs))
  }
  howto-h2(theme, txt(theme, part.steps.heading), rule: theme.colours.key)
  kept(theme, step(theme, 4), part.steps.steps.map(s => howto-step(theme, s)), last: step(theme, 3))
  together(theme, 3, block(width: 100%, spacing: 0pt, radius: (right: radius(theme)), fill: colour(theme.colours.keyTint), inset: (x: step(theme, 4), y: step(theme, 3)), stroke: (left: ht(theme, "calloutBarMm") + colour(theme.colours.key)), {
    howto-h2(theme, txt(theme, part.mistakes.heading))
    dots(theme, part.mistakes.items)
  }))
  together(theme, 3, block(width: 100%, spacing: 0pt, radius: radius(theme), inset: (x: step(theme, 4), y: step(theme, 3)), stroke: mm(theme.spacingMm.ruleBar) + colour(theme.colours.accent), {
    howto-h2(theme, txt(theme, part.check.heading), rule: theme.colours.accent)
    paras(theme, part.check.paragraphs)
  }))
  for e in part.extras { howto-extra(theme, e) }
})

// The answer key: its heading, then each chapter's answers kept together under a tinted bar with its title (`.key`): the quiz's,
// each its letter and its reason, then the model answers, each kind under its small heading, every answer after its number.
#let howto-answer-key(theme, part) = part-page(theme, part, {
  howto-xhead(theme, marked(theme, txt(theme, part.title), 1, part.id))
  let gap = step(theme, 2)
  let answer(n, run) = grid(columns: (ht(theme, "contentsNumberMm"), 1fr), column-gutter: gap, txt(theme, retext(run, str(n) + ".", style: "answerKeyNumber")), txt(theme, run))
  kept(theme, step(theme, 5), part.chapters.map(c => {
    let rows = (block(width: 100%, spacing: 0pt, radius: ht(theme, "radiusSmallMm"), inset: (x: step(theme, 3), y: step(theme, 1)), fill: colour(theme.colours.accentTint), txt(theme, c.title)),)
    let quiz = c.mcqs.filter(m => m.answer != none or m.explanation != none)
    if quiz.len() > 0 {
      rows.push(txt(theme, part.headings.mcqs))
      for m in quiz {
        let words = (m.answer, m.explanation).filter(r => r != none)
        let first = words.first()
        let text = if m.answer == none { first.text } else if m.explanation == none { m.answer.text + "." } else { m.answer.text + ". " + m.explanation.text }
        rows.push(answer(m.number, retext(first, text)))
      }
    }
    if c.qna.len() > 0 {
      rows.push(txt(theme, part.headings.qna))
      for q in c.qna { rows.push(answer(q.number, q.modelAnswer)) }
    }
    for (k, row) in rows.enumerate() { block(width: 100%, spacing: 0pt, below: if k + 1 < rows.len() { gap } else { 0pt }, row) }
  }))
})

// The back cover: the orange band, the title, the description and the author at the top of the teal, `--cover-safe` from the edges
// (`.back`). Its text is one fixed box, the page inside that margin: a description too long for it is clipped and marked.
#let howto-back-cover(theme, part) = part-page(theme, part, fill: colour(theme.styles.backCoverTitle.reversedOn), margin: ht(theme, "coverSafeMm"), {
  fixed-box((kind: "back-cover"), mm(theme.page.heightMm) - 2 * ht(theme, "coverSafeMm"), {
    block(width: ht(theme, "numeralMm"), height: ht(theme, "coverBandMm"), spacing: 0pt, fill: colour(theme.colours.key))
    v(step(theme, 5))
    para(theme, part.title, after: 4)
    for d in part.description { para(theme, d, after: 3) }
    v(step(theme, 2))
    para(theme, part.author, after: none)
  })
})

// ---- A children's picture book (the picture theme's STYLE.md and sample-screen.pdf) ----

// One of the picture book's own lengths, as layout gives them on its page.
#let pb(theme, name) = mm(theme.page.picture.at(name))

// A picture book's pages: the page's margins, mirrored, or `margin` in their place (the covers set none). A part with a folio shows
// its running head in the top band and its page number in the foot band, each the band's height, one line, on the outer side, with
// no rule (`.runhead`, `.folio`): a right-hand page's head names what its part names on odd pages, a left-hand page's the book. A head
// longer than its line is clipped to it; a part's tab marks its title for it (`part-tab`).
#let picture-page(theme, part, body, fill: none, margin: none) = {
  let p = theme.page
  let m = p.margins
  let band = pb(theme, "bandMm")
  let outer(n, content) = block(width: 100%, height: band, spacing: 0pt, clip: true, align((if outer-right(theme, n) { right } else { left }) + top, content))
  page(
    width: mm(p.widthMm),
    height: mm(p.heightMm),
    margin: if margin != none { margin } else { (top: mm(m.topMm), bottom: mm(m.bottomMm), inside: mm(m.innerMm), outside: mm(m.outerMm)) },
    fill: fill,
    header-ascent: mm(m.topMm - p.headFromEdgeMm) - band,
    footer-descent: mm(m.bottomMm - p.folioFromEdgeMm) - band,
    header: if part.folio {
      context {
        let n = here().page()
        outer(n, txt(theme, if calc.odd(n) { part.runningHead.odd } else { part.runningHead.even }))
      }
    },
    footer: if part.folio {
      context {
        let n = here().page()
        let any = part.runningHead.odd
        outer(n, txt(theme, (text: str(n), style: "folio", lang: any.lang, dir: any.dir)))
      }
    },
    body,
  )
}

// A picture in its place, edge to edge, or its place alone on `ground` while it is not given.
#let picture-fill(el, ground) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  block(width: w, height: h, spacing: 0pt, clip: true, fill: ground, if "file" in el { image(el.file, width: w, height: h, fit: "cover") })
}

// A pill on paper (`.byline span`, `.back .author`): the author's name, `--sp-1` above and below it and `--sp-3` at its sides.
#let pill(theme, run) = box(fill: colour(theme.colours.paper), inset: (x: step(theme, 2), y: step(theme, 0)), radius: radius(theme), txt(theme, run))

// The front cover (`.cover`): the sky to the page's edges, the picture across its lower part to the edges (an empty place on the soft
// accent while it is not made), the title centred at the top, the subtitle under it when there is one (feature-05 AC4), and the author
// in a pill at the byline's place, or lower when the title and subtitle need the room.
#let picture-cover(theme, part) = picture-page(theme, part, fill: colour(theme.colours.sky), margin: 0pt, {
  let inset = pb(theme, "coverInsetMm")
  let w = mm(theme.page.widthMm) - 2 * inset
  place(bottom + left, picture-fill(part.image, colour(theme.colours.accentTint)))
  place(top + left, dx: inset, dy: inset, block(width: w, spacing: 0pt, {
    set align(center)
    let words = block(width: w, spacing: 0pt, {
      txt(theme, part.title)
      if part.subtitle != none { block(width: 100%, spacing: 0pt, above: step(theme, 2), txt(theme, part.subtitle)) }
    })
    words
    context block(width: 100%, spacing: 0pt, above: calc.max(pb(theme, "bylineTopMm") - inset - measure(words).height, step(theme, 2)), pill(theme, part.author))
  }))
})

// The title page (`.title-page`): the title, the subtitle and the author, centred on the page.
#let picture-title-page(theme, part) = picture-page(theme, part, {
  set align(center)
  v(1fr)
  txt(theme, part.title)
  if part.subtitle != none { v(step(theme, 2)); txt(theme, part.subtitle) }
  v(step(theme, 4))
  txt(theme, part.author)
  v(1fr)
})

// The contents (`.toc`): a row a part, its number in a column of its own, its title, a dotted leader and the page it starts on; then,
// after a gap, Let's talk and play and the answer key, which have no number.
#let picture-contents(theme, part) = picture-page(theme, part, {
  v(step(theme, 4))
  block(width: 100%, spacing: 0pt, below: step(theme, 3), txt(theme, part.title))
  let dots = (thickness: pb(theme, "dotMm"), paint: colour(theme.colours.ink), dash: "dotted")
  for (k, entry) in part.entries.enumerate() {
    if entry.number == none and (k == 0 or part.entries.at(k - 1).number != none) { v(step(theme, 2)) }
    let target = label(entry.target)
    link(target, block(width: 100%, spacing: 0pt, inset: (y: step(theme, 1)), lines({
      if entry.number != none { box(width: pb(theme, "contentsNumberMm"), span(theme, retext(entry.text, entry.number, style: "contentsNumber"))) }
      span(theme, entry.text)
      h(step(theme, 1))
      box(width: 1fr, move(dy: -step(theme, 0), line(length: 100%, stroke: dots)))
      h(step(theme, 1))
      context span(theme, retext(entry.text, str(locate(target).page()), style: "contentsPage"))
    })))
  }
})

// A part's tab (`.tab`): its title on the soft accent, its lower corners rounded, as wide as its words up to `most`. It is the part's
// heading, labelled for the contents and the bookmarks, held to two lines of its style. A title that needs more is clipped to them,
// and a title whose running head needs more than its one line is clipped there: either is marked, once, as an overflow of the
// title's place (ADR 0003 Decision 5), the tab's numbers when the tab is over, else the head's.
#let part-tab(theme, part, most) = context {
  let pad = step(theme, 2)
  let words = txt(theme, part.tab)
  let w = calc.min(measure(words).width + 0.5pt, most - 2 * pad)
  let r = pb(theme, "tabRadiusMm")
  let s = theme.styles.at(part.tab.style)
  let tab-most = 2 * s.sizePt * s.lineHeight * 1pt
  let tab-needed = measure(block(width: w, words)).height
  let h = theme.styles.at(part.runningHead.odd.style)
  let head-most = h.sizePt * h.lineHeight * 1pt
  let text-width = mm(theme.page.widthMm - theme.page.margins.innerMm - theme.page.margins.outerMm)
  let head-needed = measure(block(width: text-width, txt(theme, part.runningHead.odd))).height
  let over = if tab-needed > tab-most + 0.001pt { (tab-needed, tab-most) } else if head-needed > head-most + 0.001pt { (head-needed, head-most) }
  if over != none { [#metadata((partRef: part.tabRef, neededPt: over.at(0).pt(), boxPt: over.at(1).pt()))<overflow>] }
  block(width: w + 2 * pad, spacing: 0pt, fill: colour(theme.colours.accentTint), inset: (x: pad, y: step(theme, 0)), radius: (bottom-left: r, bottom-right: r),
    align(start, block(width: w, height: calc.min(tab-needed, tab-most), spacing: 0pt, clip: true, marked(theme, words, 1, part.id))))
}

// A story picture in its frame (`.frame`): its corners rounded, its border in the frame colour inside its edge, on the sky while the
// picture is not made yet; the part's tab, on its first page, at the frame's top outer corner, `--sp-3` in from the border.
#let story-frame(theme, el, tab, on-right) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  let b = pb(theme, "frameBorderMm")
  let r = pb(theme, "frameRadiusMm")
  let side = b + step(theme, 2)
  block(width: w, height: h, spacing: 0pt, radius: r, clip: true, fill: colour(theme.colours.sky), {
    if "file" in el { image(el.file, width: w, height: h, fit: "cover") }
    place(top + left, dx: b / 2, dy: b / 2, rect(width: w - b, height: h - b, radius: r - b / 2, stroke: b + colour(theme.colours.accent)))
    if tab != none { place(top + if on-right { right } else { left }, dx: if on-right { -side } else { side }, dy: b, tab(w - 2 * side)) }
  })
}

// A part (feature-05 AC15): a page a content page, each its picture in its frame `--sp-2` below the text block's top, then its sentences
// `--sp-3` under the frame in the fixed text box, which ends at the text block's foot; a text taller than the box is clipped to it and
// marked as an overflow of its page (ADR 0003 Decision 5). Each page is the text block's height, kept whole, so a part takes a page a
// content page whatever its text.
#let picture-story(theme, part) = picture-page(theme, part, {
  for (k, pg) in part.pages.enumerate() {
    block(width: 100%, height: 100%, spacing: 0pt, breakable: false, context {
      v(step(theme, 1))
      story-frame(theme, pg.picture, if k == 0 { most => part-tab(theme, part, most) }, outer-right(theme, here().page()))
      v(step(theme, 2))
      fixed-box(pg.ref, pb(theme, "storyBoxMm"), txt(theme, pg.text))
    })
  }
})

// A number in a small round badge on the soft accent (`.badge.sm`), at the top of its row.
#let small-badge(theme, n, like, style) = box(width: step(theme, 3), height: step(theme, 3), radius: 50%, fill: colour(theme.colours.accentTint),
  align(center + horizon, txt(theme, retext(like, str(n), style: style))))

// A row a badge begins (`.tips li`, `.q`): the badge, `--sp-3`, then what it numbers.
#let badged(theme, badge, body) = grid(columns: (step(theme, 3), 1fr), column-gutter: step(theme, 2), badge, body)

// A ring to mark or fill in (`.blanks i`, `.opt b`), `--sp-4` round, lowered to sit centred on the line it is in; a letter in it, or none.
#let ring(theme, letter: none) = box(width: step(theme, 3), height: step(theme, 3), baseline: 30%, radius: 50%, stroke: mm(theme.spacingMm.rule) + colour(theme.colours.ink), fill: colour(theme.colours.paper),
  if letter != none { align(center + horizon, txt(theme, letter)) })

// A worksheet on its card (`.worksheet`): a white box to draw in when an item asks for a drawing (`.wk`), beside its items, numbered:
// a label alone (drawn in the box), a label with a ring to write in, a label with its options each after a ring, a table to fill in.
#let picture-worksheet(theme, e) = {
  let drawn = e.items.any(item => item.kind == "draw")
  let items = e.items.map(item => {
    if item.kind == "write" { lines({ span(theme, item.label); h(step(theme, 0)); ring(theme) }) }
    else if item.kind == "choose" {
      lines({
        span(theme, item.label)
        for o in item.options { h(step(theme, 2)); ring(theme); h(step(theme, 0)); span(theme, o) }
      })
    } else if item.kind == "table" {
      let n = item.columns.len()
      table(
        columns: (1fr,) * n,
        stroke: mm(theme.spacingMm.rule) + colour(theme.colours.ink),
        inset: step(theme, 0),
        table.header(..item.columns.map(c => txt(theme, c))),
        ..item.rows.flatten().map(c => txt(theme, c)),
        ..range(item.blankRows * n).map(_ => block(height: step(theme, 3))),
      )
    } else { txt(theme, item.label) }
  })
  let list = for (k, item) in items.enumerate() {
    block(width: 100%, spacing: 0pt, below: step(theme, 1), grid(columns: (step(theme, 2), 1fr), txt(theme, retext(e.items.at(k).at("label", default: e.heading), str(k + 1) + ".", style: "fieldLabel")), item))
  }
  block(width: 100%, spacing: 0pt, fill: colour(theme.colours.keyTint), radius: radius(theme), inset: (x: step(theme, 3), y: step(theme, 2)), if drawn {
    grid(columns: (pb(theme, "sketchWidthMm"), 1fr), column-gutter: step(theme, 3),
      block(width: 100%, height: pb(theme, "sketchHeightMm"), spacing: 0pt, radius: pb(theme, "radiusSmallMm"), fill: colour(theme.colours.paper)), pad(left: step(theme, 2), list))
  } else { pad(left: step(theme, 2), list) })
}

// One extra under its heading (`.sec h3`), labelled with its id, the line the sample sets under it when it has one (`.lead`), then what
// it holds; `--sp-3` above it, none when it opens a page (`.sec.top`). An extra that fits on a page is kept on one; a longer one flows on,
// each tip and question kept whole.
#let picture-extra(theme, e, top: false) = {
  let head = block(width: 100%, spacing: 0pt, below: step(theme, 1), sticky: true, lines([#span(theme, e.heading)#metadata(none)#label(e.id)]))
  let lead = if e.lead != none { block(width: 100%, spacing: 0pt, below: step(theme, 2), sticky: true, txt(theme, e.lead)) }
  let badge(n, like) = small-badge(theme, n, like, if e.kind == "tips" { "tipNumber" } else { "quizNumber" })
  let body = if e.kind == "tips" {
    kept(theme, step(theme, 1), e.tips.enumerate().map(((k, t)) => badged(theme, badge(k + 1, t.text), {
      if t.heading != none { txt(theme, t.heading) }
      txt(theme, t.text)
    })))
  } else if e.kind == "worksheet" {
    picture-worksheet(theme, e)
  } else if e.kind == "mcqs" {
    kept(theme, step(theme, 2), e.questions.map(q => badged(theme, badge(q.number, q.question), {
      txt(theme, q.question)
      block(width: 100%, spacing: 0pt, above: step(theme, 0), lines(for (k, o) in q.options.enumerate() {
        if k > 0 { h(step(theme, 2)) }
        box({ ring(theme, letter: o.label); h(step(theme, 0)); span(theme, o.text) })
      }))
    })))
  } else if e.kind == "qna" {
    kept(theme, step(theme, 2), e.questions.map(q => badged(theme, badge(q.number, q.question), {
      txt(theme, q.question)
      v(step(theme, 1))
      for _ in range(2) { block(width: 100%, height: step(theme, 3), spacing: 0pt, stroke: (bottom: mm(theme.spacingMm.rule) + colour(theme.colours.ink))) }
    })))
  }
  block(width: 100%, spacing: 0pt, above: if top { 0pt } else { step(theme, 2) }, together(theme, 0, { head; lead; body }))
}

// "Let's talk and play" (`.extra`): its heading, labelled for the contents and the bookmarks, the line under it, then each extra
// ordered: the tips and the worksheet after the line, the quiz and the questions each from a new page, as the sample sets them (pages
// 21 to 23), unless one is the first.
#let picture-lets-talk(theme, part) = picture-page(theme, part, {
  block(width: 100%, spacing: 0pt, marked(theme, txt(theme, part.title), 1, part.id))
  block(width: 100%, spacing: 0pt, above: step(theme, 1), txt(theme, part.lead))
  for (k, e) in part.extras.enumerate() {
    let opens = k > 0 and e.kind in ("mcqs", "qna")
    if opens { pagebreak(weak: true) }
    picture-extra(theme, e, top: opens)
  }
})

// The answer key (`.key`): its heading, then each group under its title (`.keyh`): the quiz's heading over its letters in a row, or
// each letter with its reason when the answers carry one, then each question, numbered, over its model answer (`dt`, `dd`).
#let picture-answer-key(theme, part) = picture-page(theme, part, {
  block(width: 100%, spacing: 0pt, marked(theme, txt(theme, part.title), 1, part.id))
  let dt(run) = block(width: 100%, spacing: 0pt, above: step(theme, 1), sticky: true, txt(theme, run))
  for c in part.chapters {
    block(width: 100%, spacing: 0pt, above: step(theme, 3), below: step(theme, 1), sticky: true, txt(theme, c.title))
    let quiz = c.mcqs.filter(m => m.answer != none or m.explanation != none)
    if quiz.len() > 0 {
      dt(part.headings.mcqs)
      let answer(m) = {
        let first = (m.answer, m.explanation).filter(r => r != none).first()
        let words = if m.answer == none { first.text } else if m.explanation == none { m.answer.text } else { m.answer.text + ". " + m.explanation.text }
        retext(first, str(m.number) + ". " + words)
      }
      if quiz.all(m => m.explanation == none) {
        block(width: 100%, spacing: 0pt, lines(for (k, m) in quiz.enumerate() { if k > 0 { h(step(theme, 2)) }; span(theme, answer(m)) }))
      } else { for m in quiz { block(width: 100%, spacing: 0pt, txt(theme, answer(m))) } }
    }
    for q in c.qna {
      dt(retext(q.question, str(q.number) + ". " + q.question.text))
      block(width: 100%, spacing: 0pt, txt(theme, q.modelAnswer))
    }
  }
})

// The back cover (`.back`): the sky to the edges, a cream card `--m-cover` from the top and sides with the title centred over the
// description, and the author in a pill at the foot's left; the lower right is left clear for the barcode (D1). The card is as tall as
// its text, down to the barcode area's top or `--sp-3` above the author, whichever is higher: a description too long for that is clipped
// to it and marked (ADR 0003 Decision 5).
#let picture-back-cover(theme, part) = picture-page(theme, part, fill: colour(theme.colours.sky), margin: 0pt, {
  let inset = pb(theme, "coverInsetMm")
  let w = mm(theme.page.widthMm) - 2 * inset
  let page-h = mm(theme.page.heightMm)
  let pad = (x: step(theme, 4), y: step(theme, 3))
  let author = pill(theme, part.author)
  let words = {
    block(width: 100%, spacing: 0pt, below: step(theme, 2), align(center, txt(theme, part.title)))
    for d in part.description { para(theme, d, after: 1) }
  }
  context {
    let foot = calc.min(page-h - pb(theme, "barcodeInsetMm") - pb(theme, "barcodeHeightMm"), page-h - inset - measure(author).height - step(theme, 2))
    let most = foot - inset - 2 * pad.y
    let needed = measure(block(width: w - 2 * pad.x, words)).height
    place(top + left, dx: inset, dy: inset, block(width: w, spacing: 0pt, fill: colour(theme.colours.keyTint), radius: pb(theme, "frameRadiusMm"), inset: pad, {
      if needed > most + 0.001pt { [#metadata((partRef: (kind: "back-cover"), neededPt: needed.pt(), boxPt: most.pt()))<overflow>] }
      block(width: 100%, height: calc.min(needed, most), spacing: 0pt, clip: true, words)
    }))
  }
  place(bottom + left, dx: inset, dy: -inset, author)
})

// A part every type has, drawn in the how-to sample's arrangement on a how-to's page (it carries the how-to's lengths), in the picture
// sample's on a picture book's page (it carries the picture book's), else as the other types draw it.
#let by-type(shared, how-to, picture) = (theme, part) => if "howTo" in theme.page { how-to(theme, part) } else if "picture" in theme.page { picture(theme, part) } else { shared(theme, part) }

// Each part kind's drawing. A how-to's and a picture book's copyright and disclaimer pages are every type's.
#let draw = (
  "cover": by-type(cover, howto-cover, picture-cover),
  "title-page": by-type(title-page, howto-title-page, picture-title-page),
  "copyright": copyright,
  "disclaimer": disclaimer,
  "contents": by-type(contents, howto-contents, picture-contents),
  "chapter": chapter,
  "case-chapter": case-chapter,
  "howto-chapter": howto-chapter,
  "story-part": picture-story,
  "lets-talk-and-play": picture-lets-talk,
  "answer-key": by-type(answer-key, howto-answer-key, picture-answer-key),
  "back-cover": by-type(back-cover, howto-back-cover, picture-back-cover),
)

// The document's title, for its metadata: the title on the cover.
#let title-of(input) = input.parts.find(p => p.kind == "cover").title.text

// The book: each part on pages of its own, in book order (feature-05 AC3). The root face is the theme's body face.
// Each part is drawn with the theme alone, never with the whole input: Typst memoizes every call of a function on its
// arguments, so a whole input given to each call made the render grow with the square of the pages (p4-render-speed-theme-dict).
#let book(input) = {
  let theme = (page: input.page, styles: input.styles, colours: input.colours, spacingMm: input.spacingMm, language: input.language)
  set text(font: theme.styles.body.family, size: theme.styles.body.sizePt * 1pt, fill: colour(theme.colours.ink))
  show heading: it => it.body
  for part in input.parts {
    (draw.at(part.kind))(theme, part)
  }
}
