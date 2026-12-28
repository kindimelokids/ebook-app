"""Q3: the embedded font names of each PDF, subset prefix removed.  usage: python fonts_used.py A.pdf [B.pdf ...]"""
import json
import re
import sys

from pypdf import PdfReader


def fonts(path):
    names = set()
    for page in PdfReader(path).pages:
        res = page.get("/Resources") or {}
        for f in (res.get("/Font") or {}).values():
            names.add(re.sub(r"^[A-Z]{6}\+", "", str(f.get_object().get("/BaseFont", "")).lstrip("/")))
    return sorted(names)


print(json.dumps({p.rsplit("/", 1)[-1]: fonts(p) for p in sys.argv[1:]}, indent=1))
