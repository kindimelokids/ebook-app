"""Q1: grade check_pdf.py's JSON against the quoted print rules (sources in the README's rule table).

usage: python grade.py check-A.json check-B.json OUT.json   -> prints one markdown row per rule and file
Binding is on the left: on an odd page the inside edge is the left one.
Grades: pass, FAIL, advice not met (a "should", "recommend" or "prefer"), n/a, or a note where the rule is unclear.
"""
import json
import sys

A4 = (595.28, 841.89)
BLEED = 9.0    # 0.125 in, in points


def margins(d):
    """Smallest inked distance to the trim per side, over pages whose ink does not reach the trim edge."""
    out = {"inside": 9, "outside": 9, "top": 9, "bottom": 9}
    edge_pages = []
    for p in d["page_boxes"]:
        m = p["ink_to_trim_in"]
        if m is None:
            continue
        if min(m.values()) <= 0.01:
            edge_pages.append(p["page"])
            continue
        odd = p["page"] % 2 == 1
        inside, outside = (m["left"], m["right"]) if odd else (m["right"], m["left"])
        for k, v in (("inside", inside), ("outside", outside), ("top", m["top"]), ("bottom", m["bottom"])):
            out[k] = min(out[k], v)
    return out, edge_pages


def bleed_ok(d):
    """True if every page is the trim plus 0.125 in on top, bottom and the outside edge, with a TrimBox saying so."""
    for p in d["page_boxes"]:
        t, m = p["trim"], p["media"]
        if not t:
            return False
        odd = p["page"] % 2 == 1
        want = [0.0, BLEED, A4[0], BLEED + A4[1]] if odd else [BLEED, BLEED, BLEED + A4[0], BLEED + A4[1]]
        if any(abs(a - b) > 0.05 for a, b in zip(t, want)):
            return False
        if abs(m[2] - (A4[0] + BLEED)) > 0.05 or abs(m[3] - (A4[1] + 2 * BLEED)) > 0.05:
            return False
    return True


def grade(d, sample):
    mg, edge = margins(d)
    pages = d["pages"]
    media = d["page_boxes"][0]["media"]
    trim = d["page_boxes"][0]["trim"] or media
    tw, th = trim[2] - trim[0], trim[3] - trim[1]
    has_bleed = bool(d["page_boxes"][0]["trim"])
    fonts_ok = all(f["embedded"] for f in d["fonts"])
    full = [f["base"] for f in d["fonts"] if not f["subset"]]
    ppi = [i["ppi"] for i in d["images"]]
    spaces = set(d["colour_operators"]) | {i["colour_space"] for i in d["images"]} | set(d["shadings"])
    icc = any("ICCBased" in s for s in spaces)
    cmyk_or_grey = all(s in ("DeviceCMYK", "DeviceGray", "ICCBased(N=1)", "ICCBased(N=4)", "Pattern") for s in spaces)
    small_fill = d["text_le_24pt_fill"]
    k_only = all(k.startswith("DeviceCMYK [0.0, 0.0, 0.0, 1.0]") for k in small_fill if "[1.0, 1.0, 1.0" not in k)
    kdp_inside = 0.375 if pages <= 150 else 0.5 if pages <= 300 else 0.625
    kdp_out = 0.375 if has_bleed else 0.25
    g = {}
    g["page count >= 24 (KDP)"] = ("n/a (a sample)" if sample else ("pass" if pages >= 24 else "FAIL"), pages)
    g["trim size A4 (all three)"] = ("pass" if abs(tw - A4[0]) < 0.5 and abs(th - A4[1]) < 0.5 else "FAIL",
                                     f"{tw:.2f} x {th:.2f} pt (A4 {A4[0]} x {A4[1]}); off by {tw - A4[0]:+.2f}, {th - A4[1]:+.2f} pt")
    g["bleed where art reaches the edge (KDP, IngramSpark)"] = (
        "n/a (no art at the edge)" if not edge else ("pass" if bleed_ok(d) else "FAIL"),
        f"pages with ink at the trim edge: {edge or 'none'}; TrimBox: {'yes' if has_bleed else 'no'}; page 1 media {media}")
    g["fonts embedded (all three)"] = ("pass" if fonts_ok else "FAIL", f"{len(d['fonts'])} fonts, all embedded: {fonts_ok}")
    g["fonts fully embedded, not subsets (KDP recommends)"] = ("pass" if len(full) == len(d["fonts"]) else "advice not met",
                                                               f"{len(d['fonts']) - len(full)} of {len(d['fonts'])} are subsets")
    g["images >= 300 ppi (KDP; IngramSpark recommends)"] = ("n/a (no images)" if not ppi else ("pass" if min(ppi) >= 299.5 else "FAIL"),
                                                           f"ppi: {ppi or '-'}")
    g["colour: greyscale or CMYK (Pothi)"] = ("pass" if cmyk_or_grey else "FAIL", f"colour spaces: {sorted(spaces)}")
    g["no ICC profiles (IngramSpark)"] = ("FAIL" if icc else "pass", f"ICCBased used: {icc}")
    g["text <= 24 pt in 100% black only (IngramSpark)"] = ("pass" if k_only else "FAIL as written",
                                                          f"fills of text <= 24 pt (runs): {small_fill}")
    g["transparency flattened (KDP; Pothi: images flattened)"] = ("pass" if not d["transparency"] else "FAIL", d["transparency"] or "none found")
    g["text >= 7 pt (KDP)"] = ("pass" if (d["smallest_text_pt"] or 99) >= 7 else "FAIL", f"smallest {d['smallest_text_pt']} pt")
    g["PDF/X, X-1a preferred (KDP)"] = ("pass" if d["pdfx_version"] else "advice not met",
                                       f"GTS_PDFXVersion: {d['pdfx_version']}; OutputIntents: {d['output_intents']}")
    g["no bookmarks, comments, annotations (KDP)"] = ("pass" if not d["outlines"] and not d["annotations"] else "FAIL",
                                                     f"bookmarks: {d['outlines']}; annotations: {d['annotations']}")
    g["KDP margins: inside by page count; outside, top, bottom 0.25 in (0.375 with bleed)"] = (
        "pass" if mg["inside"] >= kdp_inside and min(mg["outside"], mg["top"], mg["bottom"]) >= kdp_out else "FAIL",
        f"needs inside >= {kdp_inside}, others >= {kdp_out}; measured {mg}")
    g["IngramSpark margins >= 0.5 in every side (recommended)"] = ("pass" if min(mg.values()) >= 0.5 else "advice not met", mg)
    pothi = min(mg.values()) >= 0.6 or (min(mg.values()) >= 0.5 and mg["inside"] >= 0.75)
    g["Pothi margins >= 0.6 in, or 0.5 in plus 0.25 in gutter"] = ("pass" if pothi else "FAIL", mg)
    return g


def main(a, b, out):
    res = {"A (demo, Chrome)": grade(json.load(open(a)), sample=False),
           "B (Typst print interior)": grade(json.load(open(b)), sample=True)}
    json.dump(res, open(out, "w"), indent=1, default=str)
    rules = list(res["A (demo, Chrome)"])
    print("| Rule | A: demo, Chrome | B: Typst print interior |\n|---|---|---|")
    for r in rules:
        ga, gb = res["A (demo, Chrome)"][r], res["B (Typst print interior)"][r]
        print(f"| {r} | {ga[0]} | {gb[0]} |")
    for f, g in res.items():
        print(f"\n{f}")
        for r, (v, why) in g.items():
            print(f"- {r}: {v} — {why}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
