"""Contact sheet of PNG pages, laid out in HTML and screenshotted by the installed Chrome.

usage: python3 tools/contact.py OUT.png COLS WIDTH_PX LABEL PNG...
"""
import os
import shutil
import subprocess
import sys
import tempfile

CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")

out, cols, width, label, pngs = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], sys.argv[5:]
cell = width // cols
rows = (len(pngs) + cols - 1) // cols
# A4-ish cells: height 1.45 x width, plus a caption line
height = 40 + rows * (int(cell * 1.45) + 18)
tmp = tempfile.mkdtemp(prefix="rb-contact-")
try:
    items = "".join(
        f'<figure><img src="file://{os.path.abspath(p)}"><figcaption>{os.path.basename(os.path.dirname(p))}/{os.path.basename(p)[:-4]}</figcaption></figure>'
        for p in pngs)
    page = os.path.join(tmp, "c.html")
    with open(page, "w") as f:
        f.write(f"""<!DOCTYPE html><html><head><style>
body{{margin:0;font:12px Helvetica;background:#ddd}} h1{{font-size:14px;margin:8px 10px;height:24px}}
.g{{display:grid;grid-template-columns:repeat({cols},{cell}px)}}
figure{{margin:0;padding:2px}} img{{width:100%;display:block;background:#fff;outline:1px solid #888}}
figcaption{{height:14px;text-align:center}}</style></head><body><h1>{label}</h1><div class="g">{items}</div></body></html>""")
    subprocess.run([CHROME, "--headless=new", "--no-first-run", f"--user-data-dir={os.path.join(tmp, 'p')}",
                    "--hide-scrollbars", f"--window-size={width},{height}", f"--screenshot={os.path.abspath(out)}",
                    "--allow-file-access-from-files", "file://" + page], capture_output=True, timeout=300)
finally:
    shutil.rmtree(tmp, ignore_errors=True)
print(out)
