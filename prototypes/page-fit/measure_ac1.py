"""AC1: words per page of body text, and pages taken by each extra, from rendered PDFs.

  python3 measure_ac1.py WORK RESULTS

WORK gets the HTML and PDFs; RESULTS gets the CSVs and ac1_summary.json the fit loop reads.
Every number comes from a Chrome render on the machine that runs this.
"""
import csv
import json
import os
import statistics as S
import sys
import time

from pf import chrome, pdf, themes
from pf.text import Stream

WORK, RESULTS = sys.argv[1], sys.argv[2]
os.makedirs(WORK, exist_ok=True)
os.makedirs(RESULTS, exist_ok=True)
EXTRAS = ("tips", "worksheet", "mcq", "qna", "checklist")


def render(name, html):
    h = os.path.join(WORK, name + ".html")
    p = os.path.join(WORK, name + ".pdf")
    open(h, "w", encoding="utf-8").write(html)
    secs = chrome.pdf(h, p)
    return pdf.read(p), secs


def write_csv(name, header, rows):
    with open(os.path.join(RESULTS, name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


def pos(theme, idx, pid, pages):
    """Position of a probe in pages of the flowing text area: 2.25 = a quarter down page 3."""
    pg, top = idx[pid][0]
    h = pages[pg - 1]["h"]
    return (pg - 1) + (top - theme.MT) / (h - theme.MT - theme.MB)


def extent(theme, idx, pid, pages):
    return pos(theme, idx, pid + ".e", pages) - pos(theme, idx, pid + ".s", pages)


summary = {"chrome": chrome.version(), "measured": time.strftime("%Y-%m-%d %H:%M:%S %z")}

# --- A. Plain body text: every word is a probe, so each page's words are counted exactly. -------
body_rows = []
variants = [("workbook-en", themes.Workbook("en")), ("workbook-hi", themes.Workbook("hi")), ("howto-en", themes.HowTo())]
for name, th in variants:
    for delta in (-1.0, 0.0, 1.0):
        seeds = (1, 2, 3) if delta == 0 else (1,)
        for seed in seeds:
            pages, secs = render(f"body-{name}-{delta:+.0f}-s{seed}", th.body_only(6000, seed, delta))
            counts = [sum(1 for p in pg["probes"] if p[0].startswith("w")) for pg in pages]
            for i, c in enumerate(counts, 1):
                body_rows.append([name, th.body_size(delta), seed, i, c, "last" if i == len(counts) else "full"])
write_csv("ac1_body_words.csv", ["theme", "body_pt", "seed", "page", "words", "page_kind"], body_rows)
for name, th in variants:
    for delta in (-1.0, 0.0, 1.0):
        full = [r[4] for r in body_rows if r[0] == name and r[1] == th.body_size(delta) and r[5] == "full"]
        summary.setdefault("body", {})[f"{name}@{th.body_size(delta)}pt"] = {
            "pages": len(full), "mean": round(S.mean(full), 1), "min": min(full), "max": max(full)}

# --- B. Picture-book story pages: how many words the text zone takes, per line count. --------
story_rows = []
for name, th, kmax, lh in (("picture-en", themes.Picture("en"), 40, 24 * 1.42), ("picture-ur", themes.Picture("ur"), 30, 24 * 2.85)):
    texts, meta = [], []
    for seed in (1, 2, 3):
        st = Stream(th.corpus, seed, th.lang)
        for k in range(1, kmax + 1):
            texts.append(st.words(k))
            meta.append((seed, k))
    pages, secs = render(f"story-{name}", th.story_test(texts))
    idx = pdf.probe_index(pages)
    for i, (seed, k) in enumerate(meta):
        (pa, ya) = idx[f"t{i}.a"][0]
        if f"t{i}.z" not in idx:  # the last word lies below the page edge: clipped, no annotation
            story_rows.append([name, seed, k, len(texts[i]), 99, "clipped", 0])
            continue
        (pz, yz) = idx[f"t{i}.z"][0]
        lines = round((yz - ya) / lh) + 1
        story_rows.append([name, seed, k, len(texts[i]), lines, round(yz / 72, 3), pz - pa])
write_csv("ac1_story_lines.csv", ["theme", "seed", "words", "chars", "lines", "last_line_top_in", "page_spill"], story_rows)
for name, limit in (("picture-en", 3), ("picture-ur", 2)):
    rows = [r for r in story_rows if r[0] == name]
    fits = [r[2] for r in rows if all(x[4] <= limit for x in rows if x[2] == r[2])]
    maxk = max(k for k in fits if all(kk in fits for kk in range(1, k + 1)))
    per_line = [r[2] / r[4] for r in rows if 2 <= r[4] < 99]
    summary.setdefault("story", {})[name] = {"line_limit": limit, "max_words_all_seeds": maxk,
                                             "words_per_line_mean": round(S.mean(per_line), 1)}

# --- C. Books of six chapters: body pages per chapter, each extra, contents and answer key. --
ext_rows = []
books = [
    ("workbook-en", themes.Workbook("en"), lambda t: t.book([(1200, s) for s in range(1, 7)]), 1200),
    ("workbook-hi", themes.Workbook("hi"), lambda t: t.book([(1200, s) for s in range(1, 7)]), 1200),
    ("howto-en", themes.HowTo(), lambda t: t.book([(600, s) for s in range(1, 7)]), 600),
    ("case-en", themes.CaseBook(), lambda t: t.book([4] * 6), None),
]
for name, th, make, words in books:
    pages, secs = render(f"mix-{name}", make(th))
    idx = pdf.probe_index(pages)
    for c in range(6):
        for e in EXTRAS:
            ext_rows.append([name, c + 1, e, round(extent(th, idx, f"c{c}.{e}", pages), 3)])
        if words:
            b = extent(th, idx, f"c{c}.body", pages)
            ext_rows.append([name, c + 1, "body", round(b, 3)])
            ext_rows.append([name, c + 1, "body_words_per_page", round(words / b, 1)])
            for part in ("summary", "head", "tail"):
                if f"c{c}.{part}.s" in idx:
                    ext_rows.append([name, c + 1, part, round(extent(th, idx, f"c{c}.{part}", pages), 3)])
            first, after = (f"c{c}.opener.s", f"c{c + 1}.opener.s") if f"c{c}.opener.s" in idx else (f"c{c}.head.s", f"c{c + 1}.head.s")
            nxt = idx[after][0][0] if after in idx else idx["key.s"][0][0]
            ext_rows.append([name, c + 1, "chapter_pdf_pages", nxt - idx[first][0][0]])
        else:
            ext_rows.append([name, c + 1, "extras_pdf_pages", idx[f"c{c}.checklist.e"][0][0] - idx[f"c{c}.tips.s"][0][0] + 1])
    ext_rows.append([name, 0, "contents", round(extent(th, idx, "toc", pages), 3)])
    ext_rows.append([name, 0, "answer_key", round(extent(th, idx, "key", pages), 3)])
    ext_rows.append([name, 0, "total_pdf_pages", len(pages)])
    summary.setdefault("mix_render_s", {})[name] = round(secs, 2)
for name, th in (("picture-en", themes.Picture("en")), ("picture-ur", themes.Picture("ur"))):
    pages, secs = render(f"mix-{name}", th.book(32, 8))
    idx = pdf.probe_index(pages)
    for e in ("intro",) + EXTRAS[:4] + ("key", "toc"):
        ext_rows.append([name, 0, e, round(extent(th, idx, e, pages), 3)])
    ext_rows.append([name, 0, "total_pdf_pages", len(pages)])
write_csv("ac1_extras.csv", ["theme", "chapter", "part", "pages_or_value"], ext_rows)


def col(name, part):
    return [r[3] for r in ext_rows if r[0] == name and r[2] == part]


for name, *_ in books + [("picture-en",), ("picture-ur",)]:
    d = {}
    for part in ("body", "body_words_per_page", "summary", "head", "tail", "chapter_pdf_pages", "extras_pdf_pages", "intro", "key") + EXTRAS + ("contents", "answer_key", "toc"):
        v = col(name, part)
        if v:
            d[part] = {"mean": round(S.mean(v), 3), "min": min(v), "max": max(v)}
    d["total_pdf_pages"] = col(name, "total_pdf_pages")[0]
    summary.setdefault("parts", {})[name] = d

# --- D. Calibration: the samples' own text, re-flowed, against the samples' hand-made pages. --
cal = []
wb = themes.Workbook("en")
pages, _ = render("cal-workbook-en", wb.book([(None, 0)] * 4))
cal.append(["workbook-en", 26, len(pages)])
ht = themes.HowTo()
pages, _ = render("cal-howto-en", ht.book([(None, 0)] * 3))
cal.append(["howto-en", 25, len(pages)])
cb = themes.CaseBook()
pages, _ = render("cal-case-en", cb.book([4, 4, 3]))
cal.append(["case-en", 24, len(pages)])
pb = themes.Picture("en")
pages, _ = render("cal-picture-en", pb.book(16, 4))
cal.append(["picture-en", 25, len(pages)])
write_csv("ac1_calibration.csv", ["theme", "sample_pages_hand_made", "same_content_reflowed_pages"], cal)
summary["calibration"] = cal

json.dump(summary, open(os.path.join(RESULTS, "ac1_summary.json"), "w"), indent=1, ensure_ascii=False)
print(json.dumps(summary, indent=1, ensure_ascii=False))
