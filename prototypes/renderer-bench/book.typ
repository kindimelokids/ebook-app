// The bench book in Typst: the Course / workbook theme ported from theme.css, reading the same
// book.json and images as the HTML. Copied into WORK by bench.py and compiled there:
//   typst compile book.typ out.pdf                 (screen book, A4)
//   typst compile --input print=1 book.typ out.pdf (front, chapters 1, 18, 22; A4 + 3.175 mm bleed)
// What differs from the HTML port is listed in the README (section "How each port differs").

#let book = json("book.json")
#let print = sys.inputs.at("print", default: "0") == "1"
#let chs = if print { book.chapters.filter(c => c.n in (1, 18, 22)) } else { book.chapters }

// tokens (course-workbook/tokens.md)
#let ink = black
#let paper = white
#let accent = rgb("#0B5C63")
#let accent-tint = rgb("#E2F0F0")
#let key = rgb("#F4B740")
#let key-tint = rgb("#FDF1D8")
#let write-c = rgb("#EBEBEB")
#let rule-c = rgb("#7A7A7A")
#let (s1, s2, s3, s4, s5, s6, s7) = (1.5mm, 3mm, 4.5mm, 6mm, 9mm, 12mm, 18mm)
#let hair = 0.25mm
#let rule-w = 0.5mm
#let bar = 1.5mm
#let radius = 2mm
#let w-line = 8mm

// per-language fonts and leading (theme, hindi.css, Urdu sample tokens; see gen_html.py)
#let fonts = (
  en: (body: ("Charter", "Iowan Old Style", "Georgia"), head: ("Avenir Next", "Helvetica Neue", "Helvetica")),
  hi: (body: ("Devanagari Sangam MN", "Kohinoor Devanagari", "Charter"), head: ("Kohinoor Devanagari", "Devanagari Sangam MN", "Avenir Next")),
  ur: (body: ("Charter", "Noto Nastaliq Urdu"), head: ("Avenir Next", "Noto Nastaliq Urdu")),
)
#let lh = (en: (body: 1.4, tight: 1.2), hi: (body: 1.4, tight: 1.2), ur: (body: 2.3, tight: 2.1))
#let body-size = (en: 11pt, hi: 11pt, ur: 13pt)

// CSS line-height L: every line box is L em tall, the half-leading (L - 1)/2 em above and below
// (a 1 em box from 0.8 em above the baseline to 0.2 em below it), so a single line gets it too
#let lines(l, body) = {
  set text(top-edge: (0.8 + (l - 1) / 2) * 1em, bottom-edge: -(0.2 + (l - 1) / 2) * 1em)
  set par(leading: 0pt, spacing: s2)
  body
}

#let F = state("lang", "en")
#let head-font(lang) = fonts.at(lang).head
#let htext(lang, ..args, body) = text(font: head-font(lang), ..args, body)

// image frame: the art fills it, cropped from the centre (object-fit: cover)
#let frame(path, w, h) = box(clip: true, radius: radius, width: w, height: h,
  image(path, width: 100%, height: 100%, fit: "cover"))

#let page-head(p) = context {
  let here-p = here().page()
  let chaps = query(<chap>).filter(m => m.location().page() <= here-p)
  let keys = query(<keystart>).filter(m => m.location().page() <= here-p)
  if chaps.len() == 0 { return }
  let in-key = keys.len() > 0
  let odd = calc.odd(here-p)
  let (txt, lang) = if not odd { (book.title, "en") } else if in-key { (book.labels.key, "en") } else {
    let m = chaps.last().value
    (m.running, m.lang)
  }
  set text(lang: lang)
  block(width: 100%, inset: (bottom: s1), stroke: (bottom: hair + ink),
    align(if odd { right } else { left }, htext(lang, size: 9pt, top-edge: "cap-height", bottom-edge: "baseline", txt)))
}

#let page-foot = context {
  let p = here().page()
  if query(<chap>).filter(m => m.location().page() <= p).len() == 0 { return }
  align(if calc.odd(p) { right } else { left },
    text(font: fonts.en.head, size: 9pt, weight: 700, str(counter(page).get().first())))
}

#set page(paper: "a4", binding: left,
  margin: (top: 22mm, bottom: 24mm, inside: 20mm, outside: 15mm),
  bleed: if print { 3.175mm } else { 0mm },
  header: page-head(0), header-ascent: 5mm, footer: page-foot, footer-descent: 8mm)
#set text(font: fonts.en.body, size: 11pt, fill: ink, hyphenate: false)
#show: lines.with(1.4)

#let h1(lang, body) = lines(lh.at(lang).tight, htext(lang, size: 30pt, weight: 800, fill: accent, body))
#let h2(lang, body) = block(width: 100%, inset: (bottom: s1), stroke: (bottom: bar + accent), below: s3,
  lines(lh.at(lang).tight, htext(lang, size: 17pt, weight: 800, body)))
#let h3(lang, num, body) = block(below: s2, lines(lh.at(lang).tight, htext(lang, size: 14pt, weight: 800, {
  box(fill: accent-tint, stroke: (bottom: bar + accent), inset: (x: s1, y: 0.6mm), outset: (y: 0.6mm), {
    box(width: s6 - 2 * s1, text(dir: ltr, num))
  })
  h(s2)
  body
})))

#let callout(lang, sd) = if sd != none {
  let isk = sd.kind == "key"
  block(width: 100%, fill: if isk { key-tint } else { accent-tint },
    stroke: (left: bar + if isk { key } else { accent }), radius: (right: radius),
    inset: (x: s3, y: s2), below: s3, breakable: false,
    lines(lh.at(lang).body, htext(lang, size: 10pt, {
      block(below: s1, text(weight: 800, sd.lab))
      sd.text
    })))
}

// main column 118 mm and side column 50 mm, 7 mm apart; under dir rtl the grid starts at the right
#let sec(lang, main, side: none, below: s5) = block(below: below,
  grid(columns: (118mm, 50mm), column-gutter: 7mm, main, callout(lang, side)))

#let opener(c, lang) = {
  grid(columns: (auto, 1fr), column-gutter: s5, align: bottom,
    lines(1, htext(lang, size: 96pt, weight: 800, fill: accent, text(dir: ltr, str(c.n)))),
    {
      lines(lh.at(lang).tight, htext(lang, size: 14pt, weight: 800, c.kicker))
      h1(lang, c.title)
    })
  v(s4, weak: true)
  lines(lh.at(lang).body, text(size: 12.5pt, c.lead))
  v(s5)
  frame(c.opener_img, 175mm, 105mm)
  v(s5)
  let (sz, l) = if lang == "ur" { (10pt, 2.1) } else { (11pt, lh.at(lang).body) }
  lines(l, htext(lang, size: sz, {
    for (a, b) in c.inthis {
      block(width: 100%, inset: (y: if lang == "ur" { 0.5mm } else { s1 }), stroke: (bottom: hair + rule-c), above: 0pt, below: 0pt,
        { box(width: s6, text(weight: 700, dir: ltr, a)); b })
    }
  }))
}

#let field-area(hgt) = block(width: 100%, height: hgt, fill: write-c, radius: radius, stroke: (bottom: rule-w + rule-c))

#let chapter(c) = {
  let lang = c.lang
  pagebreak(weak: true)
  set text(lang: lang, font: fonts.at(lang).body, size: body-size.at(lang))
  show: lines.with(lh.at(lang).body)
  let cap-style = if lang == "en" { "italic" } else { "normal" }
  [#metadata((n: c.n, running: c.running, lang: lang)) <chap>]
  opener(c, lang)
  pagebreak()
  for s in c.sections {
    sec(lang, side: s.side, {
      h3(lang, s.num, s.title)
      for p in s.paras { par(p) }
      if s.img != none {
        v(s2, weak: true)
        block(breakable: false, {
          frame(s.img, 118mm, 56mm)
          v(s1)
          lines(lh.at(lang).tight, htext(lang, size: 9pt, style: cap-style, s.cap))
        })
      }
    })
  }
  sec(lang, block(width: 100%, fill: accent-tint, stroke: (top: bar + accent), radius: (bottom: radius),
    inset: (x: s4, y: s3), breakable: false, {
      block(below: s1, htext(lang, size: 14pt, weight: 800, c.summary.lab))
      c.summary.text
    }))
  // tips
  sec(lang, side: c.tips.side, block(breakable: false, {
    h2(lang, c.tips.h)
    for (i, t) in c.tips.items.enumerate() {
      block(below: s3, grid(columns: (s6, 1fr),
        circle(radius: s5 / 2, fill: key, inset: 0pt, align(center + horizon,
          htext(lang, weight: 800, size: 11pt, top-edge: "cap-height", bottom-edge: "baseline", text(dir: ltr, str(i + 1))))),
        t))
    }
  }))
  // worksheet
  let w = c.worksheet
  sec(lang, side: w.side, block(breakable: false, {
    h2(lang, w.h)
    for f in w.fields {
      block(below: s2, { block(below: s1, htext(lang, size: 10pt, weight: 700, f)); field-area(w-line) })
    }
    htext(lang, size: 10pt, table(columns: (s7, 1fr), stroke: hair + ink, inset: (x: s2, y: s1),
      fill: (x, y) => if y == 0 { accent-tint } else if x == 1 { write-c },
      table.header(text(weight: 800, w.thead.at(0)), text(weight: 800, w.thead.at(1))),
      ..w.rows.map(r => (r, [])).flatten()))
  }))
  // quiz
  let q = c.quiz
  sec(lang, side: q.side, block(breakable: false, {
    h2(lang, q.h)
    for (i, x) in q.qs.enumerate() {
      block(below: s2, breakable: false, {
        grid(columns: (s4, 1fr), column-gutter: s2, htext(lang, weight: 700, text(dir: ltr, str(i + 1) + ".")), strong(x.q))
        pad(left: s6, lines(lh.at(lang).tight, htext(lang, size: 10pt,
          grid(columns: (1fr, 1fr), column-gutter: s3, row-gutter: s1,
            ..x.opts.map(o => { box(width: s4, strong(o.at(0) + ".")); o.at(1) })))))
      })
    }
  }))
  // questions and answers
  let a = c.qna
  sec(lang, side: a.side, block(breakable: false, {
    h2(lang, a.h)
    for (i, x) in a.qs.enumerate() {
      block(below: s3, { block(below: s1, strong(str(i + 1) + ". " + x)); field-area(3 * w-line) })
    }
  }))
  // self check
  let k = c.check
  sec(lang, side: k.side, below: 0pt, block(breakable: false, {
    h2(lang, k.h)
    htext(lang, size: 10pt, table(columns: (1fr, s7, s7, s7), stroke: hair + ink, inset: (x: s2, y: s1),
      align: (x, y) => if x == 0 { start } else { center },
      fill: (x, y) => if y == 0 { accent-tint },
      table.header(..k.thead.map(t => text(weight: 800, t))),
      ..k.rows.map(r => (r, ..range(3).map(_ => box(width: s3, height: s3, stroke: rule-w + ink, radius: s1)))).flatten()))
  }))
}

// ---- front matter
#page(margin: s7, header: none, footer: none, fill: accent, {
  set text(fill: paper, font: fonts.en.head)
  box(width: s7, height: bar, fill: key)
  v(s5)
  lines(1.2, text(size: 44pt, weight: 800, book.title))
  v(s4)
  lines(1.2, text(size: 17pt, book.subtitle))
  v(s7)
  align(center, block(fill: paper, radius: radius, frame(book.cover_img, 160mm, 120mm)))
  v(1fr)
  block(width: 100%, stroke: (top: rule-w + key), inset: (top: s3), text(size: 17pt, weight: 700, book.author))
})
#page(header: none, footer: none, {
  v(3 * s7)
  box(width: s7, height: bar, fill: accent)
  v(s5)
  h1("en", book.title)
  v(s4)
  text(font: fonts.en.head, size: 17pt, book.subtitle)
  v(3 * s7)
  text(font: fonts.en.head, size: 12.5pt, weight: 700, book.author)
})
#page(header: none, footer: none, {
  v(1fr)
  htext("en", size: 10pt, for p in book.copyright { par(p) })
})
// contents, with page numbers read from the chapters' metadata
#{
  h2("en", book.labels.contents)
  v(s5 - s3)
  for c in chs {
    block(above: s5, below: 0pt, htext(c.lang, size: 14pt, weight: 800, {
      set text(lang: c.lang)
      grid(columns: (auto, 1fr, auto), column-gutter: s2, align: bottom,
        { text(dir: ltr, str(c.n)); h(2 * 0.25em); c.title },
        box(width: 100%, line(length: 100%, stroke: (thickness: hair, dash: "dotted"))),
        text(dir: ltr, context str(query(<chap>).filter(m => m.value.n == c.n).first().location().page())))
    }))
  }
  block(above: s7, htext("en", size: 14pt, weight: 800, grid(columns: (auto, 1fr, auto), column-gutter: s2, align: bottom,
    book.labels.key, box(width: 100%, line(length: 100%, stroke: (thickness: hair, dash: "dotted"))),
    context str(query(<keystart>).first().location().page()))))
}

#for c in chs { chapter(c) }

// ---- answer key
#pagebreak(weak: true)
#[#metadata("key") <keystart>]
#h2("en", book.labels.key)
#htext("en", size: 10pt, book.labels.key_note)
#v(s4)
#htext("en", size: 10pt, columns(2, gutter: s5, {
  for (i, k) in book.key.enumerate() {
    if chs.any(c => c.n == i + 1) {
      set text(lang: k.lang, font: head-font(k.lang))
      show: lines.with(lh.at(k.lang).body)
      block(breakable: false, below: s4, {
        block(width: 100%, stroke: (bottom: hair + ink), inset: (bottom: s1), below: s2, text(size: 11pt, weight: 800, k.title))
        block(below: s2, k.marks.map(m => box(fill: accent-tint, inset: (x: s2), radius: radius, m)).join(h(s3)))
        for (j, a) in k.answers.enumerate() { par[#strong(str(j + 1) + ".") #a] }
      })
    }
  }
}))

// ---- back cover
#page(margin: s7, header: none, footer: none, fill: accent, {
  set text(fill: paper, font: fonts.en.head)
  lines(1.2, text(size: 30pt, weight: 800, book.back.title))
  v(s5)
  box(width: s7, height: bar, fill: key)
  v(s5)
  lines(1.4, text(size: 12.5pt, for p in book.back.paras { block(below: s4, p) }))
  v(1fr)
  text(size: 17pt, weight: 700, book.author)
})
