#!/bin/bash
# p4-10-print-files: every number in the README, from nothing.
#   TYPST=/path/to/typst ./run_all.sh WORK RESULTS
# Needs: macOS (sips, swiftc, Google Chrome), Node 22+, uv (Python 3.12 and four packages, cached under WORK),
# Typst 0.15.1 (the release binary; sha256 in the README's installs).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mkdir -p "$1" && cd "$1" && pwd)"; RESULTS="$(mkdir -p "$2" && cd "$2" && pwd)"
export UV_CACHE_DIR="$WORK/uvcache" RASTER="$WORK/raster" TYPST="${TYPST:-typst}"
PY=(uv run --no-project --python 3.12 --with pillow==13.0.0 --with numpy==2.5.5 --with ssimulacra2==0.3.0 --with pypdf==7.4.2 python -I)

swiftc -O "$HERE/raster.swift" -o "$RASTER"
"${PY[@]}" "$HERE/pictures.py" "$WORK/pics"
cp "$WORK/pics/pictures.json" "$RESULTS/"

# Q2: the JPEG grid (about 10 minutes: the Python SSIMULACRA2 is slow)
"${PY[@]}" "$HERE/jpeg_grid.py" "$WORK/pics" "$WORK/jpeg" "$RESULTS"

# Q1, file A: the demo's PDF, sample text, 24 pages (no key, no cost)
(cd "$HERE/../../demo" && DEMO_SAMPLE_TEXT=1 node src/cli.js "Personal finance basics for first-time earners" 24 | tail -1 > "$WORK/A-path.txt")
cp "$(cat "$WORK/A-path.txt")" "$WORK/A-demo-chrome.pdf"
# Q1, file B: the Typst print interior, with the q85 4:2:0 photo and the PNG diagram
mkdir -p "$WORK/B" && cp "$HERE/print.typ" "$WORK/B/" && cp "$WORK/jpeg/photo-landscape/q85-420.jpg" "$WORK/B/photo.jpg"
cp "$WORK/pics/labelled-diagram.png" "$WORK/B/diagram.png"
(cd "$WORK/B" && "$TYPST" compile print.typ B-typst.pdf)

for k in A B; do
  f="$WORK/A-demo-chrome.pdf"; [ "$k" = B ] && f="$WORK/B/B-typst.pdf"
  "$RASTER" "$f" "$WORK/${k}300" 300
  "${PY[@]}" "$HERE/check_pdf.py" "$f" "$WORK/${k}300" "$RESULTS/check-$k.json" > /dev/null
done
python3 -I "$HERE/grade.py" "$RESULTS/check-A.json" "$RESULTS/check-B.json" "$RESULTS/grades.json"
# Q1, file C: Typst with cmyk() colours (text K only, a CMYK panel)
mkdir -p "$WORK/C" && cp "$HERE/cmyk.typ" "$WORK/C/" && (cd "$WORK/C" && "$TYPST" compile cmyk.typ C-cmyk.pdf)
"$RASTER" "$WORK/C/C-cmyk.pdf" "$WORK/C300" 300
"${PY[@]}" "$HERE/check_pdf.py" "$WORK/C/C-cmyk.pdf" "$WORK/C300" "$RESULTS/check-C.json" > /dev/null
# the README's pages/*.png
"${PY[@]}" "$HERE/evidence.py" "$WORK" "$RESULTS/pages"
