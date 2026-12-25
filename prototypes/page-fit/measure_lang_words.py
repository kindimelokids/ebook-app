"""Words in the Hindi and Urdu samples against the same text in English (round-1 Low 4).

  python3 measure_lang_words.py RESULTS

Where a language sample lacks a part, pf/themes.py uses the English part with each word replaced,
keeping the English word count. This counts, for the parts both samples have, how many words the
translation takes against the English, so the direction of that substitution's error is known.
No Chrome: word counts only (whitespace-separated, as everywhere in this prototype).
"""
import csv
import os
import re
import sys

from pf import html as H
from pf import themes

RESULTS = sys.argv[1]


def wc(fragment):
    return len(H.text_of(fragment).split())


rows = []
en, hi = themes.Workbook("en"), themes.Workbook("hi")
pairs = [("opener", en.openers[0], hi.openers[0]), ("summary", en.summary[0], hi.summary[0])]
pairs += [(f"section {i + 1}", a, b) for i, (a, b) in enumerate(zip(en.sec_img[:2] + en.sec_noimg[:1], hi.sec_img + hi.sec_noimg))]
pairs += [(k, en.extras[0][k], hi.extras[0][k]) for k in ("tips", "worksheet", "mcq", "qna", "checklist")]
rows += [["workbook chapter 1", "hi", part, wc(a), wc(b)] for part, a, b in pairs]

pe, pu = themes.Picture("en"), themes.Picture("ur")
story = lambda th: re.findall(r'<p class="story">(.*?)</p>', "".join(th.story), re.S)
rows += [["picture story", "ur", f"story page {i + 1}", wc(a), wc(b)] for i, (a, b) in enumerate(zip(story(pe), story(pu)))]
rows += [["picture back cover", "ur", "back cover", wc(pe.back), wc(pu.back)]]

for lang in ("hi", "ur"):
    e = sum(r[3] for r in rows if r[1] == lang)
    t = sum(r[4] for r in rows if r[1] == lang)
    rows.append(["total", lang, f"{sum(1 for r in rows if r[1] == lang)} parts", e, t])
with open(os.path.join(RESULTS, "lang_word_counts.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["sample", "language", "part", "english_words", "translation_words"])
    w.writerows(rows)
for r in rows:
    print(*r)
