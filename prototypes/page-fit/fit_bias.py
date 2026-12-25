"""The fit loop again, with a writer biased one way (cards p4-03-page-fit.m1-round-1-findings, .m2-gathered).

  python3 fit_bias.py WORK RESULTS [bias ...]

No AI. The writer is simulated: on every chapter (case part, story page) it writes
round(target * (1 + bias + u)) words, u a uniform -15%..+15% (round 1's noise), drawn from a
random.Random seeded per book: crc32("<book>|<N>|<bias>|<seed>"), seeds 1-3. At bias +-15% every
chapter misses the same way (u never takes it past zero). Every render is a real Chrome render.

1. Words books (workbook English and Hindi, how-to): fit.py's loop unchanged, only the writer is new.
   A rewrite is one chapter written again.
2. Units books (case, picture): their page count does not depend on the words written (case pages
   and story pages are fixed boxes), so the loop runs once, with the exact writer. A rewrite there
   is one case or story page added.
3. What a biased writer costs those books instead: each case part (story page) is checked against
   its box, AC3 rule 2, and one that is over is written again with a target 15% shorter (SHRINK), at
   most 3 times. Targets are the Phase 3 sample's own lengths, the cases and stories cycled.
   Case parts: Chrome's layout (--dump-dom); story pages: lines counted from PDF probes (as AC1).
   Each case book draws its words from its own place in a fixed word pool (crc32 of
   "<book>|<N>|<bias>|<seed>|case|w<draw>"), so any subset of biases gives the same counts; it runs
   with WORD_DRAWS draws of words (the same length errors) to show the spread the words cause;
   draw 0 is the headline.

Choices of this prototype (not of the spec): the bias list, SHRINK, MAX_PART_REWRITES, the targets.
"""
import csv
import json
import os
import random
import re
import sys
import time
import zlib

import fit
from pf import chrome, machine, pdf, themes
from pf import html as H
from pf.text import Stream

BIASES = (-0.25, -0.15, -0.10, -0.05, 0.0, 0.05, 0.10, 0.15, 0.25)
SEEDS = (1, 2, 3)
SHRINK = 0.85
MAX_PART_REWRITES = 3
WORD_DRAWS = 5
POOL_WORDS = 20000
WORDS_BOOKS = ("workbook-en", "workbook-hi", "howto-en")
STORY = {"picture-en": (3, 24 * 1.42), "picture-ur": (2, 24 * 2.85)}  # line limit, line height (pt), as AC1


def label(bias):
    return f"bias{round(bias * 100):+d}"


def book_rng(name, n, bias, seed):
    return random.Random(zlib.crc32(f"{name}|{n}|{label(bias)}|{seed}".encode()))


def writer(bias):
    return lambda r: bias + r.uniform(-fit.NOISE, fit.NOISE)


def write_csv(results, name, header, rows):
    with open(os.path.join(results, name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


# --- 3a. Case parts in the Phase 3 page, checked in Chrome's layout, one file for every book. -----
CASE_JS = """
<pre id="out"></pre><script>
const W = %s, JOBS = %s, SHRINK = %s;
let off = 0;
function take(k){ const r = []; for (let j = 0; j < k; j++) { r.push(W[off]); off = (off + 1) %% W.length; } return r; }
const parts = [...document.querySelectorAll('.part')];
const over = p => p.scrollHeight > p.clientHeight;
// Per part: [rewrites (errs.length = still over), words at the first write, words in its rewrites].
const out = JOBS.map(([start, cases]) => { off = start; return cases.map(c => c.map(([items, errs], i) => {
  const box = parts[i].children[1];
  let first = 0, again = 0;
  for (let k = 0; k < errs.length; k++) {
    const f = Math.pow(SHRINK, k) * (1 + errs[k]);
    let li = '', n = 0;
    for (const w of items) { const m = Math.max(1, Math.round(w * f)); n += m; li += '<li>' + take(m).join(' ') + '</li>'; }
    if (k === 0) first = n; else again += n;
    box.innerHTML = '<ul>' + li + '</ul>';
    if (!over(parts[i])) return [k, first, again];
  }
  return [errs.length, first, again];
}));});
document.getElementById('out').textContent = JSON.stringify(out);
</script>"""


def case_parts(work, units, biases):
    cb = themes.CaseBook()
    shapes = cb.sample_shapes()
    words = Stream(cb.corpus, 11).words(POOL_WORDS).split()
    jobs, keys = [], []
    for n in fit.SIZES:
        for bias in biases:
            for seed in SEEDS:
                rng = book_rng("case-en", n, bias, seed)
                err = writer(bias)
                cases = [[[items, [err(rng) for _ in range(MAX_PART_REWRITES + 1)]]
                          for items in shapes[c % len(shapes)]] for c in range(units[("case-en", n)])]
                for draw in range(WORD_DRAWS):
                    start = zlib.crc32(f"case-en|{n}|{label(bias)}|{seed}|case|w{draw}".encode()) % len(words)
                    jobs.append([start, cases])
                    keys.append((n, bias, seed, draw))
    # Control: the sample's own lengths, written exactly, must all fit at the first write.
    jobs.append([0, [[[items, [0.0]] for items in s] for s in shapes]])
    page = re.sub(r'<a class="pf-pb[^>]*></a>', "", cb.case_page([["x"]] * 7))
    hp = os.path.join(work, "case-parts.html")
    open(hp, "w", encoding="utf-8").write(themes.doc(cb.s.css, page + CASE_JS % (json.dumps(words), json.dumps(jobs), SHRINK), "en"))
    out, secs = chrome.dump_dom(hp)
    res = json.loads(re.search(r'<pre id="out">(.*?)</pre>', out, re.S).group(1).replace("&quot;", '"'))
    control = res.pop()
    assert all(p[0] == 0 for c in control for p in c), f"a sample case does not fit its own page: {control}"
    rows = []
    for (n, bias, seed, draw), book in zip(keys, res):
        flat = [p for case in book for p in case]
        over = [p for p in flat if p[0] > 0]
        rows.append(["case-en", n, label(bias), seed, draw, len(book), len(flat), len(over),
                     sum(min(p[0], MAX_PART_REWRITES) for p in flat), sum(1 for p in flat if p[0] > MAX_PART_REWRITES),
                     sum(1 for case in book if any(p[0] for p in case)), sum(p[1] for p in flat),
                     sum(p[2] for p in flat), sum(p[1] for p in over)])
    return rows, secs


class Pool:
    """Consecutive, different texts from one seeded stream (Stream.words(n) always starts at its start)."""

    def __init__(self, stream, size=40000):
        self.w, self.off = stream.words(size).split(), 0

    def take(self, k):
        if self.off + k > len(self.w):
            self.off = 0
        out = self.w[self.off:self.off + k]
        self.off += k
        return " ".join(out)


# --- 3b. Story pages, lines counted from PDF probes; one render per language, bias and round. ------
def story_pages(work, units, biases):
    rows, secs_all = [], 0.0
    for name, (limit, lh) in STORY.items():
        th = themes.Picture(name[-2:])
        targets = [len(H.text_of(x).split()) for x in re.findall(r'<p class="story">(.*?)</p>', "".join(th.story), re.S)]
        for bias in biases:
            books = []  # (n, seed, rng, stream, [state per page: target, rewrites, done, first words, rewrite words])
            for n in fit.SIZES:
                for seed in SEEDS:
                    books.append((n, seed, book_rng(name, n, bias, seed), Pool(Stream(th.corpus, seed, th.lang)),
                                  [[targets[i % len(targets)], 0, False, 0, 0] for i in range(units[(name, n)])]))
            err = writer(bias)
            for rnd in range(MAX_PART_REWRITES + 1):
                pending = [(b, p) for b in books for p in b[4] if not p[2]]
                if not pending:
                    break
                lens = [max(1, round(p[0] * SHRINK ** p[1] * (1 + err(b[2])))) for b, p in pending]
                texts = [b[3].take(k) for (b, _), k in zip(pending, lens)]
                for (_, p), k in zip(pending, lens):
                    p[3 if rnd == 0 else 4] += k
                hp = os.path.join(work, f"story-{name}-{label(bias)}-r{rnd}.html")
                pp = hp[:-5] + ".pdf"
                open(hp, "w", encoding="utf-8").write(th.story_test(texts))
                secs_all += chrome.pdf(hp, pp)
                idx = pdf.probe_index(pdf.read(pp))
                for i, (b, p) in enumerate(pending):
                    pa, ya = idx[f"t{i}.a"][0]
                    fits = f"t{i}.z" in idx and idx[f"t{i}.z"][0][0] == pa and \
                        round((idx[f"t{i}.z"][0][1] - ya) / lh) + 1 <= limit
                    if fits:
                        p[2] = True
                    elif rnd < MAX_PART_REWRITES:
                        p[1] += 1
                    else:
                        p[1] += 1  # still over after the last rewrite
            for n, seed, _, _, pages in books:
                ks = [p[1] for p in pages]
                rows.append([name, n, label(bias), seed, 0, len(pages), len(pages), sum(1 for k in ks if k > 0),
                             sum(min(k, MAX_PART_REWRITES) for k in ks), sum(1 for p in pages if not p[2]),
                             sum(1 for k in ks if k > 0), sum(p[3] for p in pages), sum(p[4] for p in pages),
                             sum(p[3] for p in pages if p[1] > 0)])
    return rows, secs_all


def main():
    work, results = sys.argv[1], sys.argv[2]
    biases = tuple(float(b) for b in sys.argv[3:]) or BIASES
    os.makedirs(work, exist_ok=True)
    fit.load(results)
    started = time.strftime("%Y-%m-%d %H:%M:%S %z")
    books = fit.books()
    log, res, units = [], [], {}

    # 1. Words books, biased.
    for name in WORDS_BOOKS:
        b = books[name]
        for n in fit.SIZES:
            for bias in biases:
                for seed in SEEDS:
                    got, pages, first, rewrites, produced = fit.run(name, b, n, label(bias), seed, log, work,
                                                                    rng=book_rng(name, n, bias, seed), err=writer(bias))
                    mine = [r for r in log if r[:4] == [name, n, label(bias), seed]]
                    chapters = mine[0][5]
                    res.append([name, n, label(bias), seed, got or f"miss after {fit.MAX_RENDERS}", pages, first,
                                chapters, rewrites, chapters + rewrites, mine[-1][6], produced,
                                round(sum(r[10] for r in mine), 2)])
    # 2. Units books, once: the bias does not reach their page count.
    for name in ("case-en", "picture-en", "picture-ur"):
        for n in fit.SIZES:
            got, pages, first, rewrites, produced = fit.run(name, books[name], n, "any", 0, log, work)
            mine = [r for r in log if r[:4] == [name, n, "any", 0]]
            units[(name, n)] = mine[-1][6]
            res.append([name, n, "any", 0, got or f"miss after {fit.MAX_RENDERS}", pages, first,
                        mine[0][6], rewrites, mine[0][6] + rewrites, mine[-1][6], produced,
                        round(sum(r[10] for r in mine), 2)])
    # 3. Case parts and story pages under the same biases.
    case_rows, case_secs = case_parts(work, units, biases)
    story_rows, story_secs = story_pages(work, units, biases)

    write_csv(results, "ac2_bias_renders.csv", fit.RENDER_HEADER, log)
    write_csv(results, "ac2_bias_books.csv",
              ["book", "ordered_N", "writer", "seed", "renders_needed", "final_pages", "first_render_pages",
               "chapters_or_units_first_write", "rewrites", "writer_calls", "final_words_or_units",
               "words_or_units_written", "chrome_s_total"], res)
    write_csv(results, "ac2_bias_parts.csv",
              ["book", "ordered_N", "writer", "seed", "word_draw", "cases_or_story_pages", "parts_or_pages_checked",
               "parts_or_pages_over_at_first_write", "rewrites", "still_over_after_3", "cases_or_pages_with_a_rewrite",
               "words_first_write", "words_in_rewrites", "first_write_words_of_parts_over"],
              case_rows + story_rows)
    json.dump({"machine": machine.info(), "started": started, "finished": time.strftime("%Y-%m-%d %H:%M:%S %z"),
               "biases": list(biases), "noise": fit.NOISE, "seeds": list(SEEDS), "shrink": SHRINK,
               "max_part_rewrites": MAX_PART_REWRITES, "word_draws": WORD_DRAWS, "pool_words": POOL_WORDS,
               "case_dump_dom_s": round(case_secs, 2),
               "story_chrome_s": round(story_secs, 2)},
              open(os.path.join(results, "ac2_bias_summary.json"), "w"), indent=1)
    for r in res + case_rows + story_rows:
        print(*r)


if __name__ == "__main__":
    main()
