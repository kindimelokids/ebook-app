#!/bin/bash
# p4-13 render engine prototype: Q1-Q3 (Q4 has its own commands, in the knowledge-repo README).
#   TYPST=/path/to/typst ./run_all.sh WORK RESULTS
# Needs: macOS (sips, swiftc), uv (Python 3.12 + pillow, numpy, pypdf, cached under WORK), Typst 0.15.1.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mkdir -p "$1" && cd "$1" && pwd)"; RESULTS="$(mkdir -p "$2" && cd "$2" && pwd)"
export UV_CACHE_DIR="$WORK/uvcache" TYPST="${TYPST:-typst}"
PY=(uv run --no-project --python 3.12 --with pillow==13.0.0 --with numpy==2.5.5 --with pypdf==7.4.2 python -I)
RASTER="$WORK/raster"; swiftc -O "$HERE/p410/raster.swift" -o "$RASTER"
"$TYPST" --version > "$RESULTS/typst-version.txt"

# Q1: file D, graded by p4-10's check_pdf.py and grade.py (unchanged). B is re-made beside it as the baseline.
"${PY[@]}" "$HERE/p410/pictures.py" "$WORK/pics" > /dev/null
mkdir -p "$WORK/D" "$WORK/B"
"${PY[@]}" "$HERE/make_pics.py" "$WORK/pics" "$WORK/D" > "$RESULTS/pics.json"
cp "$HERE/d-print-cmyk.typ" "$WORK/D/"
VARIANT="${VARIANT:-1}"
(cd "$WORK/D" && "$TYPST" compile --input variant="$VARIANT" d-print-cmyk.typ D.pdf)
cp "$HERE/p410/print.typ" "$WORK/B/" && cp "$WORK/pics/labelled-diagram.png" "$WORK/B/diagram.png"
"${PY[@]}" -c "from PIL import Image; Image.open('$WORK/pics/photo-landscape.png').convert('RGB').save('$WORK/B/photo.jpg', quality=85)"
(cd "$WORK/B" && "$TYPST" compile print.typ B.pdf)
for k in B D; do
  "$RASTER" "$WORK/$k/$k.pdf" "$WORK/${k}300" 300
  "${PY[@]}" "$HERE/p410/check_pdf.py" "$WORK/$k/$k.pdf" "$WORK/${k}300" "$RESULTS/check-$k.json" > /dev/null
done
python3 -I "$HERE/p410/grade.py" "$RESULTS/check-B.json" "$RESULTS/check-D.json" "$RESULTS/grades-B-D.json"

# Q2: file E, three fillings: query the marks, and a PNG of each page
mkdir -p "$WORK/E" "$RESULTS/pages" && cp "$HERE/e-case-overflow.typ" "$WORK/E/"
for f in base treat15 all2; do
  (cd "$WORK/E" && "$TYPST" compile --input fill=$f e-case-overflow.typ "E-$f.pdf" \
    && "$TYPST" compile --input fill=$f --ppi 110 e-case-overflow.typ "$RESULTS/pages/E-$f.png" \
    && "$TYPST" query --input fill=$f e-case-overflow.typ "<overflow>" --field value > "$RESULTS/E-$f-overflow.json")
done

# Q3: file F, with system fonts and with only four font files on a font path
FD="$WORK/fonts"; mkdir -p "$FD" "$WORK/F"
cp "/System/Library/Fonts/Supplemental/Charter.ttc" "/System/Library/Fonts/Avenir Next.ttc" \
   "/System/Library/Fonts/Kohinoor.ttc" "/System/Library/Fonts/NotoNastaliq.ttc" "$FD/"
cp "$HERE/f-fonts.typ" "$WORK/F/"
(cd "$WORK/F" && "$TYPST" compile f-fonts.typ F-system.pdf \
  && "$TYPST" compile --ignore-system-fonts --font-path "$FD" f-fonts.typ F-fontdir.pdf \
  && "$TYPST" compile --ignore-system-fonts --font-path "$FD" --ppi 110 f-fonts.typ "$RESULTS/pages/F-fontdir.png")
"${PY[@]}" "$HERE/fonts_used.py" "$WORK/F/F-system.pdf" "$WORK/F/F-fontdir.pdf" > "$RESULTS/F-fonts.json"
cmp -s "$WORK/F/F-system.pdf" "$WORK/F/F-fontdir.pdf" && echo identical > "$RESULTS/F-cmp.txt" || echo differ > "$RESULTS/F-cmp.txt"
"$RASTER" "$WORK/D/D.pdf" "$WORK/D110" 110 && cp "$WORK/D110/p7.png" "$RESULTS/pages/D-p7-bleed-photo.png" \
  && cp "$WORK/D110/p2.png" "$RESULTS/pages/D-p2-contents.png" && cp "$WORK/D110/p4.png" "$RESULTS/pages/D-p4-photo.png"
echo done
