"""Read page count and link-annotation positions from a headless-Chrome PDF, stdlib only.

Chrome (Skia) writes page and annotation dictionaries as plain, uncompressed objects, so
a regex reader is enough. Every probe in our HTML is a link to https://p.invalid/<id>;
its /Rect tells which page it landed on and where (PDF points, origin bottom-left).
"""
import re
import zlib
from collections import Counter

_OBJ = re.compile(rb"(?m)^(\d+) 0 obj\s*")


def _objects(data):
    objs = {}
    marks = [(int(m.group(1)), m.end()) for m in _OBJ.finditer(data)]
    for num, start in marks:
        end = data.find(b"endobj", start)
        body = data[start:end]
        cut = body.find(b"stream")
        if cut != -1:
            body = body[:cut]
        objs[num] = body.decode("latin-1")
    return objs


def _refs(text):
    return [int(n) for n in re.findall(r"(\d+) 0 R", text)]


def read(path):
    """Return a list of pages: {'w','h','probes': [(id, x1, y1, x2, y2)]} in document order."""
    data = open(path, "rb").read()
    objs = _objects(data)
    root_pages = None
    for num, body in objs.items():
        if re.search(r"/Type\s*/Pages\b", body) and "/Parent" not in body:
            root_pages = num
    order = []

    def walk(n):
        body = objs[n]
        if re.search(r"/Type\s*/Pages\b", body):
            kids = re.search(r"/Kids\s*\[([^\]]*)\]", body).group(1)
            for k in _refs(kids):
                walk(k)
        else:
            order.append(n)

    walk(root_pages)
    pages = []
    for n in order:
        body = objs[n]
        mb = [float(v) for v in re.search(r"/MediaBox\s*\[([^\]]*)\]", body).group(1).split()]
        probes = []
        am = re.search(r"/Annots\s*(\[[^\]]*\]|\d+ 0 R)", body)
        if am:
            ann = am.group(1)
            refs = _refs(ann) if ann.startswith("[") else _refs(objs[_refs(ann)[0]])
            for r in refs:
                a = objs.get(r, "")
                u = re.search(r"/URI\s*\(https://p\.invalid/([^)]*)\)", a)
                rect = re.search(r"/Rect\s*\[([^\]]*)\]", a)
                if u and rect:
                    x1, y1, x2, y2 = [float(v) for v in rect.group(1).split()]
                    probes.append((u.group(1), x1, y1, x2, y2))
        pages.append({"w": mb[2] - mb[0], "h": mb[3] - mb[1], "probes": probes})
    return pages


def page_count(path):
    data = open(path, "rb").read()
    counts = re.findall(rb"/Type\s*/Pages\b[^>]*?/Count\s+(\d+)", data)
    n_objs = len(re.findall(rb"/Type\s*/Page\b(?!s)", data))
    top = max(int(c) for c in counts) if counts else 0
    if top != n_objs:
        raise ValueError(f"{path}: /Count {top} but {n_objs} page objects")
    return n_objs


def probe_index(pages):
    """id -> list of (page_no starting at 1, top y measured from the page top in pt)."""
    idx = {}
    for i, p in enumerate(pages, 1):
        for pid, x1, y1, x2, y2 in p["probes"]:
            idx.setdefault(pid, []).append((i, p["h"] - max(y1, y2)))
    return idx


def css_scale(path):
    """The most common scale from CSS px to Chrome's 300-per-inch device units in the page content.
    3.125 means printed at 100%; anything less means Chrome shrank the document to fit a too-wide box."""
    data = open(path, "rb").read()
    c = Counter()
    for m in re.finditer(rb"stream\r?\n", data):
        end = data.find(b"endstream", m.end())
        try:
            x = zlib.decompress(data[m.end():end])
        except zlib.error:
            continue
        for mm in re.finditer(rb"^([-\d.]+) 0 0 [-\d.]+ [-\d.]+ [-\d.]+ cm", x, re.M):
            v = mm.group(1).decode()
            if v not in (".23999999", ".24", "1"):
                c[v] += 1
    return float(c.most_common(1)[0][0]) if c else 3.125
