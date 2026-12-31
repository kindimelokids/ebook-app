// The PDF, read as far as a render test needs: its pages, each page's text runs with their face, size and place, the clip each is
// drawn in, and the pages that draw a picture (PDF 1.7 §7.3, §8.4-8.5, §9.4, §9.10). It is test/render-case.test.ts's reading, kept
// here for test/render-how-to.test.ts (p6-f05-06-lay-out-how-to-book).
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';

export const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
export function objectText(pdf: string, n: string): string {
  const start = pdf.indexOf(`\n${n} 0 obj`);
  return pdf.slice(start, pdf.indexOf('endobj', start));
}
function streamOf(bytes: Uint8Array, n: string): Buffer {
  const pdf = latin1(bytes);
  const start = pdf.indexOf('stream', pdf.indexOf(`\n${n} 0 obj`)) + 'stream\n'.length;
  const raw = Buffer.from(bytes).subarray(start, pdf.indexOf('endstream', start));
  return /\/FlateDecode/.test(objectText(pdf, n)) ? inflateSync(raw) : raw;
}
function* tokens(content: string): Generator<string> {
  const simple = /\s+|%[^\n]*|\[|\]|<[0-9A-Fa-f\s]*>|\/[^\s/[\]()<>{}%]+|[+-]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]+[01]?/y;
  for (let i = 0; i < content.length; ) {
    if (content[i] === '(') {
      let depth = 0, j = i;
      for (; j < content.length; j++) {
        if (content[j] === '\\') j++;
        else if (content[j] === '(') depth++;
        else if (content[j] === ')' && --depth === 0) break;
      }
      yield content.slice(i, j + 1);
      i = j + 1;
    } else if (content.startsWith('<<', i)) {
      let depth = 0, j = i;
      for (; j < content.length; j++) {
        if (content.startsWith('<<', j)) { depth++; j++; }
        else if (content[j] === '<') j = content.indexOf('>', j); // a hex string, such as a Devanagari cluster's /ActualText
        else if (content.startsWith('>>', j) && --depth === 0) { j++; break; }
        else if (content.startsWith('>>', j)) j++;
      }
      yield content.slice(i, j + 1);
      i = j + 1;
    } else {
      simple.lastIndex = i;
      const m = simple.exec(content);
      assert.ok(m, `an unreadable content stream at ${i}`);
      if (!/^\s|^%/.test(m[0])) yield m[0];
      i = simple.lastIndex;
    }
  }
}
export type Clip = { left: number; right: number; bottom: number; top: number };
export type TextRun = { page: number; face: string; size: number; text: string; x: number; y: number; clip: Clip | null };
export const PT = 72 / 25.4;
export function pageObjects(pdf: string): string[] {
  const catalog = objectText(pdf, [...pdf.slice(0, pdf.search(/\/Type\s*\/Catalog/)).matchAll(/(\d+) 0 obj/g)].at(-1)![1]);
  const pages = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalog)![1];
  return [...objectText(pdf, pages).match(/\/Kids\s*\[([^\]]*)\]/)![1].matchAll(/(\d+)\s+0\s+R/g)].map((m) => m[1]);
}
export function textRuns(bytes: Uint8Array): { runs: TextRun[]; images: number[] } {
  const pdf = latin1(bytes);
  const ref = (text: string, key: string) => new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`).exec(text)?.[1];
  const unicode = new Map<string, Map<number, string>>();
  const mapOf = (fontRef: string) => {
    if (!unicode.has(fontRef)) {
      const cmap = streamOf(bytes, ref(objectText(pdf, fontRef), 'ToUnicode')!).toString('latin1');
      const map = new Map<number, string>();
      const utf16 = (hex: string) => Buffer.from(hex, 'hex').swap16().toString('utf16le');
      for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) map.set(parseInt(m[1], 16), utf16(m[2]));
      for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))
        for (const m of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g))
          for (let g = parseInt(m[1], 16), u = parseInt(m[3], 16); g <= parseInt(m[2], 16); g++, u++) map.set(g, String.fromCharCode(u));
      unicode.set(fontRef, map);
    }
    return unicode.get(fontRef)!;
  };
  const unescape = (literal: string) => {
    const out: number[] = [];
    const named: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    for (let i = 0; i < literal.length; i++) {
      if (literal[i] !== '\\') { out.push(literal.charCodeAt(i)); continue; }
      const next = literal[++i];
      const octal = /^[0-7]{1,3}/.exec(literal.slice(i))?.[0];
      if (octal) { out.push(parseInt(octal, 8)); i += octal.length - 1; }
      else out.push(named[next] ?? next.charCodeAt(0));
    }
    return out;
  };
  type M = number[];
  const times = (m: M, n: M): M => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  const apply = (m: M, x: number, y: number) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const runs: TextRun[] = [];
  const images: number[] = [];
  pageObjects(pdf).forEach((kid, k) => {
    const page = objectText(pdf, kid);
    const fonts = Object.fromEntries([...objectText(pdf, ref(page, 'Resources')!).match(/\/Font\s*<<([^>]*)>>/)?.[1].matchAll(/\/(\w+)\s+(\d+)\s+0\s+R/g) ?? []].map((m) => [m[1], m[2]]));
    const content = streamOf(bytes, ref(page, 'Contents')!).toString('latin1');
    type State = { ctm: M; clip: Clip | null };
    let state: State = { ctm: [1, 0, 0, 1, 0, 0], clip: null };
    let clipping = false;
    const clipTo = (pts: number[][]) => {
      if (!clipping || !pts.length) return;
      clipping = false;
      const xs = pts.map((p) => p[0] / PT), ys = pts.map((p) => p[1] / PT);
      const old = state.clip ?? { left: -Infinity, right: Infinity, bottom: -Infinity, top: Infinity };
      state.clip = { left: Math.max(old.left, Math.min(...xs)), right: Math.min(old.right, Math.max(...xs)), bottom: Math.max(old.bottom, Math.min(...ys)), top: Math.min(old.top, Math.max(...ys)) };
    };
    const saved: State[] = [];
    let points: number[][] = [];
    let font = { ref: '', size: 0 };
    let tm: M = [1, 0, 0, 1, 0, 0];
    let args: string[] = [];
    // A marked span's /ActualText (§14.9.4) stands for the glyphs inside it: a Devanagari cluster's letters, which its glyphs alone
    // do not spell. Its text is given to the first run inside the span, and that span's glyphs give none.
    let actual: string | null = null;
    const num = (i: number) => Number(args[args.length - i]);
    for (const t of tokens(content)) {
      if (!/^[A-Za-z'"*]/.test(t)) { args.push(t); continue; }
      if (t === 'q') saved.push({ ...state });
      else if (t === 'Q') state = saved.pop()!;
      else if (t === 'cm') state.ctm = times(args.slice(-6).map(Number), state.ctm);
      else if (t === 'm' || t === 'l') points.push(apply(state.ctm, num(2), num(1)));
      else if (t === 'c') for (const i of [6, 4, 2]) points.push(apply(state.ctm, num(i), num(i - 1)));
      else if (t === 'v' || t === 'y') for (const i of [4, 2]) points.push(apply(state.ctm, num(i), num(i - 1)));
      else if (t === 're') { const [x, y, w, h] = [num(4), num(3), num(2), num(1)]; points.push(apply(state.ctm, x, y), apply(state.ctm, x + w, y + h)); }
      else if (t === 'W' || t === 'W*') clipping = true;
      else if (/^(f\*?|F|b\*?|B\*?|S|s|n)$/.test(t)) { clipTo(points); points = []; }
      else if (t === 'Do') images.push(k + 1);
      else if (t === 'BT') tm = [1, 0, 0, 1, 0, 0];
      else if (t === 'BDC') {
        const hex = /\/ActualText\s*<([0-9A-Fa-f]+)>/.exec(args.join(' '))?.[1];
        actual = hex ? Buffer.from(hex.replace(/^FEFF/i, ''), 'hex').swap16().toString('utf16le') : null;
      } else if (t === 'EMC') actual = null;
      else if (t === 'Tf') font = { ref: fonts[args[args.length - 2].slice(1)], size: num(1) };
      else if (t === 'Tm') tm = args.slice(-6).map(Number);
      else if (t === 'TJ' || t === 'Tj') {
        const map = mapOf(font.ref);
        const ids = args.filter((a) => a.startsWith('(')).flatMap((a) => unescape(a.slice(1, -1)));
        let text = '';
        if (actual !== null) [text, actual] = [actual, ''];
        else for (let i = 0; i + 1 < ids.length; i += 2) text += map.get(ids[i] * 256 + ids[i + 1]) ?? '\uFFFD';
        const face = /\/BaseFont\s*\/(?:[A-Z]{6}\+)?([\w-]+)/.exec(objectText(pdf, font.ref))![1];
        const [x, y] = apply(times(tm, state.ctm), 0, 0);
        runs.push({ page: k + 1, face, size: font.size, text: text.replace(/\s+/g, ' ').trim(), x: x / PT, y: y / PT, clip: state.clip });
      }
      args = [];
    }
  });
  return { runs, images };
}
/** The page a run of exactly `text` is first on, and that run; the first line of a text that wraps. */
export const find = (runs: TextRun[], text: string, from = 0) => {
  const run = runs.find((r, i) => i >= from && r.text !== '' && (r.text === text || text.startsWith(r.text + ' ')));
  assert.ok(run, `"${text}" is drawn`);
  return run;
};
export const pageCount = (bytes: Uint8Array) => pageObjects(latin1(bytes)).length;
