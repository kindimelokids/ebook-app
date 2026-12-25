"""Build one renderer-neutral book (book.json) from the Phase 3 Course / workbook samples.

Every renderer reads the same book.json and the same images, so the bench compares renderers, not
content. Text comes from the theme samples only (the designers' own writing, page-fit's method):
  * English chapters: the four chapters of course-workbook/sample-screen.html, cycled;
  * Hindi chapters: chapter 1 of indian-languages/hindi-course-workbook/sample-screen.html;
  * Urdu chapters: there is no Urdu workbook sample, so an English chapter's structure is used, its
    words replaced by words of the Urdu picture-book sample (page-fit's `substitute`), and its fixed
    labels set from a small table (LABELS_UR below, this prototype's own Urdu, not native-read).
Section text is regenerated per chapter from the language's sentences with a fixed seed.

usage: python3 model.py OUT_DIR   (KR=/path/to/knowledge-repo; images must already be in OUT_DIR/img)
"""
import json
import os
import re
import sys

from rb import html as H
from rb.text import Stream, sentences

KR = os.environ.get("KR", os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "knowledge-repo"))
THEMES = os.path.join(KR, "projects", "ebook-generator", "design", "book-themes")

# Book shape: chosen so Chrome lays it out at about 200 pages.
LANGS = ["en"] * 17 + ["hi"] * 4 + ["ur"] * 4
SECTIONS = 6          # per chapter; sections 3 and 6 have no picture (as the sample's x.3)
SEC_WORDS = 150       # words per section, in paragraphs of about 50

LABELS_UR = {
    "Chapter": "باب", "Key point": "اہم بات", "Tip": "مشورہ", "Summary": "خلاصہ", "Tips": "مشورے",
    "How to use these": "انہیں کیسے استعمال کریں", "Worksheet": "ورک شیٹ", "Quiz": "کوئز",
    "Answers": "جوابات", "Questions and answers": "سوال اور جواب", "Your own words": "اپنے الفاظ میں",
    "How much did you learn?": "آپ نے کتنا سیکھا؟", "Next step": "اگلا قدم", "Contents": "فہرست",
    "Answer key": "جوابات کی کنجی", "I can ...": "میں ... کر سکتا ہوں", "Yes": "ہاں", "Partly": "کچھ حد تک",
    "Not yet": "ابھی نہیں", "letters": ["ا", "ب", "ج", "د"],
}


class Sample:
    def __init__(self, rel):
        src = open(os.path.join(THEMES, rel), encoding="utf-8").read()
        body = re.search(r"<body[^>]*>(.*)</body>", src, re.S).group(1)
        self.pages = [H.drop_svg(p) for p in H.children(body)]

    def page(self, n):
        return self.pages[n - 1]


def T(s):
    return H.text_of(s)


def first(pat, s, default=""):
    m = re.search(pat, s, re.S)
    return T(m.group(1)) if m else default


def side(sec):
    """The side column's callout: kind, label, text."""
    m = re.search(r'<div class="callout( key)?"><span class="lab">(.*?)</span>(.*?)</div>', sec, re.S)
    return {"kind": "key" if m.group(1) else "tip", "lab": T(m.group(2)), "text": T(m.group(3))} if m else None


def parse_chapter(s, p):
    """Pages p..p+4 of a sample: opener, sections, summary and the five extras."""
    op = s.page(p)
    ch = {
        "kicker": first(r'class="opener-kicker">(.*?)</div>', op),
        "title": first(r"<h1>(.*?)</h1>", op),
        "lead": first(r'<p class="lead">(.*?)</p>', op),
        "inthis_extras": T(re.findall(r"<li>(.*?)</li>", op, re.S)[-1]).lstrip("• ").strip(),
        "sections": [],
    }
    for n in range(p + 1, p + 5):
        for sec in [c for c in H.children(H.inner(s.page(n))) if H.has_class(c, "sec")]:
            if "<h3>" in sec:
                ch["sections"].append({
                    "title": first(r'<h3><span class="num">.*?</span>(.*?)</h3>', sec),
                    "paras": [T(x) for x in re.findall(r"<p>(.*?)</p>", sec, re.S)],
                    "cap": first(r'<figcaption class="cap">(.*?)</figcaption>', sec, None),
                    "side": side(sec)})
            elif 'class="summary"' in sec:
                ch["summary"] = {"lab": first(r'<span class="lab">(.*?)</span>', sec),
                                 "text": first(r'<div class="summary">.*?<p>(.*?)</p>', sec)}
            elif 'class="tips"' in sec:
                ch["tips"] = {"h": first(r"<h2>(.*?)</h2>", sec),
                              "items": [T(x) for x in re.findall(r"<li>(.*?)</li>", sec, re.S)], "side": side(sec)}
            elif 'class="field"' in sec:
                rows = re.findall(r"<tr>(.*?)</tr>", sec, re.S)
                ch["worksheet"] = {"h": first(r"<h2>(.*?)</h2>", sec),
                                   "fields": [T(x) for x in re.findall(r"<label>(.*?)</label>", sec, re.S)],
                                   "thead": [T(x) for x in re.findall(r"<th[^>]*>(.*?)</th>", rows[0], re.S)],
                                   "rows": [first(r"<td>(.*?)</td>", r) for r in rows[1:]], "side": side(sec)}
            elif 'class="mcq"' in sec:
                qs = []
                for q in re.findall(r'<div class="mcq">(.*?</div></div>)</div>', sec, re.S):
                    opts = re.findall(r"<div><b>(.*?)</b>(.*?)</div>", q, re.S)
                    qs.append({"q": first(r'<span class="n">.*?</span><span>(.*?)</span>', q),
                               "opts": [[T(a).rstrip("."), T(b)] for a, b in opts]})
                ch["quiz"] = {"h": first(r"<h2>(.*?)</h2>", sec), "qs": qs, "side": side(sec)}
            elif 'class="qna"' in sec:
                ch["qna"] = {"h": first(r"<h2>(.*?)</h2>", sec),
                             "qs": [re.sub(r"^\d+\.\s*", "", T(x)) for x in
                                    re.findall(r'<div class="q">(.*?)</div>', sec, re.S)], "side": side(sec)}
            elif 'class="check"' in sec:
                rows = re.findall(r"<tr>(.*?)</tr>", sec, re.S)
                ch["check"] = {"h": first(r"<h2>(.*?)</h2>", sec),
                               "thead": [T(x) for x in re.findall(r"<th[^>]*>(.*?)</th>", rows[0], re.S)],
                               "rows": [first(r'<td class="st">(.*?)</td>', r) for r in rows[1:]], "side": side(sec)}
    return ch


def key_entries(en):
    out = []
    for c in H.children(H.inner([b for b in H.children(H.inner(en.page(25))) if H.has_class(b, "key2")][0])):
        out.append({"marks": [T(x) for x in re.findall(r"<span>(.*?)</span>", c, re.S)],
                    "answers": [re.sub(r"^\d+\.\s*", "", T(x)) for x in re.findall(r"<p>(.*?)</p>", c, re.S)]})
    return out


class Words:
    """An endless word supply from one language's seeded stream; replaces a string word for word
    (page-fit's `substitute`, but the supply runs on across calls instead of restarting)."""

    def __init__(self, corpus, seed, lang):
        self.it = iter(Stream(corpus, seed, lang).words(200000).split())

    def sub(self, s):
        if not re.search(r"[A-Za-z]", s):
            return s
        return " ".join(next(self.it) for _ in s.split())


def map_strings(obj, fn, skip=("kind",)):
    if isinstance(obj, dict):
        return {k: (v if k in skip else map_strings(v, fn, skip)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [map_strings(v, fn, skip) for v in obj]
    if isinstance(obj, str):
        return fn(obj)
    return obj


def to_urdu(ch, words):
    """English chapter -> Urdu: fixed labels from LABELS_UR, every other word from the Urdu stream."""
    def fn(s):
        if s in LABELS_UR:
            return LABELS_UR[s]
        if s.startswith("Chapter "):
            return LABELS_UR["Chapter"] + s[7:]
        if ":" in s and s.split(":")[0] in LABELS_UR:   # "Worksheet: My first zone"
            a, b = s.split(":", 1)
            return LABELS_UR[a] + ": " + words.sub(b.strip())
        return words.sub(s)
    out = map_strings(ch, fn)
    for q in out["quiz"]["qs"]:
        for i, o in enumerate(q["opts"]):
            o[0] = LABELS_UR["letters"][i]
    return out


def build(out_dir):
    en = Sample("course-workbook/sample-screen.html")
    hi = Sample("indian-languages/hindi-course-workbook/sample-screen.html")
    ur = Sample("indian-languages/urdu-picture-book/sample-screen.html")
    tmpl = {"en": [parse_chapter(en, p) for p in (5, 10, 15, 20)], "hi": [parse_chapter(hi, 5)]}
    corpus = {"en": sentences([T(x) for n in range(5, 25) for x in re.findall(r"<p>(.*?)</p>", en.page(n), re.S)]),
              "hi": sentences([T(x) for n in range(5, 10) for x in re.findall(r"<p>(.*?)</p>", hi.page(n), re.S)])}
    ur_txt = [T(x) for x in re.findall(r">([^<>]*[\u0600-\u06FF][^<>]*)<", "".join(ur.pages))]
    corpus["ur"] = sentences([t for t in ur_txt if re.search(r"[۔!؟]", t)])   # whole sentences only
    keys = key_entries(en)
    cover = en.page(1)
    book = {
        "title": first(r'class="ctitle">(.*?)</div>', cover), "subtitle": first(r'class="csub">(.*?)</div>', cover),
        "author": first(r'class="cauthor">(.*?)</div>', cover), "cover_img": "img/cover.jpg",
        "copyright": [T(x) for x in re.findall(r"<p>(.*?)</p>", en.page(3), re.S)],
        "back": {"title": first(r'class="btitle">(.*?)</div>', en.page(26)),
                 "paras": [T(x) for x in re.findall(r"<p>(.*?)</p>", en.page(26), re.S)]},
        "labels": {"contents": "Contents", "key": "Answer key",
                   "key_note": first(r'<p class="note"[^>]*>(.*?)</p>', en.page(25))},
        "chapters": [], "key": [],
    }
    img_i = 0
    for ci, lang in enumerate(LANGS):
        n = ci + 1
        if lang == "ur":
            base = to_urdu(tmpl["en"][ci % 4], Words(corpus["ur"], 1000 + n, "ur"))
        else:
            base = json.loads(json.dumps(tmpl[lang][ci % len(tmpl[lang])]))
        st = Stream(corpus[lang], n, lang)
        secs = []
        for si in range(SECTIONS):
            t = base["sections"][si % 3]
            has_img = si % 3 != 2
            sec = {"num": f"{n}.{si + 1}", "title": t["title"], "paras": st.paragraphs(SEC_WORDS, 50),
                   "side": t["side"], "img": None, "cap": None}
            if has_img:
                img_i += 1
                sec["img"] = f"img/s{img_i:03d}.jpg"
                sec["cap"] = t["cap"] or base["sections"][0]["cap"]
            secs.append(sec)
        kicker_word = base["kicker"].split()[0]
        ch = dict(base, n=n, lang=lang, dir="rtl" if lang == "ur" else "ltr", kicker=f"{kicker_word} {n}",
                  running=f"{kicker_word} {n}: {base['title']}", opener_img=f"img/o{n:03d}.jpg", sections=secs)
        ch["inthis"] = [[s["num"], s["title"]] for s in secs] + [["•", base["inthis_extras"]]]
        book["chapters"].append(ch)
        k = json.loads(json.dumps(keys[ci % 4]))
        if lang != "en":
            k = map_strings(k, Words(corpus[lang], 2000 + n, lang).sub)
            if lang == "ur":
                k["marks"] = [m.split()[0] + " " + LABELS_UR["letters"]["ABCD".index(m.split()[1])] for m in keys[ci % 4]["marks"]]
            else:
                k["marks"] = keys[ci % 4]["marks"]
        book["key"].append(dict(k, title=ch["running"], lang=lang, dir=ch["dir"]))
    book["n_section_images"] = img_i
    return book


if __name__ == "__main__":
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    b = build(out)
    with open(os.path.join(out, "book.json"), "w", encoding="utf-8") as f:
        json.dump(b, f, ensure_ascii=False, indent=1)
    words = sum(len(p.split()) for c in b["chapters"] for s in c["sections"] for p in s["paras"])
    print(f"{len(b['chapters'])} chapters, {b['n_section_images']} section images, {words} section words")
