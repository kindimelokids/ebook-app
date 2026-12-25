#!/bin/sh
# p4-04 renderer bench, end to end. Throwaway prototype (Phase 4); no app code builds on it.
#   KR=/path/to/knowledge-repo TYPST=/path/to/typst ./run_all.sh WORK RESULTS
# Needs: Chrome (installed), Typst 0.15.1 (prebuilt release binary), Node with `npm install` done in
# reactpdf/, swiftc (Command Line Tools). WORK and RESULTS should be scratch folders.
set -eu
WORK=$1 RESULTS=$2
HERE=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$WORK" "$RESULTS"
cd "$HERE"
swiftc -O tools/pdftool.swift -o "$WORK/pdftool"
python3 images.py "$WORK/img" 25 100              # 1 cover, 25 openers, 100 section pictures
python3 model.py "$WORK"                          # book.json
python3 gen_html.py "$WORK"                       # book.html
python3 gen_html.py "$WORK" --print               # print.html, print-native.html
cp book.typ "$WORK/book.typ"
python3 bench.py "$WORK" "$RESULTS" 3             # AC1: 3 runs per renderer, round-robin
python3 summarize.py "$WORK" "$RESULTS"           # medians, cost per 1000 pages
# AC2 print-size files (not timed)
P=$(mktemp -d)
for f in print-native print; do
  "${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}" --headless=new --no-first-run \
    --user-data-dir="$P/$f" --no-pdf-header-footer --print-to-pdf="$WORK/out/pr-chrome-$f.pdf" "file://$WORK/$f.html"
done
rm -rf "$P"
(cd "$WORK" && "${TYPST:-typst}" compile --input print=1 book.typ out/pr-typst.pdf)
node reactpdf/render.mjs "$WORK/book.json" "$WORK/out/pr-react.pdf" --print
node reactpdf/shaping-test.mjs "$WORK/out/shaping-react.pdf"
for f in pr-chrome-print-native pr-chrome-print pr-typst pr-react; do
  "$WORK/pdftool" info "$WORK/out/$f.pdf" > "$RESULTS/pdfinfo-$f.json"
done
