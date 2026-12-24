"""Print an HTML file to PDF with the installed headless Chrome, and time it."""
import os
import shutil
import subprocess
import tempfile
import time

from .pdf import css_scale

CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")


def version():
    return subprocess.run([CHROME, "--version"], capture_output=True, text=True).stdout.strip()


def _run(args, timeout):
    prof = tempfile.mkdtemp(prefix="pf-chrome-")
    try:
        t0 = time.perf_counter()
        r = subprocess.run([CHROME, "--headless=new", "--no-first-run", "--disable-extensions",
                            f"--user-data-dir={prof}"] + args,
                           capture_output=True, text=True, timeout=timeout)
        return r, time.perf_counter() - t0
    finally:
        shutil.rmtree(prof, ignore_errors=True)


def pdf(html_path, pdf_path, timeout=600):
    """Render html_path to pdf_path. Returns wall-clock seconds of the Chrome process."""
    if os.path.exists(pdf_path):
        os.remove(pdf_path)
    r, secs = _run(["--no-pdf-header-footer", f"--print-to-pdf={pdf_path}",
                    "file://" + os.path.abspath(html_path)], timeout)
    if not os.path.exists(pdf_path):
        raise RuntimeError(f"Chrome wrote no PDF for {html_path}: {r.stderr[-800:]}")
    scale = css_scale(pdf_path)
    if abs(scale - 3.125) > 1e-3:
        raise RuntimeError(f"{pdf_path}: printed at {scale / 3.125:.3f} of size (something is wider than the page)")
    return secs


def dump_dom(html_path, timeout=600):
    """Load html_path, let its inline script run, return the serialised DOM and seconds."""
    r, secs = _run(["--dump-dom", "file://" + os.path.abspath(html_path)], timeout)
    return r.stdout, secs
