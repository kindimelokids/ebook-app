"""Q2: encode each picture at each JPEG step, place it in a Typst A4 print PDF at exactly 300 ppi, render the
page at 300 dpi with CoreGraphics, crop the picture's area and score it against the lossless PNG's page.

usage: python jpeg_grid.py PICS_DIR WORK_DIR RESULTS_DIR   (env TYPST, RASTER: the two binaries)
Writes RESULTS_DIR/jpeg_grid.csv and RESULTS_DIR/crops/ (the by-eye crops).
"""
import csv
import hashlib
import io
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from pypdf import PdfReader
from scipy import ndimage
from ssimulacra2 import compute_ssimulacra2

PICTURES = ["photo-landscape", "photo-detail", "flat-illustration", "labelled-diagram"]
STEPS = [40, 50, 60, 70, 75, 80, 85, 90, 95]
SUBSAMPLING = {"4:2:0": 2, "4:4:4": 0}   # Pillow's codes
W, H = 2008, 1340
X0, Y0 = 248, 600                         # picture's top-left on the trim page, in 300 dpi pixels
TYPST = os.environ.get("TYPST", "typst")
RASTER = os.environ["RASTER"]


def typ(images):
    """One page per image, A4, the picture placed at (X0, Y0) px, 2008x1340 px = exactly 300 ppi."""
    px = lambda n: f"({n} / 300 * 1in)"
    out = ['#set page(paper: "a4", margin: 0pt)', '#set text(font: "Libertinus Serif", size: 11pt)']
    for i, (label, path) in enumerate(images):
        if i:
            out.append("#pagebreak()")
        out.append(f'#place(top + left, dx: {px(X0)}, dy: {px(160)}, text[{label}])')
        out.append(f'#place(top + left, dx: {px(X0)}, dy: {px(Y0)}, image("{path}", width: {px(W)}, height: {px(H)}))')
    return "\n".join(out) + "\n"


def embedded_jpegs(pdf):
    """The raw bytes of every DCTDecode image stream, page by page."""
    found = []
    for page in PdfReader(pdf).pages:
        for obj in page["/Resources"]["/XObject"].values():
            x = obj.get_object()
            if x.get("/Subtype") == "/Image":
                cs = x.get("/ColorSpace").get_object()
                found.append((x.get("/Filter"), x._data, x.get("/Width"), x.get("/Height"),
                              str(cs[0]) if isinstance(cs, list) else str(cs)))   # no object ids: the CSV repeats
    return found


def luma(a):
    return 0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2]


def ssim(a, b):
    """Grey SSIM, Gaussian window sigma 1.5 (Wang et al. 2004 constants), on 0-255 luma."""
    x, y = luma(a.astype(np.float64)), luma(b.astype(np.float64))
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    g = lambda z: ndimage.gaussian_filter(z, 1.5, truncate=3.5)
    mx, my = g(x), g(y)
    sxx, syy, sxy = g(x * x) - mx * mx, g(y * y) - my * my, g(x * y) - mx * my
    m = ((2 * mx * my + c1) * (2 * sxy + c2)) / ((mx * mx + my * my + c1) * (sxx + syy + c2))
    return float(m.mean())


def main(pics, work, results):
    pics, work, results = Path(pics), Path(work), Path(results)
    (results / "crops").mkdir(parents=True, exist_ok=True)
    rows = []
    for pic in PICTURES:
        d = work / pic
        d.mkdir(parents=True, exist_ok=True)
        src = Image.open(pics / f"{pic}.png").convert("RGB")
        variants = [("png", "-", pics / f"{pic}.png")]
        for ss, code in SUBSAMPLING.items():
            for q in STEPS:
                p = d / f"q{q}-{ss.replace(':', '')}.jpg"
                src.save(p, "JPEG", quality=q, subsampling=code, optimize=True)
                variants.append((q, ss, p))
        (d / "page.typ").write_text(typ([(f"{pic} {q} {ss}", str(p)) for q, ss, p in variants]))
        subprocess.run([TYPST, "compile", "--root", "/", str(d / "page.typ"), str(d / "page.pdf")], check=True)
        emb = embedded_jpegs(d / "page.pdf")
        subprocess.run([RASTER, str(d / "page.pdf"), str(d / "r"), "300"], check=True)
        crop = lambda n: np.asarray(Image.open(d / "r" / f"p{n}.png").convert("RGB"))[Y0:Y0 + H, X0:X0 + W]
        ref = crop(1)
        Image.fromarray(ref).save(d / "ref.png")
        src_diff = int(np.abs(ref.astype(int) - np.asarray(src).astype(int)).max())
        for n, (q, ss, p) in enumerate(variants, start=1):
            filt, data, ew, eh, cs = emb[n - 1]
            same = (filt == "/DCTDecode" and data == p.read_bytes()) if q != "png" else (filt == "/FlateDecode")
            cur = crop(n)
            Image.fromarray(cur).save(d / "cur.png")
            s2 = compute_ssimulacra2(str(d / "ref.png"), str(d / "cur.png"))
            rows.append({"picture": pic, "quality": q, "subsampling": ss, "jpeg_bytes": p.stat().st_size if q != "png" else "",
                         "png_bytes": (pics / f"{pic}.png").stat().st_size, "embedded_as": f"{filt} {ew}x{eh} {cs}",
                         "embedded_bytes_identical": same, "ssimulacra2": round(float(s2), 2), "ssim": round(ssim(ref, cur), 5),
                         "ref_vs_source_png_max_diff": src_diff,
                         "jpeg_sha256": hashlib.sha256(p.read_bytes()).hexdigest()[:16] if q != "png" else ""})
            print(pic, q, ss, rows[-1]["ssimulacra2"], rows[-1]["ssim"], same, flush=True)
            if True:  # every step: the by-eye crops
                tile = cur[400:800, 600:1000] if pic != "labelled-diagram" else cur[60:460, 0:400]
                Image.fromarray(tile).save(results / "crops" / f"{pic}-{q}-{ss.replace(':', '')}.png")
    with open(results / "jpeg_grid.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    main(*sys.argv[1:4])
