"""The machine every number is measured on."""
import platform
import subprocess

from . import chrome


def sh(*a):
    return subprocess.run(a, capture_output=True, text=True).stdout.strip()


def info():
    return {"cpu": sh("sysctl", "-n", "machdep.cpu.brand_string"), "cores": sh("sysctl", "-n", "hw.ncpu"),
            "ram_gb": int(sh("sysctl", "-n", "hw.memsize")) // 2 ** 30, "macos": sh("sw_vers", "-productVersion"),
            "chrome": chrome.version(), "python": platform.python_version()}
