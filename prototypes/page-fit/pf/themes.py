"""The Phase 3 book themes, read from their committed sample HTML, re-flowed into books of any length.

The samples are hand-paginated: every page is a fixed box with overflow hidden. A generator cannot
place text page by page, so this prototype keeps the theme's CSS and markup and lets Chrome break
the pages (CSS paged media):
  * fixed pages stay fixed boxes on the theme's own @page (covers, title, copyright, disclaimer,
    case pages, picture-book story pages);
  * everything else (contents, chapter text, extras, answer key) flows on a named page `flow`
    whose margins are the theme's margins plus its running-head and folio bands;
  * a chapter starts on a new page (feature-05 AC3).
Running heads and folios are left out of flowing pages: they sit in the margin bands and take no
text space. Mirrored inner/outer margins are not alternated (same text width either side).
"""
import os
import re

from . import html as H
from .text import Stream, esc, sentences, substitute

KR = os.environ.get("KR", os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "knowledge-repo"))
THEMES = os.path.join(KR, "projects", "ebook-generator", "design", "book-themes")

PROBE_CSS = """
.pf-x{position:relative}
.pf-pb{position:absolute;left:0;width:1px;height:1px;display:block}
.pf-pb.s{top:0}.pf-pb.e{bottom:0}
.pf-chap{break-before:page}
.pf-w{color:inherit;text-decoration:none}
"""


def probe(pid, end=False):
    return f'<a class="pf-pb {"e" if end else "s"}" href="https://p.invalid/{pid}"></a>'


def wrap(pid, inner, cls="", style=""):
    """A measured block: probes at its top and bottom edge, layout of the children unchanged."""
    if pid is None:
        return inner
    return (f'<div class="pf-x {cls}" style="{style}">{probe(pid + ".s")}{inner}'
            f'{probe(pid + ".e", end=True)}</div>')


class Sample:
    def __init__(self, rel):
        self.path = os.path.join(THEMES, rel)
        src = open(self.path, encoding="utf-8").read()
        self.css = "\n".join(re.findall(r"<style>(.*?)</style>", src, re.S))
        body = re.search(r"<body[^>]*>(.*)</body>", src, re.S).group(1)
        self.pages = [H.drop_svg(p) for p in H.children(body)]

    def page(self, n):
        """Page n, counting the front cover as 1."""
        return self.pages[n - 1]

    def blocks(self, n, inside=None, drop=("head", "folio", "foot", "rh", "pn", "runhead")):
        el = self.page(n)
        if inside:
            el = [c for c in H.children(H.inner(el)) if H.has_class(c, inside)][0]
        return [c for c in H.children(H.inner(el)) if not set(H.classes(c)) & set(drop)]

    def texts(self, pages, selector=r"<p[^>]*>(.*?)</p>"):
        out = []
        for n in pages:
            out += [H.text_of(t) for t in re.findall(selector, self.page(n), re.S)]
        return out


def replace_paras(block, paras, tag="p"):
    """Put new paragraphs where the block's first <p> was; drop its other <p>s."""
    new = "".join(f"<{tag}>{esc(p)}</{tag}>" for p in paras)
    first = [True]

    def rep(m):
        if first[0]:
            first[0] = False
            return new
        return ""

    return re.sub(r"<p>.*?</p>", rep, block, flags=re.S)


def doc(css, body, lang="en", extra_css=""):
    return (f'<!DOCTYPE html><html lang="{lang}"><head><meta charset="utf-8"><style>{css}\n{PROBE_CSS}\n'
            f'{extra_css}</style></head><body>{body}</body></html>')


# ---------------------------------------------------------------------------------------------
# Course / workbook (English sample, and the Hindi excerpt with the same theme)


class Workbook:
    MT, MB = 22 * 72 / 25.4, 24 * 72 / 25.4  # flow margins in pt (top, bottom)

    def __init__(self, lang="en"):
        self.lang = lang
        self.en = Sample("course-workbook/sample-screen.html")
        if lang == "hi":
            self.s = Sample("indian-languages/hindi-course-workbook/sample-screen.html")
            corpus = self.s.texts(range(5, 10))
        else:
            self.s = self.en
            corpus = self.s.texts(range(5, 25))
        self.corpus = sentences(corpus)
        self.page_css = ("@page flow{size:A4;margin:22mm 15mm 24mm 20mm}"
                         ".pf-flow{page:flow;--cols:var(--col-main) var(--col-side)}"
                         ".pf-flow .m{grid-column:1;grid-row:1}.pf-flow .s{grid-column:2;grid-row:1}"
                         ".pf-opener{break-after:page}")
        ch_pages = [5] if lang == "hi" else [5, 10, 15, 20]
        self.openers = [self.s.blocks(p)[0] for p in ch_pages]
        self.sec_img, self.sec_noimg, self.summary, self.extras = [], [], [], []
        for p in ch_pages:
            b6, b7, b8, b9 = (self.s.blocks(p + i) for i in (1, 2, 3, 4))
            self.sec_img += b6[:2]
            self.sec_noimg.append(b7[0])
            self.summary.append(b7[1])
            self.extras.append({"tips": b7[2], "worksheet": b8[0], "mcq": b8[1], "qna": b9[0], "checklist": b9[1]})
        self.front = [self.s.page(n) for n in (1, 2, 3)]
        toc = self.s.blocks(4)[0]
        rows = H.children(H.inner(toc))
        self.toc_head = rows[0]
        self.toc_row = {k: next(r for r in rows if H.has_class(r, k)) for k in ("ch", "se", "ex", "pl")}
        key = self.en.blocks(25)
        self.key_head = key[0] + key[1]
        self.key_ch = H.children(H.inner(key[2]))
        self.back = self.en.page(26)
        if lang == "hi":
            st = Stream(self.corpus, 99, "hi")
            self.key_head = substitute(self.key_head, st)
            self.key_ch = [substitute(c, st) for c in self.key_ch]
            self.back = substitute(self.back, st)

    def sections(self, paras_per_sec):
        out = []
        for i, paras in enumerate(paras_per_sec):
            if i % 3 == 2:
                t = self.sec_noimg[(i // 3) % len(self.sec_noimg)]
            else:
                t = self.sec_img[(i - i // 3) % len(self.sec_img)]
            out.append(replace_paras(t, paras))
        return out

    def chapter(self, ci, body_words, seed, extras=("tips", "worksheet", "mcq", "qna", "checklist"),
                sec_words=150, probes=True):
        """body_words=None lays out the sample's own sections unchanged (calibration)."""
        pid = (lambda x: f"c{ci}.{x}") if probes else (lambda x: None)
        k = ci % len(self.openers)
        if body_words is None:
            secs = "".join(self.sec_img[2 * k:2 * k + 2]) + self.sec_noimg[k]
        else:
            st = Stream(self.corpus, seed, self.lang)
            paras = st.paragraphs(body_words, 55)
            n_sec = max(1, round(body_words / sec_words))
            per = [[] for _ in range(n_sec)]
            for i, p in enumerate(paras):
                per[min(n_sec - 1, i * n_sec // len(paras))].append(p)
            secs = "".join(self.sections(per))
        html = wrap(pid("opener"), self.openers[k], "pf-opener")
        html += wrap(pid("body"), secs) + wrap(pid("summary"), self.summary[k])
        ex = self.extras[k]
        html += "".join(wrap(pid(e), ex[e]) for e in extras)
        return f'<div class="pf-chap">{html}</div>'

    def contents(self, n_ch, secs_per_ch, probes=True):
        rows = ""
        for c in range(n_ch):
            rows += self.toc_row["ch"] + self.toc_row["se"] * secs_per_ch[c] + self.toc_row["ex"]
        rows += self.toc_row["pl"]
        return f'<div class="pf-flow toc">{wrap("toc" if probes else None, self.toc_head + rows)}</div>'

    def key(self, n_ch, probes=True):
        chs = "".join(self.key_ch[i % len(self.key_ch)] for i in range(n_ch))
        return (f'<div class="pf-flow pf-chap">{wrap("key" if probes else None, self.key_head + f"<div class=key2>{chs}</div>")}'
                f'</div>')

    def book(self, chapters, probes=True):
        """chapters: list of (body_words, seed). Returns HTML."""
        secs = [3 if w is None else max(1, round(w / 150)) for w, _ in chapters]
        body = "".join(self.front) + self.contents(len(chapters), secs, probes)
        body += '<div class="pf-flow">' + "".join(
            self.chapter(i, w, s, probes=probes) for i, (w, s) in enumerate(chapters)) + "</div>"
        body += self.key(len(chapters), probes) + self.back
        return doc(self.s.css, body, self.lang, self.page_css)

    def body_only(self, n_words, seed, size_delta=0.0):
        """Plain body paragraphs in the main column, every word a probe (words-per-page test)."""
        st = Stream(self.corpus, seed, self.lang)
        i = 0
        ps = ""
        for p in st.paragraphs(n_words, 55):
            ws = []
            for w in p.split():
                ws.append(f'<a class="pf-w" href="https://p.invalid/w{i}">{esc(w)}</a>')
                i += 1
            ps += "<p>" + " ".join(ws) + "</p>"
        css = self.page_css + (f":root{{--t-body:{11 + size_delta}pt}}" if size_delta else "")
        body = f'<div class="pf-flow"><div class="sec"><div class="m">{ps}</div><div class="s"></div></div></div>'
        return doc(self.s.css, body, self.lang, css)

    def body_size(self, delta):
        return 11 + delta


# ---------------------------------------------------------------------------------------------
# How-to / guide


class HowTo:
    MT, MB = 0.92 * 72, 0.8 * 72
    lang = "en"

    def __init__(self):
        self.s = Sample("how-to-guide/sample-screen.html")
        self.corpus = sentences(self.s.texts(range(5, 23)))
        top = "calc(0.5in + 0.3in + 0.12in)"
        self.page_css = (f"@page flow{{size:6in 9in;margin:{top} 0.6in calc(0.5in + 0.3in) 0.8in}}"
                         ".pf-flow{page:flow}"
                         ".pf-flow.body,.pf-flow .body{overflow:visible;flex:none;padding-top:0}"
                         ".pf-x.pf-col{display:flex;flex-direction:column;gap:var(--sp-4)}")
        self.ch = []
        for p in (5, 11, 17):
            b1 = self.s.blocks(p, "body")
            b2 = self.s.blocks(p + 1, "body")
            steps = H.children(H.inner(H.children(H.inner(b1[2]))[1])) + H.children(H.inner(b2[0]))
            b6 = self.s.blocks(p + 5, "body")
            self.ch.append({
                "chead": b1[0], "cols": b1[1], "steps": steps, "mistakes": b2[1], "check": b2[2],
                "tips": "".join(self.s.blocks(p + 2, "body")),
                "worksheet": "".join(self.s.blocks(p + 3, "body")),
                "mcq": "".join(self.s.blocks(p + 4, "body")),
                "qna": "".join(b6[:2]), "checklist": b6[2]})
        self.step_img = [s for c in self.ch for s in c["steps"] if "<figure" in s]
        self.step_noimg = [s for c in self.ch for s in c["steps"] if "<figure" not in s]
        self.front = [self.s.page(n) for n in (1, 2, 3)]
        toc = self.s.blocks(4, "body")
        self.toc_head, self.toc_item = toc[0], toc[1]
        k1 = self.s.blocks(23, "body")
        self.key_head = k1[0]
        self.key_ch = H.children(H.inner(k1[1])) + self.s.blocks(24, "body")
        self.back = self.s.page(25)

    def steps(self, ci, body_words, seed, step_words=35):
        st = Stream(self.corpus, seed)
        n = max(1, round(body_words / step_words))
        words = st.words(body_words).split()
        out = []
        for i in range(n):
            chunk = words[i * len(words) // n:(i + 1) * len(words) // n]
            pool = self.step_noimg if i % 4 == 3 else self.step_img
            t = pool[(ci * 7 + i) % len(pool)]
            t = re.sub(r'<div class="badge">\d+</div>', f'<div class="badge">{i + 1}</div>', t)
            out.append(replace_paras(t, [" ".join(chunk)]))
        return out

    def chapter(self, ci, body_words, seed, extras=("tips", "worksheet", "mcq", "qna", "checklist"), probes=True):
        c = self.ch[ci % 3]
        pid = (lambda x: f"c{ci}.{x}") if probes else (lambda x: None)
        st = c["steps"] if body_words is None else self.steps(ci, body_words, seed)
        steps = ('<div><h2>Steps</h2><div style="display:flex;flex-direction:column;gap:var(--sp-5)">'
                 + "".join(st) + "</div></div>")
        body = (wrap(pid("head"), c["chead"] + c["cols"], "pf-col") + wrap(pid("body"), steps, "pf-col")
                + wrap(pid("tail"), c["mistakes"] + c["check"], "pf-col"))
        ex = "".join(wrap(pid(e), c[e], "pf-col") for e in extras)
        return f'<div class="pf-flow body pf-chap">{body}{ex}</div>'

    def book(self, chapters, probes=True):
        items = self.toc_item * (len(chapters) + 1)
        body = "".join(self.front)
        body += f'<div class="pf-flow body">{wrap("toc" if probes else None, self.toc_head + items, "pf-col")}</div>'
        body += "".join(self.chapter(i, w, s, probes=probes) for i, (w, s) in enumerate(chapters))
        keys = "".join(self.key_ch[i % len(self.key_ch)] for i in range(len(chapters)))
        body += (f'<div class="pf-flow body pf-chap">{wrap("key" if probes else None, self.key_head + keys, "pf-col")}'
                 f'</div>')
        body += self.back
        return doc(self.s.css, body, "en", self.page_css)

    def body_only(self, n_words, seed, size_delta=0.0):
        st = Stream(self.corpus, seed)
        ws = [f'<a class="pf-w" href="https://p.invalid/w{i}">{esc(w)}</a>' for i, w in enumerate(st.words(n_words).split())]
        step = self.step_noimg[0]
        step = replace_paras(step, ["@@"]).replace("@@", " ".join(ws))
        css = self.page_css + (f":root{{--fs-body:{10.5 + size_delta}pt}}" if size_delta else "")
        return doc(self.s.css, f'<div class="pf-flow body">{step}</div>', "en", css)

    def body_size(self, delta):
        return 10.5 + delta


# ---------------------------------------------------------------------------------------------
# Reference / case book


class CaseBook:
    MT, MB = 0.85 * 72, 0.8 * 72
    lang = "en"
    PARTS = ["Complaints", "Diagnosis", "Investigations", "Treatment", "Advice", "Follow-up", "Complications"]

    def __init__(self):
        self.s = Sample("reference-case-book/sample-a4.html")
        self.page_css = ("@page flow{size:8.27in 841.92pt;margin:0.85in 0.8in 0.8in 0.8in}"
                         ".pf-flow{page:flow;display:block}")
        self.first_case = [self.s.page(n) for n in (6, 12, 18)]
        self.other_case = [self.s.page(n) for n in (7, 8, 9, 13, 14, 15, 19, 20)]
        self.extras = []
        for p in (10, 16, 21):
            a = self.s.blocks(p)
            b = self.s.blocks(p + 1)
            band = a[0]
            heads = [i for i, x in enumerate(b) if H.has_class(x, "h3x")]
            self.extras.append({
                "band": band, "tips": "".join(a[1:3]), "worksheet": "".join(a[3:6]),
                "mcq": "".join(b[heads[0]:heads[1]]), "qna": "".join(b[heads[1]:heads[2]]),
                "checklist": "".join(b[heads[2]:])})
        self.front = [self.s.page(n) for n in (1, 2, 3, 4)]
        toc = self.s.blocks(5)
        self.toc_head = toc[0]
        self.toc_ch = next(r for r in toc if H.has_class(r, "toc-ch"))
        self.toc_case = next(r for r in toc if H.has_class(r, "toc-case"))
        k = self.s.blocks(23)
        self.key_band = k[0]
        ak = H.children(H.inner(k[1]))
        heads = [i for i, x in enumerate(ak) if x.startswith("<h3")] + [len(ak)]
        self.key_ch = ["".join(ak[heads[i]:heads[i + 1]]) for i in range(len(heads) - 1)]
        self.back = self.s.page(24)
        corpus = []
        for n in list(range(6, 10)) + list(range(12, 16)) + list(range(18, 21)):
            parts = H.children(H.inner([c for c in H.children(H.inner(self.s.page(n))) if H.has_class(c, "parts")][0]))
            for part in parts:
                for item in re.findall(r"<li>(.*?)</li>|<p>(.*?)</p>", part, re.S):
                    t = H.text_of(item[0] or item[1])
                    corpus.append(t if t.endswith(".") else t + ".")
        self.corpus = sentences(corpus)

    def sample_shapes(self):
        """The sample's 11 cases: per part, the words of each item, as the designer fitted them."""
        out = []
        for n in list(range(6, 10)) + list(range(12, 16)) + list(range(18, 21)):
            parts = H.children(H.inner([c for c in H.children(H.inner(self.s.page(n))) if H.has_class(c, "parts")][0]))
            row = []
            for p in parts:
                body = H.children(H.inner(p))[1]
                items = re.findall(r"<li>(.*?)</li>", body, re.S) or re.findall(r"<p>(.*?)</p>", body, re.S)
                row.append([len(H.text_of(i).split()) for i in items])
            out.append(row)
        return out

    def chapter(self, ci, n_cases, extras=("tips", "worksheet", "mcq", "qna", "checklist"), probes=True):
        pages = [self.first_case[ci % 3]] + [self.other_case[(ci * 3 + i) % 8] for i in range(n_cases - 1)]
        ex = self.extras[ci % 3]
        pid = (lambda x: f"c{ci}.{x}") if probes else (lambda x: None)
        flow = ex["band"] + "".join(wrap(pid(e), ex[e]) for e in extras)
        return "".join(pages) + f'<div class="pf-flow">{flow}</div>'

    def book(self, cases_per_ch, probes=True):
        rows = "".join(self.toc_ch + self.toc_case * n for n in cases_per_ch) + self.toc_ch
        body = "".join(self.front) + f'<div class="pf-flow">{wrap("toc" if probes else None, self.toc_head + rows)}</div>'
        body += "".join(self.chapter(i, n, probes=probes) for i, n in enumerate(cases_per_ch))
        keys = "".join(self.key_ch[i % 3] for i in range(len(cases_per_ch)))
        body += (f'<div class="pf-flow">{self.key_band}'
                 f'{wrap("key" if probes else None, f"<div class=ak>{keys}</div>")}</div>')
        body += self.back
        return doc(self.s.css, body, "en", self.page_css)

    def case_page(self, part_texts, mode="fixed"):
        """A case page with the given text per part (7 lists of bullet strings), a probe after each part's text.
        fixed: the Phase 3 page - rows of fixed height, overflow hidden (too much text is cut).
        rows:  feature-05 D3 read as "the box grows" - each row keeps its Phase 3 height as a minimum and
               grows with its text; the page continues onto the next one when the rows no longer fit.
        share: D3 read loosely - rows take only the height of their text, so the parts share the page."""
        t = self.other_case[0]
        parts = H.children(H.inner([c for c in H.children(H.inner(t)) if H.has_class(c, "parts")][0]))
        new = []
        for i, (p, items) in enumerate(zip(parts, part_texts)):
            lab = H.children(H.inner(p))[0]
            lis = "".join(f"<li>{esc(x)}{probe(f'p{i}.end')}</li>" if j == len(items) - 1 else f"<li>{esc(x)}</li>"
                          for j, x in enumerate(items))
            new.append(f'<div class="{" ".join(H.classes(p))}">{lab}<div><ul>{lis}</ul></div></div>')
        head = t[:t.find('<div class="parts">')]
        page = head + '<div class="parts">' + "".join(new) + "</div></section>"
        page = re.sub(r'<div class="pn">\d+</div>', "", page)
        if mode != "fixed":
            page = page.replace('<section class="page ', f'<section class="page pf-grow pf-{mode} ', 1)
        return page

    @staticmethod
    def grow_css(rows_px):
        """CSS for the two D3 readings; rows_px are the Phase 3 row heights measured in the DOM."""
        rows = " ".join(f"minmax({r}px,auto)" for r in rows_px)
        return (".part .pf-pb{position:static;display:inline-block}"
                ".page.pf-grow{width:auto;height:auto;min-height:0;overflow:visible;page:flow;padding:0;break-before:page}"
                ".pf-grow .part{overflow:visible;min-height:auto}"
                f".pf-rows .parts{{flex:none;height:auto;grid-template-rows:{rows}}}"
                ".pf-share .parts{display:block}")


# ---------------------------------------------------------------------------------------------
# Children's picture book (English sample), and the Urdu excerpt


class Picture:
    """Story pages are fixed; the extras, contents and answer key flow (once per book, AC17)."""

    def __init__(self, lang="en"):
        self.lang = lang
        self.en = Sample("picture-book/sample-screen.html")
        if lang == "ur":
            self.s = Sample("indian-languages/urdu-picture-book/sample-screen.html")
            self.story = [self.s.page(n) for n in range(5, 9)]
            self.back = self.s.page(9)
            self.css = self.en.css + "\n" + self.s.css
            corpus = [H.text_of(x) for x in re.findall(r'<p class="story">(.*?)</p>', "".join(self.story))]
            corpus += self.s.texts([9])
            self.corpus = sentences(corpus)
        else:
            self.s = self.en
            self.story = [self.s.page(n) for n in range(5, 21)]
            self.back = self.s.page(25)
            self.css = self.s.css
            self.corpus = sentences([H.text_of(x) for x in re.findall(r'<p class="story">(.*?)</p>', "".join(self.story))])
        margin = "0.6in 0.6in 0.9in 0.8in" if lang == "ur" else "0.8in 0.6in 0.8in 0.8in"
        self.MT, self.MB = (0.6 * 72, 0.9 * 72) if lang == "ur" else (0.8 * 72, 0.8 * 72)
        self.page_css = f"@page flow{{size:8.5in 8.5in;margin:{margin}}}.pf-flow{{page:flow}}"
        if lang == "ur":
            self.page_css += (".pf-ur{direction:rtl;text-align:right}"
                              ".pf-ur *{font-family:'Noto Nastaliq Urdu',serif !important;line-height:var(--lh-nq-body) !important}")
        self.front = [self.s.page(n) for n in (1, 2, 3)]
        toc = self.s.page(4)
        self.toc_open = toc[:toc.find("<ol>")]
        lis = H.children(H.inner(re.search(r"<ol>.*</ol>", toc, re.S).group(0)))
        self.toc_li = lis[0]
        self.toc_tail = "".join(lis[4:])
        e21 = self.en.blocks(21)
        st = Stream(self.corpus, 7, lang) if lang == "ur" else None
        sub = (lambda x: substitute(x, st)) if st else (lambda x: x)
        self.extras = {"intro": sub("".join(e21[:2])), "tips": sub(e21[2]), "worksheet": sub(e21[3]),
                       "mcq": sub("".join(self.en.blocks(22))), "qna": sub("".join(self.en.blocks(23)))}
        self.key = sub("".join(self.en.blocks(24)))

    def story_pages(self, n_pages, parts):
        """n_pages story pages in `parts` parts; a part starts on a page that carries the tab."""
        firsts = [p for p in self.story if 'class="tab"' in p]
        others = [p for p in self.story if 'class="tab"' not in p]
        starts = {round(i * n_pages / parts) for i in range(parts)}
        return [firsts[i % len(firsts)] if i in starts else others[i % len(others)] for i in range(n_pages)]

    def book(self, n_story, parts, probes=True):
        cls = "pf-flow pf-ur" if self.lang == "ur" else "pf-flow"
        pid = (lambda x: x) if probes else (lambda x: None)
        h2 = re.search(r"<h2>.*?</h2>", self.toc_open).group(0)
        toc = wrap(pid("toc"), h2 + "<ol>" + self.toc_li * parts + self.toc_tail + "</ol>")
        body = "".join(self.front) + f'<div class="{cls} toc">{toc}</div>' + "".join(self.story_pages(n_story, parts))
        ex = self.extras
        body += (f'<div class="{cls} pf-chap">{wrap(pid("intro"), ex["intro"])}'
                 + "".join(wrap(pid(k), ex[k]) for k in ("tips", "worksheet", "mcq", "qna")) + "</div>")
        body += f'<div class="{cls} pf-chap">{wrap(pid("key"), self.key)}</div>' + self.back
        return doc(self.css, body, self.lang, self.page_css)

    def story_test(self, texts):
        """One story page per text, a probe before the first and after the last word."""
        t = [p for p in self.story if 'class="tab"' not in p][0]
        pages = []
        for i, x in enumerate(texts):
            p = re.sub(r'<p class="story">.*?</p>',
                       f'<p class="story">{probe(f"t{i}.a")}{esc(x)}{probe(f"t{i}.z")}</p>', t, flags=re.S)
            pages.append(p)
        css = ".story .pf-pb{position:static;display:inline-block}"
        return doc(self.css, "".join(pages), self.lang, css)
