#!/bin/sh
# The sample-page PNGs in the knowledge repo's prototypes/renderer-bench/pages/, from run_all.sh's outputs.
#   ./make_pages.sh WORK OUT_DIR
# Page numbers: Chrome and Typst put chapter 18 (Hindi) at 128 and chapter 22 (Urdu) at 156; react-pdf one later
# (`WORK/pdftool imgpages FILE 2067` lists the opener pages). Needs WORK/out/shaping-chrome.pdf: Chrome's print of
# the same text as reactpdf/shaping-test.mjs (shaping-test.html, written below).
set -eu
W=$1 K=$2 T=$(mktemp -d)
HERE=$(cd "$(dirname "$0")" && pwd)
CHROME=${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}
UR='پِپ لومڑ جاگ اٹھا۔ دھوپ تیز تھی اور ہوا کھیل رہی تھی۔ بڑے درخت کے نیچے پِپ کو ایک سرخ پتنگ ملی۔'
HI='कार्यपत्रक और प्रश्नोत्तरी: विषय-सूची में क्षेत्र, स्व-जाँच, शुरुआत, ज़्यादातर हफ़्तों में।'
cat > "$W/shaping-test.html" <<HTML
<!DOCTYPE html><html><head><meta charset="utf-8"><style>@page{size:A5;margin:30pt} body{margin:0}
p{font-size:18pt;margin:0 0 20pt}</style></head><body>
<p dir="rtl" lang="ur" style="font-family:'Noto Nastaliq Urdu';line-height:2.3">$UR</p>
<p lang="hi" style="font-family:'Devanagari Sangam MN';line-height:1.6">$HI</p>
<p lang="hi" style="font-family:'Kohinoor Devanagari';line-height:1.6">$HI</p></body></html>
HTML
"$CHROME" --headless=new --no-first-run --user-data-dir="$T/prof" --no-pdf-header-footer \
  --print-to-pdf="$W/out/shaping-chrome.pdf" "file://$W/shaping-test.html"
mkdir -p "$K" "$T/c" "$T/t" "$T/r" "$T/sr" "$T/sc"
P="$W/pdftool"
$P png "$W/out/chrome-run3.pdf" "$T/c" 36 7,8,156,157 && $P png "$W/out/typst-run3.pdf" "$T/t" 36 7,8,156,157
$P png "$W/out/react-pdf-run3.pdf" "$T/r" 36 7,8,157,158
cd "$HERE"
python3 tools/contact.py "$K/pages-7-8-heads-folios.png" 6 1200 "Pages 7 and 8: running heads and folios. Chrome | Typst | react-pdf" \
  "$T/c/p7.png" "$T/c/p8.png" "$T/t/p7.png" "$T/t/p8.png" "$T/r/p7.png" "$T/r/p8.png"
python3 tools/contact.py "$K/urdu-opener-and-text.png" 6 1200 "Urdu chapter 22, opener and first text page. Chrome p156-157 | Typst p156-157 | react-pdf p157-158" \
  "$T/c/p156.png" "$T/c/p157.png" "$T/t/p156.png" "$T/t/p157.png" "$T/r/p157.png" "$T/r/p158.png"
$P png "$W/out/chrome-run3.pdf" "$T/c" 72 129 && $P png "$W/out/typst-run3.pdf" "$T/t" 72 129 && $P png "$W/out/react-pdf-run3.pdf" "$T/r" 72 130
python3 tools/contact.py "$K/hindi-page.png" 3 1200 "Hindi chapter 18, first text page. Chrome p129 | Typst p129 | react-pdf p130" \
  "$T/c/p129.png" "$T/t/p129.png" "$T/r/p130.png"
$P png "$W/out/shaping-react.pdf" "$T/sr" 72 1 && $P png "$W/out/shaping-chrome.pdf" "$T/sc" 72 1
python3 tools/contact.py "$K/shaping-react-pdf-vs-chrome.png" 2 900 "Same Urdu and Hindi text, one font each. Left: react-pdf. Right: Chrome" "$T/sr/p1.png" "$T/sc/p1.png"
set --
for f in pr-chrome-print-native pr-chrome-print pr-typst pr-react; do
  mkdir -p "$T/$f" && $P png "$W/out/$f.pdf" "$T/$f" 30 1,6 && set -- "$@" "$T/$f/p1.png" "$T/$f/p6.png"
done
python3 tools/contact.py "$K/print-bleed.png" 8 1200 "Print, A4 + 3.175 mm bleed, pages 1 and 6: Chrome CSS bleed (ignored) | Chrome enlarged page | Typst bleed | react-pdf enlarged page" "$@"
rm -rf "$T"
