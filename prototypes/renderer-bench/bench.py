"""Time each renderer on the same book: wall time, peak memory, output size. Three runs each, round-robin.

Every run is `/usr/bin/time -l <renderer command>`. From its report: `real` (wall seconds), `maximum
resident set size` and `peak memory footprint` (bytes; for a process tree, the largest single process
that was waited for, not the sum). Beside it, this script samples `ps` every 0.1 s and sums the RSS of
the renderer's whole process tree (Chrome runs several processes; shared pages are counted in each,
so the sum overstates). Load average is recorded before each run.

usage: python3 bench.py WORK RESULTS [RUNS]
  WORK holds book.json, book.html, book.typ, img/ and pdftool (see run_all.sh)
  env: CHROME, TYPST (path to the typst binary), NODE
"""
import csv
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
TYPST = os.environ.get("TYPST", "typst")
NODE = os.environ.get("NODE", "node")


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout.strip()


def tree_rss_kb(root):
    out = sh("ps", "-A", "-o", "pid=,ppid=,rss=")
    kids, rss = {}, {}
    for line in out.splitlines():
        p, pp, r = (int(x) for x in line.split())
        kids.setdefault(pp, []).append(p)
        rss[p] = r
    total, stack = 0, [root]
    while stack:
        p = stack.pop()
        total += rss.get(p, 0)
        stack += kids.get(p, [])
    return total


def run(cmd, cwd):
    peak = [0]
    t0 = time.perf_counter()
    proc = subprocess.Popen(["/usr/bin/time", "-l"] + cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    done = threading.Event()

    def sample():
        while not done.is_set():
            peak[0] = max(peak[0], tree_rss_kb(proc.pid))
            done.wait(0.1)

    th = threading.Thread(target=sample)
    th.start()
    out, err = proc.communicate()
    wall_py = time.perf_counter() - t0
    done.set()
    th.join()

    def num(pat):
        m = re.search(pat, err)
        return float(m.group(1)) if m else None

    return {"exit": proc.returncode, "wall_s": num(r"([\d.]+) real"), "user_s": num(r"([\d.]+) user"),
            "sys_s": num(r"([\d.]+) sys"), "max_rss_bytes": num(r"(\d+)\s+maximum resident set size"),
            "peak_footprint_bytes": num(r"(\d+)\s+peak memory footprint"),
            "tree_rss_peak_bytes": peak[0] * 1024, "wall_py_s": round(wall_py, 3), "stderr_tail": err[-400:]}


def renderers(work, out_dir):
    return {
        "chrome": lambda out, prof: [CHROME, "--headless=new", "--no-first-run", "--disable-extensions",
                                     f"--user-data-dir={prof}", "--no-pdf-header-footer", f"--print-to-pdf={out}",
                                     "file://" + os.path.join(work, "book.html")],
        "typst": lambda out, prof: [TYPST, "compile", os.path.join(work, "book.typ"), out],
        "react-pdf": lambda out, prof: [NODE, os.path.join(HERE, "reactpdf", "render.mjs"), os.path.join(work, "book.json"), out],
    }


def versions():
    rp = json.load(open(os.path.join(HERE, "reactpdf", "node_modules", "@react-pdf", "renderer", "package.json")))
    return {"chrome": sh(CHROME, "--version"), "typst": sh(TYPST, "--version"), "react-pdf": rp["version"],
            "node": sh(NODE, "--version")}


def main():
    work, results = sys.argv[1], sys.argv[2]
    runs = int(sys.argv[3]) if len(sys.argv) > 3 else 3
    os.makedirs(results, exist_ok=True)
    out_dir = os.path.join(work, "out")
    os.makedirs(out_dir, exist_ok=True)
    machine = {"cpu": sh("sysctl", "-n", "machdep.cpu.brand_string"), "cores": int(sh("sysctl", "-n", "hw.ncpu")),
               "ram_gb": int(sh("sysctl", "-n", "hw.memsize")) // 2 ** 30, "macos": sh("sw_vers", "-productVersion"),
               "python": platform.python_version(), "date": time.strftime("%Y-%m-%d"), **versions()}
    json.dump(machine, open(os.path.join(results, "machine.json"), "w"), indent=1)
    rows = []
    rs = renderers(work, out_dir)
    for r in range(1, runs + 1):
        for name, cmd in rs.items():
            out = os.path.join(out_dir, f"{name}-run{r}.pdf")
            if os.path.exists(out):
                os.remove(out)
            prof = tempfile.mkdtemp(prefix="rb-chrome-")
            load = sh("sysctl", "-n", "vm.loadavg").strip("{} ").split()[0]
            started = time.strftime("%H:%M:%S")
            try:
                m = run(cmd(out, prof), work)
            finally:
                shutil.rmtree(prof, ignore_errors=True)
            pages = None
            if os.path.exists(out):
                info = json.loads(sh(os.path.join(work, "pdftool"), "info", out))
                pages = info["pages"]
                if r == runs:
                    json.dump(info, open(os.path.join(results, f"pdfinfo-{name}.json"), "w"), indent=1)
            row = {"renderer": name, "run": r, "started": started, "load_1min_before": float(load),
                   "pages": pages, "bytes": os.path.getsize(out) if os.path.exists(out) else None,
                   **{k: v for k, v in m.items() if k != "stderr_tail"}}
            rows.append(row)
            print(json.dumps(row), flush=True)
            if m["exit"] != 0:
                print(m["stderr_tail"], file=sys.stderr)
            time.sleep(2)
    with open(os.path.join(results, "runs.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader()
        w.writerows(rows)


if __name__ == "__main__":
    main()
