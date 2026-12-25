"""AC2: the fit loop - write, render, count, adjust - until the book has N to N+2 pages.

  python3 fit.py WORK RESULTS [type ...]

No AI: "write" lays out text from the theme samples' own sentences (pf/text.py), and "adjust"
is a deterministic trim or pad that stands in for the writer. The first plan uses the AC1
numbers in RESULTS/ac1_summary.json. Every render is a real Chrome render on this machine.

Choices of this prototype (not of the spec), so a reader can change them:
  TARGET      aim at N+1, the middle of N..N+2
  MAX_RENDERS 6 renders, then the book is a miss
  NOISE       a writer that misses its word target by a uniform -15%..+15% per chapter written
              (fit_bias.py adds a bias, one way on every chapter, to the same noise)
  chapters    workbook max(3, round(N/6)); how-to and case max(3, round(N/8)); picture parts round(S/4)
"""
import csv
import json
import math
import os
import random
import sys
import time

from pf import chrome, pdf, themes

AC1 = {}
MAX_RENDERS = 6
NOISE = 0.15
SIZES = (24, 60, 120)


def load(results):
    """Read the AC1 numbers the first plan is built from."""
    AC1.update(json.load(open(os.path.join(results, "ac1_summary.json"))))


def m(name, part):
    return AC1["parts"][name][part]["mean"]


class WordsBook:
    """Workbook (English or Hindi) and how-to: the writer controls words per chapter."""

    def __init__(self, name, theme, opener, fixed, ch_rule):
        self.name, self.t, self.opener, self.fixed, self.ch_rule = name, theme, opener, fixed, ch_rule
        self.wpp = m(name, "body_words_per_page")
        fixed_parts = [p for p in ("summary", "head", "tail") if p in AC1["parts"][name]]
        self.extras = sum(m(name, e) for e in ("tips", "worksheet", "mcq", "qna", "checklist") + tuple(fixed_parts))
        self.key_per_ch = m(name, "answer_key") / 6
        self.toc6 = m(name, "contents")

    def plan(self, n):
        c = self.ch_rule(n)
        while True:
            over = self.fixed + math.ceil(self.toc6 * c / 6) + math.ceil(self.key_per_ch * c)
            per_ch = (n + 1 - over) / c
            words = (per_ch - self.opener - self.extras - 0.5) * self.wpp
            if words >= 250 or c <= 1:
                return [max(100, round(words))] * c
            c -= 1

    def html(self, req_written):
        return self.t.book([(w, 100 + i) for i, w in enumerate(req_written)], probes=False)


class UnitsBook:
    """Case book (cases) and picture book (story pages): the writer adds or drops whole pages."""

    def __init__(self, name, theme, kind):
        self.name, self.t, self.kind = name, theme, kind

    def plan(self, n):
        if self.kind == "case":
            c = max(3, round(n / 8))
            ex = math.ceil(m(self.name, "extras_pdf_pages"))
            over = 4 + 1 + math.ceil(m(self.name, "contents") * c / 6) + math.ceil(m(self.name, "answer_key") * c / 6) + c * ex
            k = max(c, n + 1 - over)
            return [k // c + (1 if i < k % c else 0) for i in range(c)]
        ex = sum(m(self.name, e) for e in ("intro", "tips", "worksheet", "mcq", "qna"))
        over = 3 + 1 + 1 + math.ceil(ex) + math.ceil(m(self.name, "key"))
        return [max(4, n + 1 - over)]

    def html(self, units):
        if self.kind == "case":
            return self.t.book(units, probes=False)
        s = units[0]
        return self.t.book(s, max(1, round(s / 4)), probes=False)


def books():
    return {
        "workbook-en": WordsBook("workbook-en", themes.Workbook("en"), 1, 4, lambda n: max(3, round(n / 6))),
        "workbook-hi": WordsBook("workbook-hi", themes.Workbook("hi"), 1, 4, lambda n: max(3, round(n / 6))),
        "howto-en": WordsBook("howto-en", themes.HowTo(), 0, 4, lambda n: max(3, round(n / 8))),
        "case-en": UnitsBook("case-en", themes.CaseBook(), "case"),
        "picture-en": UnitsBook("picture-en", themes.Picture("en"), "picture"),
        "picture-ur": UnitsBook("picture-ur", themes.Picture("ur"), "picture"),
    }


def run(name, b, n, scenario, seed, log, work, rng=None, err=None):
    """One book through the loop. err(rng) is the writer's fractional miss on one chapter, drawn
    for every chapter written or rewritten; None is the exact writer. The default rng and err are
    round 1's: seed*1000+n (the same for every book) and a uniform -15%..+15%.
    Returns (renders or None, final pages, first-render pages, rewrites, units written): a rewrite is
    one chapter written again (words books) or one case or story page added (units books); units
    written counts every word (case, story page) the writer produced, the first write included."""
    rng = rng or random.Random(seed * 1000 + n)
    if err is None and scenario == "noisy":
        err = lambda r: r.uniform(-NOISE, NOISE)
    words_type = isinstance(b, WordsBook)
    req = b.plan(n)
    written = [round(w * (1 + err(rng))) if err else w for w in req]
    ptr = 0
    first = None
    rewrites, produced = 0, sum(written)
    for attempt in range(1, MAX_RENDERS + 1):
        t0 = time.perf_counter()
        html = b.html(written)
        hp = os.path.join(work, f"{name}-{n}-{scenario}{seed}-r{attempt}.html")
        pp = hp[:-5] + ".pdf"
        open(hp, "w", encoding="utf-8").write(html)
        t1 = time.perf_counter()
        secs = chrome.pdf(hp, pp)
        t2 = time.perf_counter()
        pages = pdf.page_count(pp)
        t3 = time.perf_counter()
        ok = n <= pages <= n + 2
        first = first if first is not None else pages
        log.append([name, n, scenario, seed, attempt, len(written), sum(written), pages, int(ok),
                    round(t1 - t0, 3), round(secs, 3), round(t3 - t2, 3)])
        print(*log[-1], flush=True)
        if ok:
            return attempt, pages, first, rewrites, produced
        delta = (n + 1) - pages
        c = len(written)
        if words_type:
            order = list(range(c - 1, -1, -1))
            per = [0] * c
            for j in range(abs(delta)):
                per[order[(ptr + j) % c]] += 1 if delta > 0 else -1
            ptr = (ptr + abs(delta)) % c
            for i in range(c):
                if per[i]:
                    req[i] = max(50, req[i] + round(per[i] * b.wpp))
                    written[i] = round(req[i] * (1 + err(rng))) if err else req[i]
                    rewrites += 1
                    produced += written[i]
        elif b.kind == "case":
            order = list(range(c - 1, -1, -1))
            for j in range(abs(delta)):
                i = order[(ptr + j) % c]
                written[i] = max(1, written[i] + (1 if delta > 0 else -1))
            ptr = (ptr + abs(delta)) % c
            rewrites += max(0, delta)
            produced += max(0, delta)
        else:
            rewrites += max(0, delta)
            produced += max(0, delta)
            written[0] = max(4, written[0] + delta)
    return None, pages, first, rewrites, produced


def main():
    work, results = sys.argv[1], sys.argv[2]
    only = sys.argv[3:]
    os.makedirs(work, exist_ok=True)
    load(results)
    log, res = [], []
    for name, b in books().items():
        if only and name not in only:
            continue
        runs = [("exact", 0)] + ([("noisy", s) for s in (1, 2, 3)] if isinstance(b, WordsBook) else [])
        for n in SIZES:
            for scenario, seed in runs:
                got, pages, first, _, _ = run(name, b, n, scenario, seed, log, work)
                mine = [r for r in log if r[:4] == [name, n, scenario, seed]]
                res.append([name, n, scenario, seed, got if got else f"miss after {MAX_RENDERS}", pages, first,
                            round(sum(r[10] for r in mine), 2), round(max(r[10] for r in mine), 2)])

    suffix = ("-" + "-".join(only)) if only else ""
    with open(os.path.join(results, f"ac2_renders{suffix}.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(RENDER_HEADER)
        w.writerows(log)
    with open(os.path.join(results, f"ac2_books{suffix}.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["book", "ordered_N", "scenario", "seed", "renders_needed", "final_pages", "first_render_pages",
                    "chrome_s_total", "chrome_s_slowest"])
        w.writerows(res)
    for r in res:
        print(*r)


RENDER_HEADER = ["book", "ordered_N", "scenario", "seed", "render", "chapters_or_units", "body_words_or_units",
                 "pdf_pages", "in_N_to_N+2", "build_html_s", "chrome_render_s", "count_pages_s"]

if __name__ == "__main__":
    main()
