"""Q5, added after the first results: the outside (bleed) edge of every page of each PDF.
usage: python r2l_all_pages.py G1.pdf [...] -> {"G1.pdf": ["left", "right", ...]}"""
import json
import sys

from pypdf import PdfReader

out = {}
for p in sys.argv[1:]:
    s = []
    for pg in PdfReader(p).pages:
        m = [float(x) for x in pg.mediabox]; t = [float(x) for x in pg.trimbox]
        s.append("left" if t[0] - m[0] > m[2] - t[2] else "right")
    out[p.rsplit("/", 1)[-1]] = s
print(json.dumps(out))
