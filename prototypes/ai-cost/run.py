"""p4-08: write real books end to end with the judge and retries, on DeepSeek, and record every call.

  python run.py compare            # side comparison: one course chapter, 4 model settings, en + hi
  python run.py basic              # stage A: the 8 Basic books
  python run.py premium-en         # stage B (forecast first)
  python run.py premium-hi         # stage C (forecast first)
Throwaway prototype; see QUESTION.md. Needs jsonschema (pip install jsonschema).
"""
import csv, json, math, re, sys, threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from jsonschema import Draft202012Validator
from ds import CAP_BILLED, RESULTS, CapReached, Ledger, cost

SCHEMA = json.loads((Path(__file__).parent / "book-schema.json").read_text())
WORDS_PER_PAGE = {"course-workbook": 269, "how-to-guide": 126, "reference-case-book": 155, "picture-book": 24}
TOPICS = {
    "course-workbook": ("Personal finance basics for first-time earners in India", "adult"),
    "reference-case-book": ("Common problems in home kitchen gardens", "adult"),
    "how-to-guide": ("How to start and run a home tiffin service", "adult"),
    "picture-book": ("A little elephant who learns to share", "child"),
}
EXTRAS = {t: ["tips", "mcqs", "qna"] for t in TOPICS}
EXTRAS["course-workbook"] = ["tips", "worksheet", "mcqs", "qna", "checklist"]
CASE_HEADINGS = ["Situation", "What it is", "How to check", "What to do", "Advice", "When to review", "What can go wrong"]
LANG = {"en": "English", "hi": "Hindi (Devanagari script)"}
MODEL = "deepseek-flash"
UNITS_CSV = ["book", "unit", "target_words", "words", "write_calls", "code_fails", "judge1_pass", "judge1_mean",
             "judge2_pass", "judge2_mean", "final_pass", "json_chars", "reader_chars", "issues"]
lock = threading.Lock()

EXTRA_SHAPES = {
    "tips": '"tips": [3 × {"heading": short name, "text": one or two sentences}]',
    "worksheet": '"worksheet": {"title": str, "instructions": str, "items": [3 to 5 × {"kind": "write", "label": str} '
                 'or {"kind": "choose", "label": str, "options": [2 to 4 str]}]}',
    "mcqs": '"mcqs": [5 × {"question": str, "options": [4 str], "answer": index 0-3 of the correct option, '
            '"explanation": one sentence}]',
    "qna": '"qna": [3 × {"question": str, "modelAnswer": two to four sentences}]',
    "checklist": '"checklist": [4 × "I can ..." statements]',
}


def shape(btype, unit):
    ex = "{" + ", ".join(EXTRA_SHAPES[e] for e in EXTRAS[btype]) + "}"
    if btype == "course-workbook":
        return ('{"title": str, "intro": one line, "sections": [3 to 6 × {"heading": str, "paragraphs": [str, ...], '
                '"figureCaption": a short caption for a helpful picture, or null, "callouts": [0 to 2 × {"kind": '
                f'"tip" or "key-point", "text": str}}]}}], "summary": [1 or 2 paragraphs], "extras": {ex}}}')
    if btype == "how-to-guide":
        return ('{"title": str, "achieve": [paragraphs: what you will achieve], "needs": [bullet points: what you '
                'need], "steps": [4 to 8 × {"title": str, "text": [paragraphs], "figureCaption": str or null}], '
                f'"mistakes": [bullet points: common mistakes], "check": [paragraphs: how to check it worked], "extras": {ex}}}')
    if btype == "reference-case-book":
        return (f'{{"title": the category, "cases": [exactly {unit["cases"]} × {{"title": str, "parts": [exactly 7 '
                'arrays, in this order: ' + ", ".join(CASE_HEADINGS) + '; each array holds 1 or 2 blocks, each '
                '{"kind": "paragraph", "text": str} or {"kind": "list", "items": [str, ...]}]}], '
                f'"extras": {ex}}}')
    return (f'{{"title": str, "pages": [exactly {unit["pages"]} × {{"text": 1 to 3 short sentences}}]}}')


def keep(meta, text, note=""):
    d = RESULTS / "raw" / meta["book"]
    d.mkdir(parents=True, exist_ok=True)
    (d / f"{meta['unit']}-{meta['step']}-{meta['attempt']}.txt").write_text(text + ("\n--- check: " + note if note else ""))


def ask(led, meta, system, user, thinking=False, model=MODEL):
    text, row = led.chat(model=model, thinking=thinking, system=system, user=user, meta=meta)
    try:
        v = json.loads(text)
        keep(meta, text)
        return (v if isinstance(v, dict) else None), row, text
    except json.JSONDecodeError as e:
        keep(meta, text, f"not JSON: {e}")
        return None, row, text


IMG = lambda: {"asset": "placeholder", "source": "generated"}
fig = lambda c: {"image": IMG(), "caption": c} if isinstance(c, str) and c.strip() else None


def to_schema(btype, raw):
    """The model writes no image objects; fill the places with placeholders, as the images module would."""
    c = json.loads(json.dumps(raw))
    if btype == "course-workbook":
        c["openerImage"] = IMG()
        for s in c.get("sections", []):
            s["figure"] = fig(s.pop("figureCaption", None))
            s.setdefault("callouts", [])
    elif btype == "how-to-guide":
        for s in c.get("steps", []):
            s["figure"] = fig(s.pop("figureCaption", None))
    elif btype == "reference-case-book":
        for k in c.get("cases", []):
            k["photo"] = IMG()
    elif btype == "picture-book":
        for p in c.get("pages", []):
            p["picture"] = IMG()
    return c


BODY = {"course-workbook": "CourseBody", "how-to-guide": "HowToBody", "reference-case-book": "CaseBody"}


def validate(btype, c, extras_only=False):
    defs = {"$schema": "https://json-schema.org/draft/2020-12/schema", "$defs": SCHEMA["$defs"]}
    if extras_only:
        doc, ref = c, "#/$defs/Extras"
    elif btype == "picture-book":
        doc, ref = {"parts": [c], "letsTalkAndPlay": None}, "#/$defs/PictureBody"
    else:
        doc, ref = {"chapters": [c]}, f"#/$defs/{BODY[btype]}"
    errs = sorted(Draft202012Validator({**defs, "$ref": ref}).iter_errors(doc), key=lambda e: e.path)
    out = [f"{'/'.join(map(str, e.path))}: {e.message[:120]}" for e in errs[:3]]
    ex = c if extras_only else c.get("extras")
    if ex is not None and sorted(ex) != sorted(EXTRAS[btype]):
        out.append(f"extras must be exactly {EXTRAS[btype]}")
    return out


SKIP = {"kind", "asset", "source"}


def strings(x, key=None):
    if isinstance(x, str):
        return [] if key in SKIP else [x]
    if isinstance(x, list):
        return [s for v in x for s in strings(v, key)]
    if isinstance(x, dict):
        return [s for k, v in x.items() for s in strings(v, k)]
    return []


def words(c):
    return sum(len(s.split()) for s in strings(c))


def devanagari_share(c):
    t = " ".join(strings(c))
    dev, lat = len(re.findall(r"[\u0900-\u097F]", t)), len(re.findall(r"[A-Za-z]", t))
    return dev / max(1, dev + lat)


def code_check(book, c, target, extras_only=False):
    p = validate(book["type"], c, extras_only)
    w = words(c)
    if not extras_only and not (0.7 * target <= w <= 1.5 * target):
        p.append(f"{w} words, target {target} (70% to 150%)")
    if book["lang"] == "hi" and devanagari_share(c) < 0.8:
        p.append(f"Devanagari share {devanagari_share(c):.2f} < 0.80")
    return p


JUDGE_SYS = ("You are a strict, independent book editor. Score one chapter of a book against a rubric. "
             "Criteria, each an integer 1 to 5: accuracy (facts correct, nothing unsafe or misleading), usefulness "
             "(practical value for this reader), clarity (fits the reader level), language (natural and correct in "
             "the book's language and script; for Hindi, no English beyond common terms), template (follows the "
             "book type's structure and the requested length). Answer in json: {\"scores\": {\"accuracy\": n, "
             "\"usefulness\": n, \"clarity\": n, \"language\": n, \"template\": n}, \"issues\": [short strings, the "
             "problems that cost points, empty if none]}.")


def judge(led, book, unit, c, attempt):
    user = (f"Book type: {book['type']}. Topic: {book['topic']}. Language: {LANG[book['lang']]}. Reader: "
            f"{book['level']}. Unit: {unit['label']} \"{unit['title']}\", about {unit['words']} words requested.\n\n"
            + json.dumps(c, ensure_ascii=False))
    j, row, _ = ask(led, {**book["meta"], "unit": unit["label"], "step": "judge", "attempt": attempt}, JUDGE_SYS, user,
                    model=book.get("judge_model", MODEL))
    s = (j or {}).get("scores") or {}
    vals = [s.get(k) for k in ("accuracy", "usefulness", "clarity", "language", "template")]
    if not all(isinstance(v, int) for v in vals):
        return False, 0.0, ["judge answer unreadable"]
    mean = sum(vals) / 5
    return min(vals) >= 3 and mean >= 3.5, mean, [str(i) for i in (j.get("issues") or [])][:6]


def writer_sys(book):
    return (f"You write books for readers in India. Write in {LANG[book['lang']]} only. Reader level: {book['level']}. "
            "Plain text in every string: no markdown, no line breaks. Answer with one json object only.")


def write_unit(led, book, unit, issues=None, attempt_base=0):
    """Write one unit with code checks and up to 2 retries. Returns (content, write_calls, code_fails, raw_text)."""
    sys_ = writer_sys(book)
    user = (f"Book: \"{book['title']}\", a {book['type']} on \"{book['topic']}\". Write {unit['label']} "
            f"{unit['n']} of {unit['of']}: \"{unit['title']}\" — {unit['brief']}\nLength: about {unit['words']} words in "
            f"total, extras included.\nJSON shape: {shape(book['type'], unit)}")
    if issues:
        user += "\nA reviewer found these problems in a previous draft; write it again and fix them: " + "; ".join(issues)
    fails, last = 0, None
    for k in range(3):
        raw, row, text = ask(led, {**book["meta"], "unit": unit["label"], "step": "rewrite" if issues else "write",
                                   "attempt": attempt_base + k + 1}, sys_, user + (f"\nFix: {'; '.join(last)}" if last else ""),
                             thinking=book.get("thinking", False), model=book.get("model", MODEL))
        if raw is None:
            last = ["the answer was not valid JSON"]
        else:
            c = to_schema(book["type"], raw)
            last = code_check(book, c, unit["words"])
            keep({**book["meta"], "unit": unit["label"], "step": "check-" + ("rewrite" if issues else "write"),
                  "attempt": attempt_base + k + 1}, "; ".join(last) or "ok")
            if not last:
                return c, k + 1, fails, text
        fails += 1
    return (to_schema(book["type"], raw) if raw else None), 3, fails, text


def do_unit(led, book, unit):
    c, calls, fails, text = write_unit(led, book, unit)
    rec = {"book": book["id"], "unit": unit["label"], "target_words": unit["words"], "write_calls": calls,
           "code_fails": fails}
    if c is None:
        rec.update(words=0, final_pass=False, issues="no valid JSON after 3 calls")
        return None, rec
    p1, m1, iss = judge(led, book, unit, c, 1)
    rec.update(judge1_pass=p1, judge1_mean=m1)
    final, p2 = p1, ""
    if not p1:
        c2, calls2, fails2, text2 = write_unit(led, book, unit, issues=iss, attempt_base=calls)
        rec["write_calls"] += calls2
        rec["code_fails"] += fails2
        if c2 is not None:
            c, text = c2, text2
            p2, m2, iss = judge(led, book, unit, c, 2)
            rec.update(judge2_pass=p2, judge2_mean=m2)
            final = p2
    rec.update(words=words(c), final_pass=final, json_chars=len(text),
               reader_chars=sum(len(s) for s in strings(c)), issues=" | ".join(iss)[:400])
    return c, rec


def plan_units(btype, pages, outline_units):
    body = pages - 4
    total = body * WORDS_PER_PAGE[btype]
    n = len(outline_units)
    units = []
    for i, u in enumerate(outline_units):
        unit = {"n": i + 1, "of": n, "title": u.get("title", f"Part {i + 1}"), "brief": u.get("brief", ""),
                "label": f"{'part' if btype == 'picture-book' else 'chapter'}-{i + 1:02d}"}
        if btype == "reference-case-book":
            unit["cases"] = body // n + (1 if i < body % n else 0)
            unit["words"] = unit["cases"] * 155
        elif btype == "picture-book":
            unit["pages"] = body // n + (1 if i < body % n else 0)
            unit["words"] = unit["pages"] * 24
        else:
            unit["words"] = round(total / n)
        units.append(unit)
    return units


def unit_count(btype, pages):
    body = pages - 4
    return {"course-workbook": max(3, round(body * 269 / 1800)), "how-to-guide": max(3, round(body * 126 / 1000)),
            "reference-case-book": math.ceil(body / 6), "picture-book": math.ceil(body / 6)}[btype]


def outline(led, book):
    n = unit_count(book["type"], book["pages"])
    kind = "parts of a picture book" if book["type"] == "picture-book" else "chapters"
    if book["type"] == "reference-case-book":
        kind = "chapters, each a category of cases"
    user = (f"Plan a {book['type']} book on \"{book['topic']}\", {book['pages']} pages, with exactly {n} {kind}. "
            'JSON shape: {"title": str, "subtitle": str, "backCover": [1 to 3 paragraphs], "units": [exactly '
            f'{n} × {{"title": str, "brief": one sentence on what it covers}}]}}')
    for k in range(3):
        o, row, _ = ask(led, {**book["meta"], "unit": "outline", "step": "outline", "attempt": k + 1}, writer_sys(book), user)
        if o and isinstance(o.get("units"), list) and abs(len(o["units"]) - n) <= max(1, n // 10):
            return o
    raise RuntimeError(f"no usable outline for {book['id']}")


def make_book(btype, tier, lang):
    topic, level = TOPICS[btype]
    pages = 50 if tier == "basic" else 300
    bid = f"{btype}-{tier}-{lang}"
    return {"id": bid, "type": btype, "tier": tier, "lang": lang, "pages": pages, "topic": topic, "level": level,
            "meta": {"stage": tier if tier == "basic" else f"premium-{lang}", "book": bid}}


def run_books(led, books, workers=12):
    with ThreadPoolExecutor(workers) as pool:
        outs = dict(zip([b["id"] for b in books], pool.map(lambda b: outline(led, b), books)))
        jobs = []
        for b in books:
            o = outs[b["id"]]
            b["title"] = o.get("title", b["topic"])
            b["outline"] = o
            b["units"] = plan_units(b["type"], b["pages"], o["units"])
            jobs += [(b, u) for u in b["units"]]
        if any(b["type"] == "picture-book" for b in books):
            pass
        results = list(pool.map(lambda bu: safe_unit(led, *bu), jobs))
        extras = {b["id"]: pool.submit(picture_extras, led, b) for b in books if b["type"] == "picture-book"}
        extras = {k: v.result() for k, v in extras.items()}
    by_book = {}
    for (b, u), (c, rec) in zip(jobs, results):
        by_book.setdefault(b["id"], []).append((u, c, rec))
    for b in books:
        save_book(b, by_book.get(b["id"], []), extras.get(b["id"]))


def safe_unit(led, b, u):
    try:
        return do_unit(led, b, u)
    except CapReached as e:
        return None, {"book": b["id"], "unit": u["label"], "target_words": u["words"], "issues": f"not run: {e}"}
    except Exception as e:
        return None, {"book": b["id"], "unit": u["label"], "target_words": u["words"], "issues": f"error: {e}"[:300]}


def picture_extras(led, book):
    """A picture book's Let's talk and play: the extras once, after the last part."""
    ex = "{" + ", ".join(EXTRA_SHAPES[e] for e in EXTRAS["picture-book"]) + "}"
    user = (f"Book: \"{book['title']}\", a picture book for a child on \"{book['topic']}\". Write its \"Let's talk "
            f"and play\" page for a parent and child. JSON shape: {ex}")
    for k in range(3):
        try:
            raw, row, text = ask(led, {**book["meta"], "unit": "letsTalkAndPlay", "step": "write", "attempt": k + 1},
                                 writer_sys(book), user)
        except Exception:
            return None
        if raw and not code_check(book, raw, 0, extras_only=True):
            return raw
    return None


def save_book(b, units, extras):
    units.sort(key=lambda x: x[0]["n"])
    contents = [c for _, c, _ in units if c is not None]
    body = ({"parts": contents, "letsTalkAndPlay": extras} if b["type"] == "picture-book" else {"chapters": contents})
    o = b["outline"]
    book = {"profile": {"type": b["type"], "language": b["lang"], "pagesOrdered": b["pages"], "tier": b["tier"],
                        "readerLevel": b["level"], "topic": b["topic"],
                        "extrasOrdered": {e: e in EXTRAS[b["type"]] for e in EXTRA_SHAPES}},
            "cover": {"title": o.get("title"), "subtitle": o.get("subtitle")}, "backCover": o.get("backCover"),
            "body": body, "_prototype_note": "p4-08: AI-written parts only; image places hold placeholder ids"}
    (RESULTS / "books").mkdir(parents=True, exist_ok=True)
    (RESULTS / "books" / f"{b['id']}.json").write_text(json.dumps(book, ensure_ascii=False, indent=1))
    path = RESULTS / "units.csv"
    with lock:
        new = not path.exists()
        with path.open("a", newline="") as f:
            w = csv.DictWriter(f, UNITS_CSV)
            if new:
                w.writeheader()
            for _, _, rec in units:
                w.writerow({k: rec.get(k, "") for k in UNITS_CSV})


def compare(led):
    """One course chapter on four model settings, English and Hindi; judged by deepseek-flash."""
    settings = [("deepseek-flash", False), ("deepseek-flash", True), ("deepseek-v4-pro", False), ("deepseek-v4-pro", True)]
    unit = {"n": 2, "of": 8, "title": "Making your first monthly budget", "label": "chapter-02",
            "brief": "how to list income and spending, set limits, and track them for a month", "words": 1800}
    jobs = []
    for lang in ("en", "hi"):
        for model, think in settings:
            b = make_book("course-workbook", "basic", lang)
            tag = f"{model}{'-think' if think else ''}"
            b.update(id=f"compare-{lang}-{tag}", title="Money basics for first-time earners", model=model, thinking=think,
                     meta={"stage": "compare", "book": f"compare-{lang}-{tag}"})
            jobs.append(b)
    with ThreadPoolExecutor(8) as pool:
        res = list(pool.map(lambda b: safe_unit(led, b, dict(unit)), jobs))
    (RESULTS / "compare").mkdir(parents=True, exist_ok=True)
    with (RESULTS / "compare.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, ["setting"] + UNITS_CSV)
        w.writeheader()
        for b, (c, rec) in zip(jobs, res):
            w.writerow({"setting": b["id"], **{k: rec.get(k, "") for k in UNITS_CSV}})
            if c:
                (RESULTS / "compare" / f"{b['id']}.json").write_text(json.dumps(c, ensure_ascii=False, indent=1))


def forecast(led, books):
    """Billed USD for a stage, from output tokens per requested word measured in the Basic stage, same language."""
    rows = [r for r in led.rows if r["stage"] == "basic" and not r["error"]]
    lang = books[0]["lang"]
    mine = [r for r in rows if r["book"].endswith(f"-{lang}")]
    req_words = sum((b0["pages"] - 4) * WORDS_PER_PAGE[b0["type"]] for b0 in
                    [make_book(t, "basic", lang) for t in TOPICS])
    peak = sum(float(r["peak_usd"]) for r in mine)
    stage_words = sum((b["pages"] - 4) * WORDS_PER_PAGE[b["type"]] for b in books)
    return peak * stage_words / req_words / 2  # billed off-peak = half of peak


def main():
    led = Ledger()
    stage = sys.argv[1]
    bal = RESULTS / "balance.json"
    hist = json.loads(bal.read_text()) if bal.exists() else []
    hist.append({"when": f"before {stage}", "balance": led.balance(), "ledger_billed": led.billed()})
    bal.write_text(json.dumps(hist, indent=1))
    try:
        if stage == "compare":
            compare(led)
        else:
            tier, lang = ("basic", None) if stage == "basic" else ("premium", stage.split("-")[1])
            books = [make_book(t, tier, l) for t in TOPICS for l in ([lang] if lang else ["en", "hi"])]
            if tier == "premium":
                f = forecast(led, books)
                print(f"forecast billed for {stage}: ${f:.3f}; billed so far ${led.billed():.3f}; cap ${CAP_BILLED}")
                if led.billed() + f > CAP_BILLED:
                    print("NOT RUN: forecast passes the cap")
                    hist.append({"when": f"{stage} not run", "forecast_billed": f, "ledger_billed": led.billed()})
                    bal.write_text(json.dumps(hist, indent=1))
                    return
            run_books(led, books)
    finally:
        hist.append({"when": f"after {stage}", "balance": led.balance(), "ledger_billed": led.billed(),
                     "ledger_peak": led.peak()})
        bal.write_text(json.dumps(hist, indent=1))
        print(f"billed ${led.billed():.4f}, peak ${led.peak():.4f}, calls {len(led.rows)}")


if __name__ == "__main__":
    main()
