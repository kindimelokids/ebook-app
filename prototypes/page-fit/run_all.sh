#!/bin/bash
# Re-run every measurement of cards p4-03-page-fit and p4-03-page-fit.m1-round-1-findings (fit_bias.py). Needs only python3 and Google Chrome.
#   prototypes/page-fit/run_all.sh WORK RESULTS
# WORK: scratch folder for HTML and PDFs. RESULTS: where the CSVs go (the card's README sits beside them).
# KR (optional): the knowledge-repo checkout holding design/book-themes; default ../../../knowledge-repo.
set -euo pipefail
cd "$(dirname "$0")"
WORK="${1:?WORK folder}"; RESULTS="${2:?RESULTS folder}"
python3 baseline.py "$WORK/baseline" "$RESULTS"
python3 measure_ac1.py "$WORK/ac1" "$RESULTS"
python3 measure_ac3.py "$WORK/ac3" "$RESULTS"
python3 fit.py "$WORK/ac2" "$RESULTS"
python3 measure_lang_words.py "$RESULTS"
python3 fit_bias.py "$WORK/ac2-bias" "$RESULTS"
