// The element library: draws a composed Course book (layout's RenderInput, read as JSON) as the screen PDF.
// Every value comes from the input: sizes, faces, weights, colours and lengths are the theme's as layout resolved them;
// the book's language and binding side are set by the main file before this library is read (ADR 0003 Decision 6).
// Text is set as strings from the JSON, never parsed as markup.

#let mm(x) = x * 1mm
#let colour(c) = rgb(c.rgb)
#let step(input, i) = mm(input.spacingMm.steps.at(i))
#let hair(input) = mm(input.spacingMm.ruleHair) + colour(input.colours.rule)

// One run of text in its style. The line box is exactly 1em tall, so the leading gives the style's line height.
#let txt(input, run) = {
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
  set par(leading: (s.lineHeight - 1) * 1em, spacing: (s.lineHeight - 1) * 1em, justify: false)
  run.text
}

// A run with other text in place of its own, in the run's style, language and direction.
#let retext(run, text) = (text: text, style: run.style, lang: run.lang, dir: run.dir)

// A paragraph: a run as a block, with the theme's step `after` below it.
#let para(input, run, after: 1) = block(width: 100%, spacing: 0pt, below: step(input, after), txt(input, run))

// A heading that is also a bookmark (the screen PDF keeps bookmarks, ADR 0003 Decision 4), labelled for the contents to link to.
#let marked(input, run, level, id) = [#heading(level: level, outlined: false, bookmarked: true, txt(input, run))#label(id)]

// A picture in its frame, or the frame alone when the picture is not given yet.
#let picture(input, el) = {
  let w = mm(el.widthMm)
  let h = mm(el.heightMm)
  if "file" in el { image(el.file, width: w, height: h, fit: "cover") } else { rect(width: w, height: h, stroke: hair(input), fill: none) }
}

// A fixed box: its text is clipped to the box, and an overflow is marked for the adapter to read (ADR 0003 Decision 5).
#let fixed-box(ref, height, body) = layout(size => {
  let needed = measure(block(width: size.width, body)).height
  block(width: size.width, height: height, clip: true, {
    if needed > height { [#metadata((partRef: ref, neededPt: needed.pt(), boxPt: height.pt()))<overflow>] }
    body
  })
})

// Lines to write on, each the theme's write-line high.
#let write-lines(input, n) = for _ in range(n) {
  block(width: 100%, height: mm(input.spacingMm.writeLine), spacing: 0pt, align(bottom, line(length: 100%, stroke: hair(input))))
}

#let tick-box(input) = box(width: 3.5mm, height: 3.5mm, stroke: hair(input))

// A line to tick: a box, then its cells side by side.
#let tick-line(input, ..cells) = block(spacing: 0pt, below: step(input, 1), grid(
  columns: (auto,) * cells.pos().len() + (1fr,),
  column-gutter: step(input, 1),
  align: horizon,
  tick-box(input), ..cells.pos(),
))

// A part's pages. A part with a folio shows its running head (not on its first page) and the page number, both on the outer side.
#let part-page(input, part, body, fill: none) = {
  let p = input.page
  let m = p.margins
  let head = input.styles.runningHead
  let line-box = head.sizePt * head.lineHeight * 1pt
  let outer(odd, content) = align(if odd { end } else { start }, content)
  page(
    width: mm(p.widthMm),
    height: mm(p.heightMm),
    margin: (top: mm(m.topMm), bottom: mm(m.bottomMm), inside: mm(m.innerMm), outside: mm(m.outerMm)),
    fill: fill,
    header-ascent: mm(m.topMm - p.headFromEdgeMm) - line-box,
    footer-descent: mm(m.bottomMm - p.headFromEdgeMm) - line-box,
    header: if part.folio {
      context {
        let n = here().page()
        if n != locate(label(part.id)).page() {
          outer(calc.odd(n), txt(input, if calc.odd(n) { part.runningHead.odd } else { part.runningHead.even }))
        }
      }
    },
    footer: if part.folio {
      context {
        let n = here().page()
        outer(calc.odd(n), txt(input, (text: str(n), style: "folio", lang: part.runningHead.odd.lang, dir: part.runningHead.odd.dir)))
      }
    },
    body,
  )
}

#let cover(input, part) = part-page(input, part, fill: colour(input.styles.coverTitle.reversedOn), {
  align(center, picture(input, part.image))
  v(step(input, 5))
  para(input, part.title, after: 3)
  if part.subtitle != none { para(input, part.subtitle, after: 3) }
  v(1fr)
  para(input, part.author, after: 0)
})

#let title-page(input, part) = part-page(input, part, {
  v(step(input, 6))
  para(input, part.title, after: 4)
  if part.subtitle != none { para(input, part.subtitle, after: 4) }
  v(1fr)
  para(input, part.author, after: 0)
})

#let copyright(input, part) = part-page(input, part, {
  v(1fr)
  para(input, part.title, after: 1)
  para(input, part.line, after: 0)
})

#let contents(input, part) = part-page(input, part, {
  para(input, part.title, after: 5)
  for entry in part.entries {
    let section = entry.level == "section"
    let number = if entry.number != none { entry.number + "  " } else { "" }
    let target = label(entry.target)
    block(width: 100%, spacing: 0pt, below: step(input, if section { 0 } else { 1 }), pad(left: if section { step(input, 4) } else { 0pt }, link(target, grid(
      columns: (1fr, auto),
      column-gutter: step(input, 2),
      txt(input, retext(entry.text, number + entry.text.text)),
      context txt(input, retext(entry.text, str(locate(target).page()))),
    ))))
  }
})

#let callout(input, c) = block(
  width: 100%,
  inset: step(input, 2),
  radius: mm(input.spacingMm.radius),
  fill: colour(if c.variant == "tip" { input.colours.accentTint } else { input.colours.keyTint }),
  below: step(input, 2),
  { para(input, c.label, after: 0); txt(input, c.text) },
)

// A section: its text in the main column, its callouts beside it in the side column.
#let section(input, s) = {
  let cols = input.page.columns
  grid(
    columns: (mm(cols.mainMm), mm(cols.sideMm)),
    column-gutter: mm(cols.gapMm),
    {
      block(width: 100%, spacing: 0pt, above: step(input, 4), below: step(input, 2), marked(input, retext(s.heading, s.number + "  " + s.heading.text), 2, s.id))
      for p in s.paragraphs { para(input, p, after: 2) }
      if s.figure != none {
        block(width: 100%, spacing: 0pt, below: step(input, 3), {
          picture(input, s.figure.image)
          v(step(input, 0))
          txt(input, s.figure.caption)
        })
      }
    },
    { v(step(input, 4)); for c in s.callouts { callout(input, c) } },
  )
}

#let numbered(input, n, run) = txt(input, retext(run, str(n) + ". " + run.text))

// A group that is never split across pages: a question with its options or its lines, a label with what answers it.
#let together(input, after, body) = block(width: 100%, breakable: false, spacing: 0pt, below: step(input, after), body)

// A table kept whole when it fits on a page; a longer one repeats its header row on every page it runs onto, so no row is
// shown without its column names.
#let headed-table(input, columns, header, ..rest) = context {
  let p = input.page
  let m = p.margins
  let t = table(
    columns: columns,
    stroke: hair(input),
    inset: step(input, 1),
    ..rest.named(),
    table.header(..header.map(c => table.cell(fill: colour(input.colours.accentTint), txt(input, c)))),
    ..rest.pos(),
  )
  let fits = measure(t, width: mm(p.widthMm - m.innerMm - m.outerMm)).height <= mm(p.heightMm - m.topMm - m.bottomMm)
  block(width: 100%, breakable: not fits, spacing: 0pt, t)
}

#let extra(input, e) = {
  // The heading stays with what follows it.
  block(width: 100%, spacing: 0pt, sticky: true, above: step(input, 5), below: step(input, 3), txt(input, e.heading))
  if e.kind == "tips" {
    for tip in e.tips {
      together(input, 2, {
        if tip.heading != none { para(input, tip.heading, after: 0) }
        txt(input, tip.text)
      })
    }
  } else if e.kind == "worksheet" {
    if e.title != none { para(input, e.title, after: 2) }
    if e.instructions != none { para(input, e.instructions, after: 3) }
    for item in e.items {
      if item.kind == "write" {
        together(input, 3, { para(input, item.label, after: 0); write-lines(input, 3) })
      } else if item.kind == "choose" {
        together(input, 3, { para(input, item.label, after: 1); for o in item.options { tick-line(input, txt(input, o)) } })
      } else if item.kind == "table" {
        headed-table(
          input,
          item.columns.len(),
          item.columns,
          ..item.rows.flatten().map(c => txt(input, c)),
          ..range(item.blankRows * item.columns.len()).map(_ => block(height: mm(input.spacingMm.writeLine))),
        )
        v(step(input, 3))
      } else if item.kind == "draw" {
        together(input, 3, {
          para(input, item.label, after: 1)
          rect(width: 100%, height: 60mm, stroke: hair(input), radius: mm(input.spacingMm.radius))
        })
      }
    }
  } else if e.kind == "mcqs" {
    for q in e.questions {
      together(input, 3, {
        block(spacing: 0pt, below: step(input, 1), numbered(input, q.number, q.question))
        for o in q.options { pad(left: step(input, 3), tick-line(input, txt(input, o.label), txt(input, o.text))) }
      })
    }
  } else if e.kind == "qna" {
    for q in e.questions {
      together(input, 3, { numbered(input, q.number, q.question); write-lines(input, 3) })
    }
  } else if e.kind == "checklist" {
    headed-table(
      input,
      (1fr, auto, auto, auto),
      e.columns,
      align: (start, center, center, center),
      ..e.statements.map(s => (txt(input, s), tick-box(input), tick-box(input), tick-box(input))).flatten(),
    )
  }
}

#let chapter(input, part) = part-page(input, part, {
  para(input, part.numeral, after: 1)
  para(input, part.kicker, after: 0)
  block(width: 100%, spacing: 0pt, below: step(input, 3), marked(input, part.title, 1, part.id))
  if part.intro != none { para(input, part.intro, after: 4) }
  picture(input, part.image)
  v(step(input, 4))
  for s in part.sections { section(input, s) }
  block(width: 100%, above: step(input, 5), inset: step(input, 3), radius: mm(input.spacingMm.radius), fill: colour(input.colours.accentTint), {
    para(input, part.summary.label, after: 1)
    for p in part.summary.paragraphs { para(input, p, after: 1) }
  })
  for e in part.extras { extra(input, e) }
})

#let answer-key(input, part) = part-page(input, part, {
  block(width: 100%, spacing: 0pt, below: step(input, 4), marked(input, part.title, 1, part.id))
  for c in part.chapters {
    block(spacing: 0pt, sticky: true, above: step(input, 4), below: step(input, 2), txt(input, c.title))
    for m in c.mcqs {
      let style = if m.answer != none { m.answer } else { m.explanation }
      if style != none {
        let answer = if m.answer != none { m.answer.text + " " } else { "" }
        let explanation = if m.explanation != none { m.explanation.text } else { "" }
        para(input, retext(style, str(m.number) + ". " + answer + explanation), after: 1)
      }
    }
    for q in c.qna { para(input, retext(q.modelAnswer, str(q.number) + ". " + q.modelAnswer.text), after: 1) }
  }
})

// The back cover's text is one fixed box, the page's text area: a description too long for it is clipped and marked.
#let back-cover(input, part) = part-page(input, part, fill: colour(input.styles.backCoverTitle.reversedOn), {
  let m = input.page.margins
  fixed-box((kind: "back-cover"), mm(input.page.heightMm - m.topMm - m.bottomMm), {
    para(input, part.title, after: 4)
    for d in part.description { para(input, d, after: 2) }
    v(step(input, 4))
    para(input, part.author, after: 0)
  })
})

#let draw = (
  "cover": cover,
  "title-page": title-page,
  "copyright": copyright,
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
