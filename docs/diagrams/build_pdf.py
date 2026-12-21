"""Renders docs/ARCHITECTURE.md to docs/ARCHITECTURE.pdf with Microsoft Edge (or Chrome) headless. No network.

Usage: python docs/diagrams/build_pdf.py [path/to/msedge-or-chrome]
Needs the `markdown` package (pip install markdown). Diagrams are embedded as data URIs.
"""
from __future__ import annotations

import base64
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import markdown

DOCS = Path(__file__).resolve().parent.parent
SRC, OUT = DOCS / "ARCHITECTURE.md", DOCS / "ARCHITECTURE.pdf"
# diagrams that need a page of their own
FULL_PAGE = {"architecture.svg", "sequence-e2e.svg"}

CSS = """
@page { size: A4; margin: 13mm 14mm 15mm 14mm;
  @bottom-center { content: "Lakhan Soni \\00b7  Supplier Portal architecture (Part B) \\00b7  page " counter(page) " of " counter(pages);
                   font: 7.5pt 'Segoe UI', Arial, sans-serif; color: #718096; } }
body { font: 9.2pt/1.4 'Segoe UI', Arial, sans-serif; color: #1a202c; }
h1 { font-size: 18pt; margin: 0 0 2pt; }
h2 { font-size: 12.5pt; margin: 13pt 0 4pt; padding-bottom: 2pt; border-bottom: 1.2pt solid #2b6cb0; color: #1a365d; break-after: avoid; }
h3 { font-size: 10.5pt; margin: 9pt 0 3pt; color: #2a4365; break-after: avoid; }
p { margin: 3pt 0 5pt; }
ul, ol { margin: 3pt 0 5pt; padding-left: 16pt; }
li { margin: 1.5pt 0; }
code { font: 8.4pt Consolas, 'Courier New', monospace; background: #f1f5f9; padding: 0 2pt; border-radius: 2pt; }
table { border-collapse: collapse; width: 100%; margin: 4pt 0 7pt; font-size: 8.3pt; line-height: 1.32; }
th, td { border: 0.6pt solid #cbd5e0; padding: 2.2pt 4.5pt; vertical-align: top; text-align: left; }
th { background: #edf2f7; }
tr { break-inside: avoid; }
p.fig { margin: 6pt 0; text-align: center; break-inside: avoid; }
p.fig img { width: 100%; }
p.fig.full { break-before: page; }
p.fig.full img { max-height: 262mm; width: auto; max-width: 100%; }
"""


def build_html() -> str:
    body = markdown.markdown(SRC.read_text(encoding="utf-8"), extensions=["tables", "sane_lists"])

    body = re.sub(r'<p><img alt="([^"]*)" src="([^"]+\.svg)" ?/?></p>', _figure, body)
    return f'<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Supplier Portal architecture</title><style>{CSS}</style></head><body>{body}</body></html>'


def _figure(m: re.Match) -> str:
    alt, src = m.group(1), m.group(2)
    data = base64.b64encode((DOCS / src).read_bytes()).decode()
    cls = "fig full" if Path(src).name in FULL_PAGE else "fig"
    return f'<p class="{cls}"><img alt="{alt}" src="data:image/svg+xml;base64,{data}"></p>'


def browser(arg: str | None) -> str:
    for c in [arg, r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
              shutil.which("msedge"), shutil.which("google-chrome"), shutil.which("chromium")]:
        if c and Path(c).exists():
            return c
    sys.exit("No Edge/Chrome found; pass its path as the first argument")


def main() -> None:
    exe = browser(sys.argv[1] if len(sys.argv) > 1 else None)
    with tempfile.TemporaryDirectory() as tmp:
        page = Path(tmp) / "architecture.html"
        page.write_text(build_html(), encoding="utf-8")
        subprocess.run([exe, "--headless", "--disable-gpu", "--no-pdf-header-footer", "--print-to-pdf-no-header",
                        f"--user-data-dir={Path(tmp) / 'profile'}", f"--print-to-pdf={OUT}", page.as_uri()],
                       check=True, capture_output=True, timeout=120)
    print(f"wrote {OUT} ({OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
