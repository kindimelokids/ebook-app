#!/bin/bash
# Q4(b): p4-04's book model (app ab859de) with more chapters, so Typst lays it out at about 300 pages; 3 timed runs.
#   KR=/path/to/knowledge-repo TYPST=/path/to/typst ./q4_300.sh BENCH_COPY WORK RESULTS CHAPTERS_EN CHAPTERS_HI CHAPTERS_UR
# BENCH_COPY is a scratch copy of prototypes/renderer-bench at ab859de. Only model.py's LANGS line is changed.
set -euo pipefail
B=$1 WORK=$2 RESULTS=$3 EN=$4 HI=$5 UR=$6
N=$((EN + HI + UR))
mkdir -p "$WORK" "$RESULTS"
sed -i '' "s/^LANGS = .*/LANGS = [\"en\"] * $EN + [\"hi\"] * $HI + [\"ur\"] * $UR/" "$B/model.py"
grep -n '^LANGS' "$B/model.py"
(cd "$B" && python3 images.py "$WORK/img" "$N" $((N * 4)) > /dev/null && python3 model.py "$WORK" > /dev/null)
cp "$B/book.typ" "$WORK/book.typ"
echo "run,chapters,pages,real_s,user_s,sys_s,max_rss_bytes,peak_footprint_bytes,pdf_bytes" > "$RESULTS/q4b_runs.csv"
for i in 1 2 3; do
  rm -f "$WORK/out.pdf"
  /usr/bin/time -l "$TYPST" compile "$WORK/book.typ" "$WORK/out.pdf" 2> "$WORK/time$i.txt"
  real=$(awk '/real/{print $1}' "$WORK/time$i.txt"); user=$(awk '/real/{print $3}' "$WORK/time$i.txt")
  sys=$(awk '/real/{print $5}' "$WORK/time$i.txt")
  rss=$(awk '/maximum resident set size/{print $1}' "$WORK/time$i.txt")
  peak=$(awk '/peak memory footprint/{print $1}' "$WORK/time$i.txt")
  pages=$(python3 -c "import re,sys;d=open(sys.argv[1],'rb').read();print(len(re.findall(rb'/Type\s*/Page[^s]',d)))" "$WORK/out.pdf")
  echo "$i,$N,$pages,$real,$user,$sys,$rss,$peak,$(stat -f %z "$WORK/out.pdf")" >> "$RESULTS/q4b_runs.csv"
  sleep 2
done
cat "$RESULTS/q4b_runs.csv"
