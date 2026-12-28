"""Q5: per PDF, the catalog's /ViewerPreferences /Direction and /Lang, and pages 1-2's TrimBox in the MediaBox.
usage: python r2l_read.py G1.pdf [G2.pdf ...] -> JSON. Bleed side = the side where TrimBox is inset from MediaBox."""
import json
import sys

from pypdf import PdfReader


def side(page):
    m = [float(x) for x in page.mediabox]; t = [float(x) for x in page.trimbox]
    left, right = t[0] - m[0], m[2] - t[2]
    return {"trim": [round(x, 2) for x in t], "media": [round(x, 2) for x in m],
            "bleed_outside": "left" if left > right else "right" if right > left else "none",
            "binding": "right" if left > right else "left" if right > left else "?"}


out = {}
for p in sys.argv[1:]:
    r = PdfReader(p); root = r.trailer["/Root"]
    vp = root.get("/ViewerPreferences")
    out[p.rsplit("/", 1)[-1]] = {"Direction": str(vp.get_object().get("/Direction")) if vp else None,
                                 "Lang": str(root.get("/Lang")), "pages": len(r.pages),
                                 "page1": side(r.pages[0]), "page2": side(r.pages[1])}
print(json.dumps(out, indent=1))
