"""Q1: read one PDF and report what the print rules ask about, mechanically.

usage: python check_pdf.py FILE.pdf RENDER_DIR_72DPI OUT.json
RENDER_DIR_72DPI holds p<N>.png of every page at 72 dpi (raster.swift), for the inked area (margins).
Nothing is graded here: grade.py compares this JSON with the quoted rules.
"""
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image
from pypdf import PdfReader
from pypdf.generic import ContentStream

IDENT = [1, 0, 0, 1, 0, 0]


def mul(m, n):
    """m then n (PDF row-vector order)."""
    a, b, c, d, e, f = m
    A, B, C, D, E, F = n
    return [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F]


def num(x):
    return [float(v) for v in x]


def box(page, key):
    v = page.get(key)
    return [round(float(x), 2) for x in v] if v is not None else None


def font_info(fobj):
    f = fobj.get_object()
    sub, base = str(f.get("/Subtype")), str(f.get("/BaseFont", ""))
    desc = None
    if sub == "/Type0":
        desc = f["/DescendantFonts"][0].get_object().get("/FontDescriptor")
    elif sub != "/Type3":
        desc = f.get("/FontDescriptor")
    desc = desc.get_object() if desc is not None else {}
    files = [k for k in ("/FontFile", "/FontFile2", "/FontFile3") if k in desc]
    return {"base": base, "subtype": sub,
            "embedded": bool(files) or sub == "/Type3",   # a Type3 font's glyphs are drawn in the file itself
            "file": files[0] if files else ("glyph procedures" if sub == "/Type3" else None),
            "subset": bool(re.match(r"^/[A-Z]{6}\+", base))}


class Walker:
    def __init__(self, reader):
        self.reader = reader
        self.fonts = {}
        self.spaces = Counter()          # colour space -> number of operators that set it
        self.text = []                   # (effective size pt, fill space, fill values)
        self.images = []
        self.alpha = Counter()
        self.shadings = Counter()
        self.seen_forms = set()

    def cs_name(self, res, name):
        if name in ("/DeviceRGB", "/DeviceCMYK", "/DeviceGray", "/Pattern"):
            return name[1:]
        cs = res.get("/ColorSpace", {}).get_object().get(name) if res.get("/ColorSpace") is not None else None
        return self.describe(cs)

    def describe(self, cs):
        if cs is None:
            return "unknown"
        cs = cs.get_object()
        if isinstance(cs, list) or hasattr(cs, "__getitem__") and not isinstance(cs, (str, bytes)) and not hasattr(cs, "keys"):
            kind = str(cs[0])
            if kind == "/ICCBased":
                return f"ICCBased(N={cs[1].get_object().get('/N')})"
            if kind == "/Indexed":
                return f"Indexed({self.describe(cs[1])})"
            return kind[1:]
        return str(cs)[1:] if str(cs).startswith("/") else str(cs)

    def run(self, data, res, ctm, depth=0):
        res = res.get_object() if res is not None else {}
        ops = ContentStream(data, self.reader).operations
        stack = []
        g = {"ctm": ctm, "fill": ("DeviceGray", (0.0,)), "stroke": ("DeviceGray", (0.0,)), "font": None, "size": 0,
             "tm": IDENT, "tlm": IDENT, "leading": 0}
        for operands, op in ops:
            op = op.decode() if isinstance(op, bytes) else op
            if op == "q":
                stack.append(dict(g))
            elif op == "Q" and stack:
                g = stack.pop()
            elif op == "cm":
                g["ctm"] = mul(num(operands), g["ctm"])
            elif op in ("rg", "RG"):
                key = "fill" if op == "rg" else "stroke"
                g[key] = ("DeviceRGB", tuple(num(operands)))
                self.spaces["DeviceRGB"] += 1
            elif op in ("k", "K"):
                g["fill" if op == "k" else "stroke"] = ("DeviceCMYK", tuple(num(operands)))
                self.spaces["DeviceCMYK"] += 1
            elif op in ("g", "G"):
                g["fill" if op == "g" else "stroke"] = ("DeviceGray", tuple(num(operands)))
                self.spaces["DeviceGray"] += 1
            elif op in ("cs", "CS"):
                name = self.cs_name(res, str(operands[0]))
                g["fill" if op == "cs" else "stroke"] = (name, ())
                self.spaces[name] += 1
            elif op in ("sc", "scn", "SC", "SCN"):
                key = "fill" if op in ("sc", "scn") else "stroke"
                vals = tuple(float(v) for v in operands if not str(v).startswith("/"))
                g[key] = (g[key][0], vals)
            elif op == "gs":
                gs = res["/ExtGState"][operands[0]].get_object()
                for k in ("/CA", "/ca"):
                    if k in gs and float(gs[k]) < 1:
                        self.alpha[f"{k}<1"] += 1
                if "/SMask" in gs and str(gs["/SMask"]) != "/None":
                    self.alpha["ExtGState SMask"] += 1
                if "/BM" in gs and str(gs["/BM"]) not in ("/Normal", "/Compatible"):
                    self.alpha[f"blend {gs['/BM']}"] += 1
            elif op == "sh":
                sh = res["/Shading"][operands[0]].get_object()
                self.shadings[self.describe(sh.get("/ColorSpace"))] += 1
            elif op == "BT":
                g["tm"] = g["tlm"] = IDENT
            elif op == "Tf":
                g["font"], g["size"] = str(operands[0]), float(operands[1])
                fdict = res["/Font"][operands[0]]
                fi = font_info(fdict)
                self.fonts[fi["base"]] = fi
            elif op == "TL":
                g["leading"] = float(operands[0])
            elif op == "Tm":
                g["tm"] = g["tlm"] = num(operands)
            elif op in ("Td", "TD"):
                tx, ty = num(operands)
                g["tm"] = g["tlm"] = mul([1, 0, 0, 1, tx, ty], g["tlm"])
            elif op == "T*":
                g["tm"] = g["tlm"] = mul([1, 0, 0, 1, 0, -g["leading"]], g["tlm"])
            elif op in ("Tj", "TJ", "'", '"'):
                m = mul(g["tm"], g["ctm"])
                eff = g["size"] * math.sqrt(abs(m[0] * m[3] - m[1] * m[2]))
                self.text.append((round(eff, 2), g["fill"][0], tuple(round(v, 4) for v in g["fill"][1])))
            elif op == "Do":
                x = res["/XObject"][operands[0]].get_object()
                sub = x.get("/Subtype")
                if sub == "/Image":
                    m = g["ctm"]
                    wpt, hpt = math.hypot(m[0], m[1]), math.hypot(m[2], m[3])
                    w, h = int(x["/Width"]), int(x["/Height"])
                    self.images.append({
                        "pixels": f"{w}x{h}", "placed_mm": f"{wpt / 72 * 25.4:.1f}x{hpt / 72 * 25.4:.1f}",
                        "ppi": round(min(w / (wpt / 72), h / (hpt / 72)), 1) if wpt and hpt else None,
                        "filter": str(x.get("/Filter")), "colour_space": self.describe(x.get("/ColorSpace")),
                        "bits": int(x.get("/BitsPerComponent", 0)), "smask": "/SMask" in x})
                    if "/SMask" in x:
                        self.alpha["image SMask"] += 1
                elif sub == "/Form" and depth < 8:
                    if "/Group" in x and str(x["/Group"].get_object().get("/S")) == "/Transparency":
                        self.alpha["form transparency group"] += 1
                    fm = num(x.get("/Matrix", IDENT))
                    self.run(x, x.get("/Resources", res), mul(fm, g["ctm"]), depth + 1)


def inked(png, media, trim):
    """Distance of the inked area (any pixel darker than 250 in any channel) to each trim edge, in inches."""
    a = np.asarray(Image.open(png).convert("RGB"))
    ink = (a < 250).any(axis=2)
    if not ink.any():
        return None
    s = a.shape[1] / (media[2] - media[0])        # px per pt
    rows, cols = np.where(ink.any(axis=1))[0], np.where(ink.any(axis=0))[0]
    x0, x1 = cols[0] / s + media[0], (cols[-1] + 1) / s + media[0]
    top, bottom = rows[0] / s, (rows[-1] + 1) / s
    y1, y0 = media[3] - top, media[3] - bottom      # PDF y grows upwards
    tx0, ty0, tx1, ty1 = trim
    return {"left": round((x0 - tx0) / 72, 3), "right": round((tx1 - x1) / 72, 3),
            "top": round((ty1 - y1) / 72, 3), "bottom": round((y0 - ty0) / 72, 3)}


def main(pdf, renders, out):
    r = PdfReader(pdf)
    w = Walker(r)
    pages = []
    root = r.trailer["/Root"]
    info = r.metadata or {}
    for i, p in enumerate(r.pages, start=1):
        media = box(p, "/MediaBox")
        trim = box(p, "/TrimBox") or media
        contents = p.get_contents()
        if contents is not None:
            w.run(contents, p.get("/Resources"), IDENT)
        if "/Group" in p and str(p["/Group"].get_object().get("/S")) == "/Transparency":
            w.alpha["page transparency group"] += 1
        res = p.get("/Resources") or {}
        for f in (res.get("/Font") or {}).values():  # fonts listed but maybe unused are reported too
            fi = font_info(f)
            w.fonts.setdefault(fi["base"], fi)
        pages.append({"page": i, "media": media, "trim": box(p, "/TrimBox"), "bleed": box(p, "/BleedBox"),
                      "crop": box(p, "/CropBox"), "annots": len(p.get("/Annots") or []),
                      "ink_to_trim_in": inked(Path(renders) / f"p{i}.png", media, trim)})
    sizes = Counter(t[0] for t in w.text)
    black_small = Counter((t[1], t[2]) for t in w.text if t[0] <= 24)
    result = {
        "file": str(pdf), "pdf_version": r.pdf_header, "pages": len(pages), "producer": str(info.get("/Producer", "")),
        "creator": str(info.get("/Creator", "")),
        "output_intents": [str(o.get_object().get("/S")) for o in root.get("/OutputIntents", [])],
        "pdfx_version": str(info.get("/GTS_PDFXVersion", "")) or None,
        "outlines": "/Outlines" in root, "annotations": sum(p["annots"] for p in pages),
        "fonts": sorted(w.fonts.values(), key=lambda f: f["base"]),
        "colour_operators": dict(w.spaces), "shadings": dict(w.shadings),
        "images": w.images, "transparency": dict(w.alpha),
        "text_runs": len(w.text), "smallest_text_pt": min(sizes) if sizes else None,
        "text_sizes_pt": {str(k): v for k, v in sorted(sizes.items())},
        "text_le_24pt_fill": {f"{k[0]} {list(k[1])}": v for k, v in black_small.most_common()},
        "page_boxes": pages,
    }
    Path(out).write_text(json.dumps(result, indent=1))
    print(json.dumps({k: v for k, v in result.items() if k != "page_boxes"}, indent=1)[:6000])


if __name__ == "__main__":
    main(*sys.argv[1:4])
