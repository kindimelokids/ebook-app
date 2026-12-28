"""DeepSeek calls with a ledger: every call's tokens and cost, a hard cap, off-peak only. Throwaway prototype (p4-08).

The key is read from ebook-app/.env.local and never printed, logged or written anywhere.
"""
import csv, json, os, subprocess, threading, time, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
RESULTS = HERE / "results"
BASE = "https://api.deepseek.com"
# Peak USD per million tokens, https://api-docs.deepseek.com/quick_start/pricing (read 2026-12-28). Off-peak is half.
PRICES = {
    "deepseek-flash": {"hit": 0.006, "miss": 0.30, "out": 1.20},
    "deepseek-v4-pro": {"hit": 0.044, "miss": 1.32, "out": 3.96},
}
CAP_BILLED = 1.80
FIELDS = ["n", "started_utc", "stage", "book", "unit", "step", "attempt", "model", "thinking", "input", "cache_hit",
          "cache_miss", "output", "reasoning", "seconds", "finish", "peak_usd", "billed_usd", "error"]


def _key():
    roots = [HERE.parent.parent]
    try:
        common = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=HERE,
                                capture_output=True, text=True, check=True).stdout.strip()
        roots.append(Path(common).parent)
    except Exception:
        pass
    for root in roots:
        f = root / ".env.local"
        if f.exists():
            for line in f.read_text().splitlines():
                k, _, v = line.partition("=")
                if k.strip().removeprefix("export ").strip() == "DEEPSEEK_API_KEY" and v.strip():
                    return v.strip().strip("'\"")
    raise SystemExit("No DEEPSEEK_API_KEY in ebook-app/.env.local")


def is_peak(t=None):
    t = t or datetime.now(timezone.utc)
    return t.weekday() < 5 and (1 <= t.hour < 4 or 6 <= t.hour < 10)


def cost(model, hit, miss, out, peak=True):
    p = PRICES[model]
    usd = (hit * p["hit"] + miss * p["miss"] + out * p["out"]) / 1e6
    return usd if peak else usd / 2


class CapReached(Exception):
    pass


class Ledger:
    def __init__(self, path=RESULTS / "calls.csv"):
        self.path, self.lock, self.key = path, threading.Lock(), _key()
        RESULTS.mkdir(exist_ok=True)
        self.rows = list(csv.DictReader(path.open())) if path.exists() else []
        if not path.exists():
            with path.open("w", newline="") as f:
                csv.DictWriter(f, FIELDS).writeheader()

    def billed(self):
        return sum(float(r["billed_usd"]) for r in self.rows)

    def peak(self):
        return sum(float(r["peak_usd"]) for r in self.rows)

    def _record(self, row):
        with self.lock:
            row["n"] = len(self.rows) + 1
            self.rows.append(row)
            with self.path.open("a", newline="") as f:
                csv.DictWriter(f, FIELDS).writerow(row)

    def balance(self):
        req = urllib.request.Request(f"{BASE}/user/balance", headers={"Authorization": f"Bearer {self.key}"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)

    def chat(self, *, model, thinking, system, user, meta, max_tokens=32000):
        """One JSON-mode chat call. Returns the text; records the call even when it fails."""
        if self.billed() >= CAP_BILLED:
            raise CapReached(f"billed total ${self.billed():.4f} reached the ${CAP_BILLED} cap")
        start = datetime.now(timezone.utc)
        if is_peak(start):
            raise CapReached("DeepSeek peak hours: the stop rule allows off-peak calls only")
        body = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                "response_format": {"type": "json_object"}, "max_tokens": max_tokens, "stream": False,
                "thinking": {"type": "enabled" if thinking else "disabled"}}
        data, err, t0 = None, "", time.time()
        for attempt in range(4):
            try:
                req = urllib.request.Request(f"{BASE}/chat/completions", data=json.dumps(body).encode(), method="POST",
                                             headers={"Authorization": f"Bearer {self.key}",
                                                      "Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=1200) as r:
                    data = json.load(r)
                err = ""
                break
            except urllib.error.HTTPError as e:
                err = f"HTTP {e.code}: {e.read()[:200].decode(errors='replace')}".replace(self.key, "***")
                if e.code not in (429, 500, 502, 503, 504):
                    break
            except Exception as e:  # network
                err = f"{type(e).__name__}: {e}".replace(self.key, "***")
            time.sleep(2 ** (attempt + 1))
        u = (data or {}).get("usage") or {}
        hit, miss = u.get("prompt_cache_hit_tokens", 0), u.get("prompt_cache_miss_tokens", u.get("prompt_tokens", 0))
        out = u.get("completion_tokens", 0)
        choice = ((data or {}).get("choices") or [{}])[0]
        row = {**{k: meta.get(k, "") for k in ("stage", "book", "unit", "step", "attempt")},
               "started_utc": start.isoformat(timespec="seconds"), "model": model, "thinking": int(thinking),
               "input": u.get("prompt_tokens", 0), "cache_hit": hit, "cache_miss": miss, "output": out,
               "reasoning": (u.get("completion_tokens_details") or {}).get("reasoning_tokens", 0),
               "seconds": round(time.time() - t0, 1), "finish": choice.get("finish_reason", ""),
               "peak_usd": round(cost(model, hit, miss, out, True), 7),
               "billed_usd": round(cost(model, hit, miss, out, peak=is_peak(start)), 7),
               "error": err}
        self._record(row)
        if err:
            raise RuntimeError(err)
        return (choice.get("message") or {}).get("content") or "", row
