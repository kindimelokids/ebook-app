"""The README's pages/*.png: contact sheets of files A and B, and the by-eye strips.

usage: python evidence.py WORK OUT   (env RASTER; WORK as run_all.sh left it)
"""
import os
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image

RASTER = os.environ["RASTER"]


def sheet(pdf, tmp, dpi, cols, out):
    subprocess.run([RASTER, str(pdf), str(tmp), str(dpi)], check=True)
    n = len(list(Path(tmp).glob("p*.png")))
    ims = [Image.open(Path(tmp) / f"p{i}.png").convert("RGB") for i in range(1, n + 1)]
    w, h = ims[0].size
    rows = (n + cols - 1) // cols
    s = Image.new("RGB", (cols * (w + 6) + 6, rows * (h + 6) + 6), (128, 128, 128))
    for i, im in enumerate(ims):
        s.paste(im, (6 + (i % cols) * (w + 6), 6 + (i // cols) * (h + 6)))
    s.save(out)


def strip(tiles, out, size):
    s = Image.new("RGB", (len(tiles) * (size + 10) - 10, size), (255, 0, 255))
    for i, t in enumerate(tiles):
        s.paste(Image.fromarray(t.astype("uint8")), (i * (size + 10), 0))
    s.save(out)


def main(work, out):
    work, out = Path(work), Path(out)
    out.mkdir(parents=True, exist_ok=True)
    sheet(work / "A-demo-chrome.pdf", work / "A24", 24, 12, out / "A-sheet.png")
    sheet(work / "B" / "B-typst.pdf", work / "B36", 36, 6, out / "B-sheet.png")
    # by eye: reference, 95, 90, 75 (4:2:0) of the landscape photo, 300 px at 1:1
    ref = np.asarray(Image.open(work / "pics" / "photo-landscape.png").convert("RGB")).astype(int)
    jpg = lambda q: np.asarray(Image.open(work / "jpeg" / "photo-landscape" / f"q{q}-420.jpg").convert("RGB")).astype(int)
    err = np.abs(jpg(90) - ref).sum(axis=2)
    best = max((err[y:y + 300, x:x + 300].mean(), y, x)
               for y in range(0, ref.shape[0] - 300, 50) for x in range(0, ref.shape[1] - 300, 50))
    _, y, x = best
    print("worst 300 px window at q90 (mean abs error, y, x):", best)
    tiles = [ref] + [jpg(q) for q in (95, 90, 75)]
    strip([t[y:y + 300, x:x + 300] for t in tiles], out / "eye-landscape-worst.png", 300)
    strip([t[0:300, 800:1100] for t in tiles], out / "eye-landscape-sky.png", 300)
    d = [np.asarray(Image.open(work / "pics" / "labelled-diagram.png").convert("RGB")).astype(int)]
    d += [np.asarray(Image.open(work / "jpeg" / "labelled-diagram" / f"q{q}-420.jpg").convert("RGB")).astype(int) for q in (95, 85, 75)]
    strip([t[60:460, 0:400] for t in d], out / "eye-diagram.png", 400)


if __name__ == "__main__":
    main(*sys.argv[1:3])
