"""Add up results/calls.csv and results/units.csv per book and per tier into results/summary.json. No API call.

  python summarize.py 92.31     # INR per USD (the rate used, stated in the README with its source and date)
"""
import csv, json, sys
from collections import defaultdict
from pathlib import Path

R = Path(__file__).parent / "results"
INR = float(sys.argv[1])
calls = list(csv.DictReader((R / "calls.csv").open()))
units = list(csv.DictReader((R / "units.csv").open())) if (R / "units.csv").exists() else []


def kind(r):
    if r["step"] == "outline":
        return "outline" if r["attempt"] == "1" else "code_retry"
    if r["step"] == "write":
        return "write" if r["attempt"] == "1" else "code_retry"
    if r["step"] == "judge":
        return "judge" if r["attempt"] == "1" else "judge_retry"
    return "judge_retry"  # rewrite after a judge failure, and its own code retries


def add(acc, r):
    for k in ("input", "cache_hit", "cache_miss", "output", "reasoning"):
        acc[k] += int(r[k] or 0)
    acc["calls"] += 1
    acc["peak_usd"] += float(r["peak_usd"])
    acc["billed_usd"] += float(r["billed_usd"])
    acc["errors"] += 1 if r["error"] else 0
    k = kind(r)
    acc[f"{k}_peak_usd"] += float(r["peak_usd"])
    acc[f"{k}_output"] += int(r["output"] or 0)


books = defaultdict(lambda: defaultdict(float))
for r in calls:
    add(books[r["book"]], r)
for u in units:
    b = books[u["book"]]
    b["units"] += 1
    b["words"] += int(u["words"] or 0)
    b["target_words"] += int(u["target_words"] or 0)
    b["judge1_fail"] += u["judge1_pass"] == "False"
    missing = u["issues"].startswith("no valid JSON") or not int(u["words"] or 0)
    b["missing"] += missing
    b["final_fail"] += (u["final_pass"] != "True") and not missing
    b["code_check_failed_kept"] += (int(u["write_calls"] or 0) >= 3 and int(u["code_fails"] or 0) >= 3) and not missing
    b["json_chars"] += int(u["json_chars"] or 0)
    b["reader_chars"] += int(u["reader_chars"] or 0)
    b["not_run"] += u["issues"].startswith(("not run", "error"))

out = {"inr_per_usd": INR, "books": {}, "tiers": {}, "stages": {}}
for bid, b in sorted(books.items()):
    b = dict(b)
    for p in ("peak", "billed"):
        b[f"inr_{p}"] = round(b[f"{p}_usd"] * INR, 3)
    if b.get("json_chars"):
        b["json_share_chars"] = round(1 - b["reader_chars"] / b["json_chars"], 3)
    if b.get("words"):
        b["output_tokens_per_word"] = round(b["output"] / b["words"], 3)
    if b.get("units"):
        b["written_share"] = round(1 - b["missing"] / b["units"], 3)
        b["inr_peak_if_complete"] = round(b["inr_peak"] / b["written_share"], 3) if b["written_share"] else None
    b["retry_share_of_cost"] = round((b.get("code_retry_peak_usd", 0) + b.get("judge_retry_peak_usd", 0)) / b["peak_usd"], 3)
    b["judge_share_of_cost"] = round(b.get("judge_peak_usd", 0) / b["peak_usd"], 3)
    out["books"][bid] = {k: (round(v, 6) if isinstance(v, float) else v) for k, v in b.items()}

for tier in ("basic", "premium"):
    bs = {k: v for k, v in out["books"].items() if f"-{tier}-" in k and not k.startswith("compare")}
    if bs:
        out["tiers"][tier] = {
            "books": len(bs),
            "inr_peak_mean": round(sum(v["inr_peak"] for v in bs.values()) / len(bs), 3),
            "inr_peak_max": round(max(v["inr_peak"] for v in bs.values()), 3),
            "inr_peak_min": round(min(v["inr_peak"] for v in bs.values()), 3),
            "inr_billed_mean": round(sum(v["inr_billed"] for v in bs.values()) / len(bs), 3),
            "units": sum(v.get("units", 0) for v in bs.values()),
            "judge1_fail": sum(v.get("judge1_fail", 0) for v in bs.values()),
            "final_fail": sum(v.get("final_fail", 0) for v in bs.values()),
            "missing": sum(v.get("missing", 0) for v in bs.values()),
        }
st = defaultdict(lambda: defaultdict(float))
for r in calls:
    add(st[r["stage"]], r)
out["stages"] = {k: {kk: round(vv, 6) for kk, vv in v.items()} for k, v in st.items()}
out["total"] = {"calls": len(calls), "peak_usd": round(sum(float(r["peak_usd"]) for r in calls), 6),
                "billed_usd": round(sum(float(r["billed_usd"]) for r in calls), 6),
                "errors": sum(1 for r in calls if r["error"])}
(R / "summary.json").write_text(json.dumps(out, indent=1))
print(json.dumps({"tiers": out["tiers"], "total": out["total"]}, indent=1))
for bid, b in out["books"].items():
    print(f"{bid:40} units {b.get('units',0):3.0f} words {b.get('words',0):7.0f}/{b.get('target_words',0):7.0f} "
          f"out {b['output']:8.0f} in {b['input']:8.0f} tpw {b.get('output_tokens_per_word','-')} "
          f"json {b.get('json_share_chars','-')} j1fail {b.get('judge1_fail',0):2.0f} final {b.get('final_fail',0):2.0f} miss {b.get('missing',0):2.0f} "
          f"retry {b['retry_share_of_cost']} judge {b['judge_share_of_cost']} ₹peak {b['inr_peak']:.3f} ₹billed {b['inr_billed']:.3f}")

# Output tokens per word on accepted answers only: the last call per unit whose code check said "ok" (raw/ exists for
# the Premium stages and the debug call; the Basic stage ran before raw answers were kept).
ok = {}
for f in (R / "raw").glob("*/*-check-*.txt"):
    if f.read_text().strip() == "ok":
        unit, step_attempt = f.stem.split("-check-")
        step, attempt = step_attempt.rsplit("-", 1)
        key = (f.parent.name, unit)
        if key not in ok or int(attempt) > int(ok[key][1]):
            ok[key] = (step, attempt)
out_tok = {(r["book"], r["unit"], r["step"], r["attempt"]): int(r["output"]) for r in calls}
clean = defaultdict(lambda: [0, 0])
for u in units:
    k = (u["book"], u["unit"])
    if k in ok and int(u["words"] or 0):
        lang = u["book"].rsplit("-", 1)[1]
        clean[(u["book"].split("-premium")[0].split("-basic")[0], lang)][0] += out_tok.get((*k, *ok[k]), 0)
        clean[(u["book"].split("-premium")[0].split("-basic")[0], lang)][1] += int(u["words"])
out["accepted_tokens_per_word"] = {f"{t}-{l}": round(a / w, 3) for (t, l), (a, w) in clean.items() if w}
(R / "summary.json").write_text(json.dumps(out, indent=1))
print(out["accepted_tokens_per_word"])
