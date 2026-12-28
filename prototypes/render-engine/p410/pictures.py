"""Make the four 2008x1340 test pictures (170 x 113.4 mm at 300 ppi) as lossless PNG.

usage: python pictures.py OUTDIR
Photos come from macOS's own desktop pictures (not committed: Apple's), converted to sRGB by `sips`.
The two drawn pictures are made here, drawn at 2x and downsampled so their edges are anti-aliased.
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 2008, 1340
SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc"
PHOTOS = {
    "photo-landscape": "/Library/Desktop Pictures/Mojave Day.jpg",
    "photo-detail": "/Library/Desktop Pictures/Flower 1.jpg",
}
FONT = "/System/Library/Fonts/Supplemental/Arial.ttf"
BOLD = "/System/Library/Fonts/Supplemental/Arial Bold.ttf"


def pt(points, scale=1):
    """Pixels at 300 ppi for a type size in points."""
    return round(points / 72 * 300 * scale)


def photo(src, dst, tmp):
    tmp.mkdir(parents=True, exist_ok=True)
    srgb = tmp / (dst.stem + "-srgb.png")
    subprocess.run(["sips", "-s", "format", "png", "--matchTo", SRGB, src, "--out", str(srgb)],
                   check=True, capture_output=True)
    im = Image.open(srgb).convert("RGB")
    sw, sh = im.size
    cw = round(sh * W / H)
    if cw > sw:
        ch = round(sw * H / W)
        box = (0, (sh - ch) // 2, sw, (sh - ch) // 2 + ch)
    else:
        box = ((sw - cw) // 2, 0, (sw - cw) // 2 + cw, sh)
    im.crop(box).resize((W, H), Image.LANCZOS).save(dst, optimize=False)


def flat_illustration(dst):
    s = 2
    im = Image.new("RGB", (W * s, H * s))
    d = ImageDraw.Draw(im)
    for y in range(H * s):  # smooth sky gradient, the banding case
        t = y / (H * s)
        d.line([(0, y), (W * s, y)], fill=(int(120 + 110 * t), int(180 + 50 * t), int(235 + 15 * t)))
    ink = (40, 35, 60)
    d.ellipse([1500 * s, 150 * s, 1760 * s, 410 * s], fill=(255, 200, 60), outline=ink, width=6 * s)
    d.polygon([(0, 900 * s), (500 * s, 620 * s), (1000 * s, 880 * s), (1500 * s, 600 * s), (W * s, 860 * s),
               (W * s, H * s), (0, H * s)], fill=(110, 170, 90), outline=ink, width=6 * s)
    d.polygon([(0, 1100 * s), (700 * s, 950 * s), (W * s, 1120 * s), (W * s, H * s), (0, H * s)],
              fill=(70, 130, 70), outline=ink, width=6 * s)
    d.rectangle([700 * s, 700 * s, 1100 * s, 1040 * s], fill=(235, 90, 80), outline=ink, width=6 * s)
    d.polygon([(660 * s, 710 * s), (900 * s, 520 * s), (1140 * s, 710 * s)], fill=(150, 60, 60), outline=ink, width=6 * s)
    for x in (760, 960):
        d.rectangle([x * s, 780 * s, (x + 80) * s, 860 * s], fill=(255, 240, 170), outline=ink, width=4 * s)
    d.rectangle([870 * s, 900 * s, 930 * s, 1040 * s], fill=(90, 60, 40), outline=ink, width=4 * s)
    d.rectangle([300 * s, 760 * s, 340 * s, 1000 * s], fill=(110, 80, 50), outline=ink, width=4 * s)
    d.ellipse([200 * s, 560 * s, 440 * s, 800 * s], fill=(50, 120, 60), outline=ink, width=6 * s)
    for i, cx in enumerate((300, 560, 1300)):  # thin dark strokes, the ringing case
        d.arc([cx * s, (180 + 30 * i) * s, (cx + 140) * s, (260 + 30 * i) * s], 200, 340, fill=ink, width=3 * s)
    im.resize((W, H), Image.LANCZOS).save(dst, optimize=False)


def labelled_diagram(dst):
    s = 2
    im = Image.new("RGB", (W * s, H * s), (255, 255, 255))
    d = ImageDraw.Draw(im)
    ink = (20, 20, 20)
    boxes = [("Income", (60, 90, 520, 330), (210, 232, 250)), ("Needs 50%", (760, 90, 1240, 330), (253, 226, 200)),
             ("Wants 30%", (1480, 90, 1950, 330), (226, 245, 214)), ("Savings 20%", (760, 820, 1240, 1060), (240, 220, 250))]
    for label, (x0, y0, x1, y1), fill in boxes:
        d.rounded_rectangle([x0 * s, y0 * s, x1 * s, y1 * s], radius=24 * s, fill=fill, outline=ink, width=4 * s)
        d.text(((x0 + 30) * s, (y0 + 30) * s), label, font=ImageFont.truetype(BOLD, pt(14, s)), fill=ink)
        d.text(((x0 + 30) * s, (y0 + 120) * s), "Per month, in rupees", font=ImageFont.truetype(FONT, pt(9, s)), fill=ink)
        d.text(((x0 + 30) * s, (y0 + 175) * s), "Small print at 7 pt: e.g. Rs 12,500", font=ImageFont.truetype(FONT, pt(7, s)), fill=ink)
    for (xa, ya, xb, yb) in [(520, 210, 760, 210), (1240, 210, 1480, 210), (1000, 330, 1000, 820)]:
        d.line([xa * s, ya * s, xb * s, yb * s], fill=ink, width=3 * s)
    for i in range(12):  # a hairline grid and a bar chart with thin labels
        x = 120 + i * 50
        d.line([x * s, 520 * s, x * s, 1240 * s], fill=(200, 200, 200), width=1 * s)
        hgt = 120 + (i * 53) % 380
        d.rectangle([(x + 8) * s, (1240 - hgt) * s, (x + 40) * s, 1240 * s], fill=(40, 110, 200), outline=ink, width=1 * s)
        d.text(((x + 6) * s, 1250 * s), str(i + 1), font=ImageFont.truetype(FONT, pt(7, s)), fill=ink)
    d.text((1340 * s, 560 * s), "Fig. 2.1 The monthly split", font=ImageFont.truetype(BOLD, pt(11, s)), fill=(180, 30, 30))
    im.resize((W, H), Image.LANCZOS).save(dst, optimize=False)


def main(out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    made = {}
    for name, src in PHOTOS.items():
        photo(src, out / f"{name}.png", out / "tmp")
        made[name] = {"source": src, "source_sha256": hashlib.sha256(Path(src).read_bytes()).hexdigest()}
    flat_illustration(out / "flat-illustration.png")
    labelled_diagram(out / "labelled-diagram.png")
    for name in ("flat-illustration", "labelled-diagram"):
        made[name] = {"source": "pictures.py"}
    for name in made:
        made[name]["png_sha256"] = hashlib.sha256((out / f"{name}.png").read_bytes()).hexdigest()
    (out / "pictures.json").write_text(json.dumps(made, indent=1))
    print(json.dumps(made, indent=1))


if __name__ == "__main__":
    main(sys.argv[1])
