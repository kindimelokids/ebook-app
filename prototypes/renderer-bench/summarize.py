"""Medians per renderer and the cost per 1000 pages, from bench.py's runs.csv.

Rate: research pdf-rendering C5.5, a Vercel function in Mumbai with 4 GB and 2 vCPUs busy:
2 x $0.140 + 4 x $0.0116 per hour (C1.3, C1.6). Seconds: the laptop's median wall time, and
max(wall, CPU seconds / 2) as the least a 2-vCPU server could take. Both UNVERIFIED for a server.

usage: python3 summarize.py WORK RESULTS   (writes RESULTS/summary.json)
"""
import csv
import json
import os
import statistics as st
import sys

work, results = sys.argv[1], sys.argv[2]
rows = list(csv.DictReader(open(os.path.join(results, "runs.csv"))))
imgs = os.listdir(os.path.join(work, "img"))
img = sum(os.path.getsize(os.path.join(work, "img", f)) for f in imgs)
RATE = 2 * 0.140 + 4 * 0.0116
out = {"image_files": len(imgs), "image_bytes": img, "vercel_rate_usd_per_h": RATE, "renderers": {}}
for name in dict.fromkeys(r["renderer"] for r in rows):
    rs = [r for r in rows if r["renderer"] == name]
    med = lambda k: st.median(float(r[k]) for r in rs)
    wall, cpu = med("wall_s"), st.median(float(r["user_s"]) + float(r["sys_s"]) for r in rs)
    pages = int(rs[0]["pages"])
    srv = max(wall, cpu / 2)
    out["renderers"][name] = {
        "runs": len(rs), "pages": pages, "bytes": int(med("bytes")), "wall_s_median": wall,
        "wall_s_all": [float(r["wall_s"]) for r in rs], "cpu_s_median": round(cpu, 2),
        "max_rss_mb_median": round(med("max_rss_bytes") / 1e6, 1),
        "peak_footprint_mb_median": round(med("peak_footprint_bytes") / 1e6, 1),
        "tree_rss_peak_mb_median": round(med("tree_rss_peak_bytes") / 1e6, 1),
        "bytes_over_images": int(med("bytes")) - img,
        "usd_per_1000_pages_laptop_wall": round(wall / 3600 * RATE / pages * 1000, 5),
        "usd_per_1000_pages_2vcpu_bound": round(srv / 3600 * RATE / pages * 1000, 5),
        "server_seconds_assumed": srv}
json.dump(out, open(os.path.join(results, "summary.json"), "w"), indent=1)
print(json.dumps({k: (v["wall_s_median"], v["usd_per_1000_pages_laptop_wall"]) for k, v in out["renderers"].items()}))
