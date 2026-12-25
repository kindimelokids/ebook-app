"""Make the bench book's pictures: seeded, illustration-like JPEGs at each frame's 300 ppi size.

Drawn by the installed Chrome on a canvas (no image library needed): a sky gradient, ground, seeded
shapes in the theme's art palette, then per-pixel noise so a JPEG is about as large as a photo
would be. Each picture carries its id in big type and a corner mark at its top left, so placement,
cropping and flipping can be checked by eye. Sizes are the theme's frames (tokens.md):
cover 1890x1417, opener 2067x1240, section 1394x661.

usage: python3 images.py OUT_DIR N_OPENERS N_SECTIONS
"""
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile

CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
QUALITY = 0.85

JS = r"""
function rng(seed){let s=seed>>>0;return()=>{s=(s*1664525+1013904223)>>>0;return s/4294967296;};}
const PAL=['#5FA8A8','#E07A5F','#F2E9DC','#3D405B','#BFD8D8','#0B5C63','#F4B740'];
function draw(id,w,h,seed){
  const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');const r=rng(seed);
  const sky=g.createLinearGradient(0,0,0,h);sky.addColorStop(0,PAL[Math.floor(r()*7)]);sky.addColorStop(1,'#F2E9DC');
  g.fillStyle=sky;g.fillRect(0,0,w,h);
  g.fillStyle=PAL[3];g.globalAlpha=0.85;g.fillRect(0,h*0.72,w,h*0.28);g.globalAlpha=1;
  for(let i=0;i<40;i++){g.fillStyle=PAL[Math.floor(r()*7)];g.globalAlpha=0.5+r()*0.5;const x=r()*w,y=r()*h,s=(0.03+r()*0.18)*h;
    const k=Math.floor(r()*3);g.beginPath();
    if(k==0){g.arc(x,y,s,0,Math.PI*2);}else if(k==1){g.rect(x-s,y-s/2,2*s,s);}else{g.moveTo(x,y-s);g.lineTo(x+s,y+s);g.lineTo(x-s,y+s);g.closePath();}
    g.fill();}
  g.globalAlpha=1;
  const im=g.getImageData(0,0,w,h),d=im.data;
  for(let i=0;i<d.length;i+=4){const n=(r()-0.5)*36;d[i]+=n;d[i+1]+=n;d[i+2]+=n;}
  g.putImageData(im,0,0);
  g.fillStyle='#000';g.fillRect(0,0,h*0.12,h*0.12);g.fillStyle='#fff';g.fillRect(h*0.03,h*0.03,h*0.06,h*0.06);
  g.font='800 '+Math.round(h*0.28)+'px Avenir Next, Helvetica, sans-serif';g.textAlign='center';g.textBaseline='middle';
  g.lineWidth=h*0.02;g.strokeStyle='#fff';g.strokeText(id,w/2,h/2);g.fillStyle='#000';g.fillText(id,w/2,h/2);
  return c.toDataURL('image/jpeg',%Q%);
}
const JOBS=%JOBS%;const out={};
for(const [id,w,h,seed] of JOBS){out[id]=draw(id,w,h,seed);}
document.body.textContent=JSON.stringify(out);
"""


def jobs(n_open, n_sec):
    j = [["cover", 1890, 1417, 1]]
    j += [[f"o{i:03d}", 2067, 1240, 100 + i] for i in range(1, n_open + 1)]
    j += [[f"s{i:03d}", 1394, 661, 1000 + i] for i in range(1, n_sec + 1)]
    return j


def run(batch, out_dir):
    tmp = tempfile.mkdtemp(prefix="rb-img-")
    try:
        page = os.path.join(tmp, "draw.html")
        with open(page, "w") as f:
            f.write("<!DOCTYPE html><html><body><script>" +
                    JS.replace("%JOBS%", json.dumps(batch)).replace("%Q%", str(QUALITY)) + "</script></body></html>")
        r = subprocess.run([CHROME, "--headless=new", "--no-first-run", "--disable-extensions",
                            f"--user-data-dir={os.path.join(tmp, 'prof')}", "--dump-dom", "file://" + page],
                           capture_output=True, text=True, timeout=600)
        body = r.stdout[r.stdout.index("<body>") + 6:r.stdout.rindex("</body>")]
        body = body.replace("&amp;", "&").replace("&quot;", '"').replace("&lt;", "<").replace("&gt;", ">")
        for k, url in json.loads(body).items():
            with open(os.path.join(out_dir, k + ".jpg"), "wb") as f:
                f.write(base64.b64decode(url.split(",", 1)[1]))
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    out, n_open, n_sec = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    os.makedirs(out, exist_ok=True)
    js = jobs(n_open, n_sec)
    for i in range(0, len(js), 12):
        run(js[i:i + 12], out)
    files = [os.path.join(out, j[0] + ".jpg") for j in js]
    print(f"{len(files)} images, {sum(os.path.getsize(f) for f in files) / 1e6:.1f} MB")
