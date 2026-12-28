#!/bin/bash
# Q5: TYPST=/path/to/typst ./run_r2l.sh WORK RESULTS
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; WORK="$(mkdir -p "$1" && cd "$1" && pwd)"; RESULTS="$(mkdir -p "$2" && cd "$2" && pwd)"
export UV_CACHE_DIR="$WORK/uvcache"
cp "$HERE/g-r2l.typ" "$WORK/"
for c in G1 G2 G3 G4 G5; do (cd "$WORK" && "${TYPST:-typst}" compile --input case=$c g-r2l.typ $c.pdf) || echo "$c: did not compile" >> "$RESULTS/r2l-errors.txt"; done
uv run --no-project --python 3.12 --with pypdf==7.4.2 python -I "$HERE/r2l_read.py" "$WORK"/G?.pdf > "$RESULTS/r2l.json"
cat "$RESULTS/r2l.json"
# added after the first results: every page's outside edge
uv run --no-project --python 3.12 --with pypdf==7.4.2 python -I "$HERE/r2l_all_pages.py" "$WORK"/G?.pdf > "$RESULTS/r2l-bleed-all-pages.json"
