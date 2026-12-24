"""AC3: what happens when a case's text exceeds one page.

  python3 measure_ac3.py WORK RESULTS

1. Capacity of each of the seven parts of the Phase 3 case page (fixed rows, overflow hidden),
   measured in Chrome's layout with --dump-dom: the most words a part holds before it overflows.
2. The same case page printed to PDF with too much text: the page count does not change.
3. The feature-05 D3 page (rows grow, the case runs onto the next page), printed to PDF at
   growing lengths: pages taken per case, and what that does to a 24-page book.
"""
import csv
import json
import os
import re
import sys
import zlib

from pf import chrome, pdf, themes
from pf import html as H
from pf.text import Stream

WORK, RESULTS = sys.argv[1], sys.argv[2]
os.makedirs(WORK, exist_ok=True)
cb = themes.CaseBook()
words = Stream(cb.corpus, 11).words(4000).split()


def write_csv(name, header, rows):
    with open(os.path.join(RESULTS, name), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


# The sample's own cases: items and words per part (what the designer fitted by hand).
sample = []
for n in list(range(6, 10)) + list(range(12, 16)) + list(range(18, 21)):
    parts = H.children(H.inner([c for c in H.children(H.inner(cb.s.page(n))) if H.has_class(c, "parts")][0]))
    row = []
    for p in parts:
        body = H.children(H.inner(p))[1]
        items = re.findall(r"<li>(.*?)</li>", body, re.S) or re.findall(r"<p>(.*?)</p>", body, re.S)
        row.append((len(items), sum(len(H.text_of(i).split()) for i in items)))
    sample.append((n, row))
longest = max(sample, key=lambda s: sum(w for _, w in s[1]))

# 1. Part capacity in the fixed page, by layout (dump-dom).
script = """
<pre id="out"></pre><script>
const W = %s, BASE = %s;
function ul(k, per){let o=[];for(let i=0;i<k;i+=per){o.push(W.slice(i,Math.min(k,i+per)).join(' '));}
  return '<ul>'+o.map(x=>'<li>'+x+'</li>').join('')+'</ul>';}
const parts=[...document.querySelectorAll('.part')];
const over=p=>p.scrollHeight>p.clientHeight;
let res={parts:[],scale:null,rows_px:parts.map(p=>p.getBoundingClientRect().height),
         parts_box_px:document.querySelector('.parts').getBoundingClientRect().height};
parts.forEach((p,i)=>{const box=p.children[1];const orig=box.innerHTML;
  for(const form of ['bullets8','paragraph','one_line_bullets']){let fit=0;
    for(let k=1;k<=600;k++){box.innerHTML=form=='paragraph'?'<p>'+W.slice(0,k).join(' ')+'</p>':ul(k,form=='bullets8'?8:1);
      if(over(p))break;fit=k;}
    res.parts.push({part:i,form:form,max_words:fit,row_px:p.clientHeight});}
  box.innerHTML=orig;});
for(let m=1.0;m<=4.0;m+=0.05){let off=0;let total=0;
  parts.forEach((p,i)=>{const [n,w]=BASE[i];const per=Math.max(1,Math.round(w*m/n));let o=[];
    for(let j=0;j<n;j++){o.push(W.slice(off,off+per).join(' '));off+=per;total+=per;}
    p.children[1].innerHTML='<ul>'+o.map(x=>'<li>'+x+'</li>').join('')+'</ul>';});
  const bad=parts.map((p,i)=>over(p)?i:-1).filter(i=>i>=0);
  if(bad.length){res.scale={first_overflow_m:+m.toFixed(2),words_then:total,parts_over:bad};break;}
  res.last_fit={m:+m.toFixed(2),words:total};}
document.getElementById('out').textContent=JSON.stringify(res);
</script>"""
page = cb.case_page([["x"]] * 7)
page = re.sub(r'<a class="pf-pb[^>]*></a>', "", page)
dom_html = themes.doc(cb.s.css, page + script % (json.dumps(words), json.dumps(longest[1])), "en")
hp = os.path.join(WORK, "case-capacity.html")
open(hp, "w", encoding="utf-8").write(dom_html)
out, dom_secs = chrome.dump_dom(hp)
cap = json.loads(re.search(r'<pre id="out">(.*?)</pre>', out, re.S).group(1).replace("&quot;", '"'))
rows = []
for r in cap["parts"]:
    i = r["part"]
    s_words = [s[1][i][1] for s in sample]
    rows.append([i + 1, cb.PARTS[i], r["form"], r["max_words"], r["row_px"], max(s_words), round(sum(s_words) / len(s_words), 1)])
write_csv("ac3_part_capacity.csv", ["part", "heading", "text_form", "max_words_fixed_row", "row_height_css_px",
                                    "sample_max_words", "sample_mean_words"], rows)


OVER_JS = ("<pre id=over></pre><script>document.getElementById('over').textContent=JSON.stringify("
           "[...document.querySelectorAll('section.page')].map(p=>[...p.querySelectorAll('.part')]"
           ".filter(x=>x.scrollHeight>x.clientHeight).length))</script>")


def part_clips(path):
    """Per page, the heights (pt) of the clip rectangles Chrome wrote for the seven parts
    (the rectangles as wide as the text block, 480 pt), top to bottom."""
    data = open(path, "rb").read()
    out = []
    for m in re.finditer(rb"stream\r?\n", data):
        end = data.find(b"endstream", m.end())
        try:
            x = zlib.decompress(data[m.end():end]).decode("latin-1")
        except zlib.error:
            continue
        if " re" not in x:
            continue
        rects = {}
        for r in re.finditer(r"([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) re\nW\*? n", x):
            px, py, w, h = (float(v) * 0.24 for v in r.groups())
            if abs(w - 480) < 1:
                rects[round(py, 1)] = h
        if rects:
            out.append([rects[k] for k in sorted(rects)])
    return out


# 2 and 3. Cases built from the longest sample case's shape, every part scaled by m.
def case_texts(m, seed):
    st = Stream(cb.corpus, seed).words(3000).split()
    off, out = 0, []
    for n, w in longest[1]:
        per = max(1, round(w * m / n))
        out.append([" ".join(st[off + j * per: off + (j + 1) * per]) for j in range(n)])
        off += n * per
    return out


scales = [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0]
grow_rows = []
GROW = cb.grow_css(cap["rows_px"])
for mode in ("fixed", "rows", "share"):
    body = ""
    for i, m in enumerate(scales):
        p = cb.case_page(case_texts(m, i + 1), mode)
        p = p.replace('<div class="rh">', f'<a class="pf-pb s" href="https://p.invalid/case{i}.s"></a><div class="rh">', 1)
        p = p.replace("https://p.invalid/p", f"https://p.invalid/case{i}p")
        body += p
    html = themes.doc(cb.s.css, body, "en", cb.page_css + GROW)
    hp, pp = os.path.join(WORK, f"case-{mode}.html"), os.path.join(WORK, f"case-{mode}.pdf")
    open(hp, "w", encoding="utf-8").write(html)
    secs = chrome.pdf(hp, pp)
    pages = pdf.read(pp)
    idx = pdf.probe_index(pages)
    if mode == "fixed":
        # Same file in Chrome's screen layout: how many parts overflow their row, per case.
        dh = hp[:-5] + "-dom.html"
        open(dh, "w", encoding="utf-8").write(html.replace("</body>", OVER_JS + "</body>"))
        dom_over = json.loads(re.search(r'<pre id="over">(.*?)</pre>', chrome.dump_dom(dh)[0], re.S).group(1))
        clips = part_clips(pp)
    starts = [idx[f"case{i}.s"][0][0] for i in range(len(scales))] + [len(pages) + 1]
    for i, m in enumerate(scales):
        n_words = sum(len(x.split()) for part in case_texts(m, i + 1) for x in part)
        over_dom = over_pdf = ""
        if mode == "fixed":
            over_dom = dom_over[i]
            over_pdf = sum(1 for k, h in enumerate(clips[starts[i] - 1]) if h > cap["rows_px"][k] * 0.75 + 0.5)
        grow_rows.append([mode, m, n_words, starts[i + 1] - starts[i], over_dom, over_pdf, len(pages), round(secs, 2)])

# Effect on a book: the 24-page case book (3 chapters of 4, 4, 3 cases) with k cases long enough to
# take two pages, for each D3 reading (the smallest scale above that took two pages).
book_rows = []
for mode in ("rows", "share"):
    spill = min(r[1] for r in grow_rows if r[0] == mode and r[3] >= 2)
    for k in range(0, 5):
        html = cb.book([4, 4, 3], probes=False)
        i = [0]

        def swap(mm):
            j = i[0]
            i[0] += 1
            return cb.case_page(case_texts(spill, 50 + j), mode) if j < k else mm.group(0)

        html = re.sub(r'<section class="page ">(?:(?!</section>).)*?<div class="parts">.*?</section>', swap, html, flags=re.S)
        html = html.replace("</style>", GROW + "</style>", 1)
        hp = os.path.join(WORK, f"case-book-{mode}-long{k}.html")
        pp = hp[:-5] + ".pdf"
        open(hp, "w", encoding="utf-8").write(html)
        secs = chrome.pdf(hp, pp)
        book_rows.append(["case-en", 24, mode, spill, k, pdf.page_count(pp), round(secs, 2)])

write_csv("ac3_case_growth.csv", ["page_kind", "scale_vs_longest_sample_case", "case_words", "pdf_pages_taken",
                                  "parts_over_their_row_screen_dom", "parts_drawn_past_their_row_in_pdf",
                                  "pdf_pages_in_file", "render_s"], grow_rows)
write_csv("ac3_book_effect.csv", ["theme", "ordered_N", "d3_reading", "scale_of_long_cases", "long_cases", "pdf_pages",
                                  "render_s"], book_rows)
summary = {"longest_sample_case_page": longest[0], "longest_sample_parts_items_words": longest[1],
           "sample_case_words": {n: sum(w for _, w in r) for n, r in sample},
           "dom": {k: v for k, v in cap.items() if k != "parts"}, "capacity_dump_dom_s": round(dom_secs, 2)}
json.dump(summary, open(os.path.join(RESULTS, "ac3_summary.json"), "w"), indent=1)
print(json.dumps(summary, indent=1))
for r in rows:
    print(r)
for r in grow_rows + book_rows:
    print(r)
