"""The machine, and Chrome's fixed cost: five renders of an empty page.

  python3 baseline.py WORK RESULTS
"""
import csv
import json
import os
import platform
import subprocess
import sys

from pf import chrome

WORK, RESULTS = sys.argv[1], sys.argv[2]
os.makedirs(WORK, exist_ok=True)
os.makedirs(RESULTS, exist_ok=True)


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout.strip()


machine = {"cpu": sh("sysctl", "-n", "machdep.cpu.brand_string"), "cores": sh("sysctl", "-n", "hw.ncpu"),
           "ram_gb": int(sh("sysctl", "-n", "hw.memsize")) // 2 ** 30, "macos": sh("sw_vers", "-productVersion"),
           "chrome": chrome.version(), "python": platform.python_version()}
h = os.path.join(WORK, "empty.html")
open(h, "w").write("<!DOCTYPE html><html><body></body></html>")
rows = [[i, round(chrome.pdf(h, os.path.join(WORK, "empty.pdf")), 3)] for i in range(1, 6)]
with open(os.path.join(RESULTS, "baseline_empty_page.csv"), "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["run", "chrome_render_s"])
    w.writerows(rows)
json.dump(machine, open(os.path.join(RESULTS, "machine.json"), "w"), indent=1)
print(machine, rows)
