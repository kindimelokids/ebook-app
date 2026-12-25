"""book.json -> book.html in the Course / workbook theme (for Chrome; WeasyPrint would read the same file).

The theme's own theme.css is used unchanged; FLOW_CSS below adds what a flowing book needs:
  * pages break by themselves (CSS paged media) instead of the sample's hand-made page boxes;
  * running heads and folios are page-margin boxes: the book title on left pages, the chapter
    title on right pages (each chapter is a named page, so a static string works in Chrome,
    which does not print `string-set`, research pdf-rendering C6.2 / C7.5);
  * mirrored inner / outer margins by :left / :right; the side column stays on the right of the
    main column in left-to-right chapters (page-fit's simplification), and comes first, on the
    left, in Urdu chapters because the grid follows `dir="rtl"`;
  * Hindi: the theme's Hindi font tokens (hindi.css); Urdu: Latin faces first, then Noto Nastaliq
    Urdu, body 13 pt at line height 2.3, headings 2.1 (the Urdu sample's tokens; size is this
    prototype's choice, there is no Urdu workbook theme);
  * contents page numbers use `target-counter` (WeasyPrint prints them; Chrome does not).
Print mode (--print): front matter plus chapters 1, 18 (Hindi) and 22 (Urdu), on A4 with 3.175 mm bleed, written
two ways: native CSS `bleed` (print-native.html) and a page enlarged by the bleed (print.html).

usage: python3 gen_html.py WORK [--print]   (WORK holds book.json and img/; KR=/path/to/knowledge-repo)
"""
import html
import json
import os
import sys

KR = os.environ.get("KR", os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "knowledge-repo"))
THEME_CSS = os.path.join(KR, "projects", "ebook-generator", "design", "book-themes", "course-workbook", "theme.css")
BLEED = 3.175  # mm, tokens.md --bleed

FLOW_CSS = """
@page { size: A4; margin: 22mm 15mm 24mm 20mm;
  @bottom-right { content: counter(page); font: 700 9pt "Avenir Next", sans-serif; vertical-align: bottom; padding-bottom: 12mm; } }
@page :left { margin: 22mm 20mm 24mm 15mm;
  @bottom-right { content: none; }
  @bottom-left { content: counter(page); font: 700 9pt "Avenir Next", sans-serif; vertical-align: bottom; padding-bottom: 12mm; }
  @top-left { content: "%TITLE%"; font: 9pt "Avenir Next", sans-serif; vertical-align: bottom; padding-bottom: 5mm;
              border-bottom: 0.25mm solid #000; width: 175mm; text-align: left; } }
@page fixed { margin: 0; @bottom-right { content: none; } @bottom-left { content: none; } @top-left { content: none; border: none; } }
@page front { @bottom-right { content: none; } @bottom-left { content: none; } @top-left { content: none; border: none; } }
@page key:right { @top-right { content: "%KEY%"; font: 9pt "Avenir Next", sans-serif; vertical-align: bottom;
              padding-bottom: 5mm; border-bottom: 0.25mm solid #000; width: 175mm; text-align: right; } }
.fixedp { page: fixed; width: 210mm; height: 297mm; overflow: hidden; break-after: page; position: relative; }
.fixedp > .cover, .fixedp > .back { width: 210mm; height: 297mm; }
.frontp { page: front; break-after: page; }
.keyp { page: key; break-before: page; }
.chap { break-before: page; --cols: var(--col-main) var(--col-side); }
.m { grid-column: 1; grid-row: 1; } .s { grid-column: 2; grid-row: 1; }
.opener { break-after: page; }
.frame img { display: block; width: 100%; height: 100%; object-fit: cover; }
figure, .callout, .summary, .mcq, .qna, .field, tr { break-inside: avoid; }
.sec.x { break-inside: avoid; }
.toc .pn::after { content: target-counter(attr(href), page); }
.toc a { color: inherit; text-decoration: none; }
.hi { --f-body: "Devanagari Sangam MN", "Kohinoor Devanagari", "Charter", serif;
      --f-head: "Kohinoor Devanagari", "Devanagari Sangam MN", "Avenir Next", sans-serif; font-family: var(--f-body); }
.hi .cap { font-style: normal; }
.ur { --f-body: "Charter", "Noto Nastaliq Urdu", serif; --f-head: "Avenir Next", "Noto Nastaliq Urdu", sans-serif;
      --t-body: 13pt; --lh-body: 2.3; --lh-tight: 2.1; font-family: var(--f-body); font-size: var(--t-body); line-height: var(--lh-body); }
.ur .cap { font-style: normal; }
.ur .num, .ur .opener-num, .ur .n { direction: ltr; unicode-bidi: isolate; }
.ur .inthis { font-size: var(--t-note); line-height: 2.1; } .ur .inthis li { padding: 0.5mm 0; }
"""

HEAD_BOX = ('@page %s:right { @top-right { content: "%s"; font: 9pt "Avenir Next", "Kohinoor Devanagari", '
            '"Noto Nastaliq Urdu", sans-serif; vertical-align: bottom; padding-bottom: 5mm; '
            'border-bottom: 0.25mm solid #000; width: 175mm; text-align: right; } }\n')


def e(s):
    return html.escape(s or "", quote=True)


def css_str(s):
    return s.replace("\\", "\\\\").replace('"', '\\"')


def side(sd):
    if not sd:
        return ""
    return f'<div class="s"><div class="callout{" key" if sd["kind"] == "key" else ""}"><span class="lab">{e(sd["lab"])}</span>{e(sd["text"])}</div></div>'


def chapter(c):
    n = c["n"]
    o = (f'<div class="opener" id="ch{n}"><div class="opener-top"><div class="opener-num">{n}</div><div>'
         f'<div class="opener-kicker">{e(c["kicker"])}</div><h1>{e(c["title"])}</h1></div></div>'
         f'<p class="lead">{e(c["lead"])}</p><div class="frame fr-open"><img src="{c["opener_img"]}" alt=""></div>'
         '<ul class="inthis">' + "".join(f"<li><b>{e(a)}</b>{e(b)}</li>" for a, b in c["inthis"]) + "</ul></div>")
    body = ""
    for s in c["sections"]:
        fig = ""
        if s["img"]:
            fig = (f'<figure><div class="frame fr-sec"><img src="{s["img"]}" alt=""></div>'
                   f'<figcaption class="cap">{e(s["cap"])}</figcaption></figure>')
        body += (f'<div class="sec"><div class="m"><h3><span class="num">{s["num"]}</span>{e(s["title"])}</h3>'
                 + "".join(f"<p>{e(p)}</p>" for p in s["paras"]) + fig + "</div>" + side(s["side"]) + "</div>")
    body += (f'<div class="sec x"><div class="m"><div class="summary"><span class="lab">{e(c["summary"]["lab"])}</span>'
             f'<p>{e(c["summary"]["text"])}</p></div></div></div>')
    t = c["tips"]
    body += (f'<div class="sec x"><div class="m"><h2>{e(t["h"])}</h2><ol class="tips">'
             + "".join(f"<li>{e(i)}</li>" for i in t["items"]) + "</ol></div>" + side(t["side"]) + "</div>")
    w = c["worksheet"]
    body += (f'<div class="sec x"><div class="m"><h2>{e(w["h"])}</h2>'
             + "".join(f'<div class="field"><label>{e(f)}</label><div class="write h1w"></div></div>' for f in w["fields"])
             + f'<table><tr><th style="width:var(--s7)">{e(w["thead"][0])}</th><th>{e(w["thead"][1])}</th></tr>'
             + "".join(f'<tr><td>{e(r)}</td><td class="wr"></td></tr>' for r in w["rows"]) + "</table></div>"
             + side(w["side"]) + "</div>")
    q = c["quiz"]
    body += (f'<div class="sec x"><div class="m"><h2>{e(q["h"])}</h2>'
             + "".join(f'<div class="mcq"><div class="q"><span class="n">{i + 1}.</span><span>{e(x["q"])}</span></div>'
                       '<div class="opts">' + "".join(f"<div><b>{e(a)}.</b>{e(b)}</div>" for a, b in x["opts"])
                       + "</div></div>" for i, x in enumerate(q["qs"])) + "</div>" + side(q["side"]) + "</div>")
    a = c["qna"]
    body += (f'<div class="sec x"><div class="m"><h2>{e(a["h"])}</h2>'
             + "".join(f'<div class="qna"><div class="q">{i + 1}. {e(x)}</div><div class="write h3w"></div></div>'
                       for i, x in enumerate(a["qs"])) + "</div>" + side(a["side"]) + "</div>")
    k = c["check"]
    box = '<td class="bx"><span class="box"></span></td>'
    body += (f'<div class="sec x" style="margin-bottom:0"><div class="m"><h2>{e(k["h"])}</h2><table class="check"><tr>'
             f'<th style="text-align:start">{e(k["thead"][0])}</th>' + "".join(f"<th>{e(h)}</th>" for h in k["thead"][1:])
             + "</tr>" + "".join(f'<tr><td class="st">{e(r)}</td>{box * 3}</tr>' for r in k["rows"]) + "</table></div>"
             + side(k["side"]) + "</div>")
    cls = {"hi": " hi", "ur": " ur"}.get(c["lang"], "")
    return (f'<section class="chap{cls}" lang="{c["lang"]}" dir="{c["dir"]}" style="page:ch{n}">{o}{body}</section>')


def front(b, chapters):
    cover = (f'<div class="fixedp"><div class="cover"><div class="bar"></div><div class="ctitle">{e(b["title"])}</div>'
             f'<div class="csub">{e(b["subtitle"])}</div><div class="frame fr-cover"><img src="{b["cover_img"]}" alt=""></div>'
             f'<div class="cauthor">{e(b["author"])}</div></div></div>')
    tp = (f'<div class="fixedp" style="padding:22mm 15mm 24mm 20mm"><div class="tp"><div class="bar"></div><h1>{e(b["title"])}</h1>'
          f'<div class="sub">{e(b["subtitle"])}</div><div class="au">{e(b["author"])}</div></div></div>')
    cr = ('<div class="fixedp" style="padding:22mm 20mm 24mm 15mm"><div class="cr">'
          + "".join(f"<p>{e(p)}</p>" for p in b["copyright"]) + "</div></div>")
    rows = "".join(f'<div class="row ch"><span class="lbl">{c["n"]}&nbsp;&nbsp;{e(c["title"])}</span><span class="dots"></span>'
                   f'<a class="pn" href="#ch{c["n"]}"></a></div>' for c in chapters)
    rows += (f'<div class="row pl"><span class="lbl">{e(b["labels"]["key"])}</span><span class="dots"></span>'
             '<a class="pn" href="#key"></a></div>')
    toc = f'<div class="frontp"><div class="toc"><h2>{e(b["labels"]["contents"])}</h2>{rows}</div></div>'
    return cover + tp + cr + toc


def key(b, chapters):
    n_ids = {c["n"] for c in chapters}
    out = ""
    for i, k in enumerate(b["key"]):
        if i + 1 not in n_ids:
            continue
        cls = {"hi": "hi", "ur": "ur"}.get(k["lang"], "")
        out += (f'<div class="ch {cls}" lang="{k["lang"]}" dir="{k["dir"]}"><h3>{e(k["title"])}</h3><div class="mk">'
                + "".join(f"<span>{e(m)}</span>" for m in k["marks"]) + "</div>"
                + "".join(f"<p><b>{j + 1}.</b> {e(a)}</p>" for j, a in enumerate(k["answers"])) + "</div>")
    return (f'<div class="keyp" id="key"><h2>{e(b["labels"]["key"])}</h2><p class="note" style="margin-bottom:var(--s4)">'
            f'{e(b["labels"]["key_note"])}</p><div class="key2">{out}</div></div>')


def back(b):
    return (f'<div class="fixedp" style="break-after:auto"><div class="back"><div class="btitle">{e(b["back"]["title"])}</div><div class="bar"></div>'
            + "".join(f"<p>{e(p)}</p>" for p in b["back"]["paras"]) + f'<div class="bauthor">{e(b["author"])}</div></div></div>')


def document(b, chapters, extra_css=""):
    css = open(THEME_CSS, encoding="utf-8").read()
    flow = FLOW_CSS.replace("%TITLE%", css_str(b["title"])).replace("%KEY%", css_str(b["labels"]["key"]))
    heads = "".join(HEAD_BOX % (f"ch{c['n']}", css_str(c["running"])) for c in chapters)
    body = front(b, chapters) + "".join(chapter(c) for c in chapters) + key(b, chapters) + back(b)
    return (f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>{e(b["title"])}</title>'
            f"<style>{css}\n{flow}\n{heads}\n{extra_css}</style></head><body>{body}</body></html>")


def print_css(native):
    """A4 trim with 3.175 mm bleed on every side."""
    if native:
        return f"@page {{ bleed: {BLEED}mm; marks: crop; }}"
    w, h = 210 + 2 * BLEED, 297 + 2 * BLEED
    return (f"@page {{ size: {w:.3f}mm {h:.3f}mm; margin: {22 + BLEED:.3f}mm {15 + BLEED:.3f}mm {24 + BLEED:.3f}mm {20 + BLEED:.3f}mm; }}"
            f"@page :left {{ margin: {22 + BLEED:.3f}mm {20 + BLEED:.3f}mm {24 + BLEED:.3f}mm {15 + BLEED:.3f}mm; }}"
            f"@page fixed {{ margin: 0; }}"
            f".fixedp {{ width: {w:.3f}mm; height: {h:.3f}mm; padding: {BLEED}mm; }}"
            f".fixedp:has(.cover), .fixedp:has(.back) {{ padding: 0; background: var(--c-accent); }}"
            f".fixedp > .cover, .fixedp > .back {{ width: {w:.3f}mm; height: {h:.3f}mm; padding: calc(var(--s7) + {BLEED}mm); }}")


if __name__ == "__main__":
    work = sys.argv[1]
    b = json.load(open(os.path.join(work, "book.json"), encoding="utf-8"))
    if "--print" in sys.argv:
        sub = [c for c in b["chapters"] if c["n"] in (1, 18, 22)]
        for name, native in (("print-native.html", True), ("print.html", False)):
            with open(os.path.join(work, name), "w", encoding="utf-8") as f:
                f.write(document(b, sub, print_css(native)))
    else:
        with open(os.path.join(work, "book.html"), "w", encoding="utf-8") as f:
            f.write(document(b, b["chapters"]))
