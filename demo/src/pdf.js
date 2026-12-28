// HTML to PDF with the Chrome installed on this Mac, and where each probe landed.
// The PDF reader is ported from p4-03's pf/pdf.py: Chrome writes page and link objects uncompressed.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PT_PER_MM = 72 / 25.4;
const TOP = 22 * PT_PER_MM;
const TEXT_HEIGHT = (297 - 22 - 24) * PT_PER_MM;

export async function htmlToPdf(html, pdfPath) {
  if (!existsSync(CHROME)) throw new Error(`Google Chrome was not found at ${CHROME}.`);
  const dir = await mkdtemp(join(tmpdir(), 'ebook-demo-'));
  try {
    const page = join(dir, 'book.html');
    await writeFile(page, html);
    await rm(pdfPath, { force: true });
    const stderr = await new Promise((done) => {
      execFile(CHROME, ['--headless=new', '--no-first-run', '--disable-extensions', `--user-data-dir=${join(dir, 'profile')}`,
        '--no-pdf-header-footer', `--print-to-pdf=${pdfPath}`, pathToFileURL(page).href], { timeout: 180_000 }, (e, _, err) => done(err || e?.message || ''));
    });
    if (!existsSync(pdfPath)) throw new Error(`Chrome could not make the PDF: ${stderr.trim().slice(-300)}`);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

export function readPdf(buffer) {
  const objects = new Map();
  for (const m of buffer.toString('latin1').matchAll(/^(\d+) 0 obj\s([^]*?)endobj/gm)) objects.set(Number(m[1]), m[2].split('stream')[0]);
  const refs = (s) => [...s.matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  const isTree = (b) => /\/Type\s*\/Pages\b/.test(b);
  const root = [...objects].find(([, b]) => isTree(b) && !b.includes('/Parent'));
  if (!root) throw new Error('The PDF could not be read back to count its pages.');
  const pages = [];
  const walk = (n) => {
    const b = objects.get(n);
    if (isTree(b)) refs(b.match(/\/Kids\s*\[([^\]]*)\]/)[1]).forEach(walk);
    else pages.push(b);
  };
  walk(root[0]);
  const probes = {};
  pages.forEach((b, i) => {
    const height = Number(b.match(/\/MediaBox\s*\[([^\]]*)\]/)[1].trim().split(/\s+/)[3]);
    const annots = b.match(/\/Annots\s*(?:\[([^\]]*)\]|(\d+) 0 R)/);
    if (!annots) return;
    for (const r of refs(annots[1] ?? objects.get(Number(annots[2])))) {
      const a = objects.get(r) ?? '';
      const id = a.match(/\/URI\s*\(https:\/\/p\.invalid\/([^)]*)\)/)?.[1];
      const rect = a.match(/\/Rect\s*\[([^\]]*)\]/)?.[1].trim().split(/\s+/).map(Number);
      if (id && rect) probes[id] ??= { page: i + 1, y: height - Math.max(rect[1], rect[3]) };
    }
  });
  return { pages: pages.length, probes };
}

export function measure({ pages, probes }, chapterCount) {
  const at = (id) => probes[id] ?? (() => { throw new Error(`The PDF has no mark for ${id}.`); })();
  const chapters = Array.from({ length: chapterCount }, (_, i) => ({
    pages: at(`c${i}.end`).page - at(`c${i}`).page + 1,
    fill: Math.min(1, Math.max(0, (at(`c${i}.end`).y - TOP) / TEXT_HEIGHT)),
  }));
  return { pages, chapters, pageOf: Object.fromEntries(Object.entries(probes).map(([id, p]) => [id, p.page])) };
}
