"""Q1 pictures for file D: p4-10's photo and diagram as CMYK JPEGs (no ICC), and one wider photo for the bleed.

usage: python make_pics.py PICS_DIR OUT_DIR
PICS_DIR is p4-10's pictures.py output (photo-landscape.png, labelled-diagram.png, tmp/photo-landscape-srgb.png).
Conversion is Pillow's naive RGB->CMYK (no profile): this tests what Typst writes, not colour accuracy.
"""
import json
import sys
from pathlib import Path

from PIL import Image

BLEED_W, BLEED_H = 2560, 1110      # 213.2 mm x 94 mm at >= 300 ppi (placed 213.2 mm wide: 305 ppi)


def save_cmyk(im, dst):
    im.convert("CMYK").save(dst, quality=95, subsampling=0)   # 4:4:4; Pillow writes no ICC unless given one
    return {"file": dst.name, "mode": Image.open(dst).mode, "icc": "icc_profile" in Image.open(dst).info,
            "size": Image.open(dst).size, "bytes": dst.stat().st_size}


def main(pics, out):
    pics, out = Path(pics), Path(out)
    out.mkdir(parents=True, exist_ok=True)
    made = {}
    made["photo"] = save_cmyk(Image.open(pics / "photo-landscape.png").convert("RGB"), out / "photo-cmyk.jpg")
    made["diagram"] = save_cmyk(Image.open(pics / "labelled-diagram.png").convert("RGB"), out / "diagram-cmyk.jpg")
    src = Image.open(pics / "tmp" / "photo-landscape-srgb.png").convert("RGB")
    sw, sh = src.size
    ch = round(sw * BLEED_H / BLEED_W)
    top = (sh - ch) // 2
    wide = src.crop((0, top, sw, top + ch)).resize((BLEED_W, BLEED_H), Image.LANCZOS)
    made["bleed"] = save_cmyk(wide, out / "bleed-cmyk.jpg")
    (out / "pics.json").write_text(json.dumps(made, indent=1))
    print(json.dumps(made))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
