// p6-f05-04-lay-out-case-book, written first. `render` draws a reference / case book's screen PDF in the case theme: the shared
// front pages, each chapter's title in a bar on its first case page, one page a case with its photo and seven parts in fixed boxes
// whose overflow it reports (ADR 0003 Decisions 2, 5), the extras after each chapter's last case, then the answer key.
// The first tests run a stand-in engine, so they run everywhere. The real-engine tests need Typst 0.15.1 and the case theme's font
// files (Georgia, Avenir Next; Kohinoor Devanagari and Devanagari Sangam MN for Hindi) in RENDER_FONT_DIR, and say why they skip.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose } from '../src/modules/layout/index.ts';
import { validate, type BookContent } from '../src/modules/book-model/index.ts';
import { t, type Key, type Lang } from '../src/modules/languages/index.ts';
import type { CostRef } from '../src/modules/metering/index.ts';
import { CASE_CHAPTER_TITLE_MAX } from '../src/modules/writer/checks.ts';
import { asGeneral, caseSample, CASE_CREATED_AT, TWO_DOSE_TABLES, withChapterTitle, withTreatment, withTreatmentTable } from './helpers/case-book.ts';

type Json = Record<string, any>;

const costRef: CostRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };
const book = (content: Json) => content as BookContent;
const made: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// ---- A stand-in engine: it writes a plain PDF and prints the overflow marks it is given (no wall time, no Typst) ----

const plainPdf = (pages: number) => {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = [`<</Type/Catalog/Pages 2 0 R>>`, `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`];
  for (let i = 0; i < pages; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>');
  return `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<</Root 1 0 R>>\n%%EOF\n`;
};

async function standInRender(marks: unknown[]) {
  const dir = tempDir('render-case-standin-');
  const path = join(dir, 'engine');
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('fs'), p = require('path');
const args = process.argv.slice(2);
if (args[0] === 'compile') fs.writeFileSync(p.resolve(args[args.length - 1]), ${JSON.stringify(plainPdf(20))});
else process.stdout.write(${JSON.stringify(JSON.stringify(marks))});
`,
  );
  chmodSync(path, 0o755);
  const fontDir = tempDir('render-case-fonts-');
  // The case theme's and the course theme's files, empty: the stand-in reads none, `render` only checks that they are there.
  const names = [...compose(book(caseSample('en')), 'screen').fonts, ...compose(book(caseSample('hi')), 'screen').fonts].map((f) => basename(f.path));
  for (const name of new Set([...names, 'Charter.ttc', 'Avenir Next.ttc'])) writeFileSync(join(fontDir, name), '');
  const engine = await checkEngine({ binaryPath: path, fontDir }, createHash('sha256').update(readFileSync(path)).digest('hex'));
  return createRender({ engine, inTx: () => false, record: async () => {} });
}

test('AC3: a case\'s overflow mark comes back as {partRef, neededPt, boxPt}, the case named as the book model names it', async () => {
  const marks = [
    { partRef: { kind: 'case', chapter: 0, case: 1 }, neededPt: 140.5, boxPt: 90 },
    { partRef: { kind: 'case', chapter: 2, case: 0 }, neededPt: 60, boxPt: 51 },
    { partRef: { kind: 'back-cover' }, neededPt: 700, boxPt: 650 },
  ];
  const render = await standInRender(marks);
  const result = await render(book(caseSample('en')), 'screen', { costRef });
  assert.deepEqual(result.overflows, marks);
  assert.equal(result.pages, 20);
});

test('AC3: a malformed case mark fails the render, saying so', async () => {
  for (const partRef of [{ kind: 'case', chapter: -1, case: 0 }, { kind: 'case', chapter: 0 }, { kind: 'case', chapter: 0, case: 1.5 }]) {
    const render = await standInRender([{ partRef, neededPt: 10, boxPt: 5 }]);
    await assert.rejects(render(book(caseSample('en')), 'screen', { costRef }), /malformed overflow mark/, JSON.stringify(partRef));
  }
});

// ---- The real engine ----

const settings = settingsFromEnv(process.env);
const absent = settings.binaryPath && settings.fontDir && existsSync(settings.binaryPath) ? false : 'needs the real Typst 0.15.1 and the theme fonts: set RENDER_TYPST_PATH and RENDER_FONT_DIR';
const lacking = (lang: 'en' | 'hi') => (absent ? [] : compose(book(caseSample(lang)), 'screen').fonts.filter((f) => !existsSync(join(settings.fontDir!, basename(f.path)))).map((f) => basename(f.path)));
const skipFor = (lang: 'en' | 'hi') => absent || (lacking(lang).length > 0 && `needs the case theme's ${lang} font files in RENDER_FONT_DIR: ${lacking(lang).join(', ')}`);
const BOUND = 180_000;
const onEnglish = { skip: skipFor('en'), timeout: BOUND };
const onHindi = { skip: skipFor('en') || skipFor('hi'), timeout: BOUND };

let engine: Promise<Engine> | null = null;
const realRender = async () => createRender({ engine: await (engine ??= checkEngine(settings)), inTx: () => false, record: async () => {} });

// The PDF, read as far as these tests need: its pages, each page's text runs with their face, size and place, and the clip each
// is drawn in (PDF 1.7 §7.3, §8.4-8.5, §9.4, §9.10; the same reading as test/render.test.ts's, for the engine's own output).
const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
function objectText(pdf: string, n: string): string {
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
type Clip = { left: number; right: number; bottom: number; top: number };
type TextRun = { page: number; face: string; size: number; text: string; x: number; y: number; clip: Clip | null };
const PT = 72 / 25.4;
function pageObjects(pdf: string): string[] {
  const catalog = objectText(pdf, [...pdf.slice(0, pdf.search(/\/Type\s*\/Catalog/)).matchAll(/(\d+) 0 obj/g)].at(-1)![1]);
  const pages = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalog)![1];
  return [...objectText(pdf, pages).match(/\/Kids\s*\[([^\]]*)\]/)![1].matchAll(/(\d+)\s+0\s+R/g)].map((m) => m[1]);
}
function textRuns(bytes: Uint8Array): { runs: TextRun[]; images: number[] } {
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
const find = (runs: TextRun[], text: string, from = 0) => {
  const run = runs.find((r, i) => i >= from && r.text !== '' && (r.text === text || text.startsWith(r.text + ' ')));
  assert.ok(run, `"${text}" is drawn`);
  return run;
};
const pageCount = (bytes: Uint8Array) => pageObjects(latin1(bytes)).length;

/** The page number a contents row shows for an entry: the number at the right of the row whose text ends with `text`. */
function contentsPage(runs: TextRun[], contentsPages: number[], text: string): number {
  const row = runs.find((r) => contentsPages.includes(r.page) && r.text.endsWith(text));
  assert.ok(row, `the contents list "${text}"`);
  const number = runs.filter((r) => r.page === row.page && Math.abs(r.y - row.y) < 0.5 && /^\d+$/.test(r.text)).sort((a, b) => b.x - a.x)[0];
  assert.ok(number, `"${text}" has a page number`);
  return Number(number.text);
}

const pictures = async (content: Json) => {
  const jpeg = new Uint8Array(await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 90, g: 120, b: 160 } } }).jpeg().toBuffer());
  const assets = [content.cover.image.asset, ...content.body.chapters.flatMap((c: Json) => c.cases.map((k: Json) => k.photo.asset))];
  return new Map(assets.map((a: string) => [a, jpeg]));
};

/** The schema's English sample, the approved design's text, as written. */
const english = () => caseSample('en');

test('real engine, AC1, AC2: the English case book: front pages, a chapter bar on each first case page, one page a case, extras after the last case, the key, A4, no blank page', onEnglish, async () => {
  const content = english();
  assert.deepEqual(validate(content, CASE_CREATED_AT), { valid: true });
  const render = await realRender();
  const result = await render(book(content), 'screen', { costRef });
  const { runs } = textRuns(result.bytes);
  const pdf = latin1(result.bytes);
  assert.equal(result.pages, pageCount(result.bytes));
  assert.deepEqual(result.overflows, [], 'the schema\'s own sample, its dose tables as written, fits every box (round 1, High 1)');
  assert.equal(result.pages, 24, 'the approved sample\'s 24 pages (style-spec §The sample at a glance)');
  // A4 on every page (feature-05 AC24): 210 x 297 mm.
  for (const kid of pageObjects(pdf)) {
    const box = /\/MediaBox\s*\[\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(objectText(pdf, kid))!.slice(1).map(Number);
    assert.ok(Math.abs(box[2] / PT - 210) < 0.1 && Math.abs(box[3] / PT - 297) < 0.1, `page ${kid} is A4: ${box}`);
  }
  // No blank page (AC2): every page draws text.
  for (let page = 1; page <= result.pages; page++) assert.ok(runs.some((r) => r.page === page && r.text !== ''), `page ${page} draws something`);
  // The front pages: cover 1, title 2, copyright 3, disclaimer 4, then the contents.
  assert.equal(find(runs, content.disclaimerPage.wordings[0].heading).page, 4, 'the disclaimer page is its own, after the copyright page');
  const contentsTitle = find(runs, t('book.contents', 'en'));
  assert.equal(contentsTitle.page, 5);
  const firstCase = find(runs, content.body.chapters[0].cases[0].title, runs.indexOf(contentsTitle) + 1);
  const contentsPages = Array.from({ length: firstCase.page - 5 }, (_, i) => 5 + i);

  let page = firstCase.page;
  content.body.chapters.forEach((chapter: Json, i: number) => {
    chapter.cases.forEach((c: Json, j: number) => {
      const title = runs.find((r) => r.page === page && r.text === c.title);
      assert.ok(title, `case "${c.title}" is on page ${page}, the page after the last`);
      // The chapter's title is in the band at the top of every case page, above the case's title: a navy bar on its first case page.
      const band = runs.find((r) => r.page === page && r.text === chapter.title && r.size === 22);
      assert.ok(band && band.y > title.y, `the band names "${chapter.title}" above the case on page ${page}`);
      // Its seven headings, in order, top to bottom, under the photo; nothing of the case on the next page.
      const headings = (['complaints', 'diagnosis', 'investigations', 'treatment', 'advice', 'followUp', 'complications'] as const).map((k) =>
        runs.find((r) => r.page === page && r.text === t(`case.heading.medical.${k}` as Key, 'en').toLocaleUpperCase('en')),
      );
      headings.forEach((h, k) => assert.ok(h && h.y < title.y && (k === 0 || h.y < headings[k - 1]!.y), `heading ${k + 1} of "${c.title}"`));
      assert.equal(contentsPage(runs, contentsPages, c.title), page, `the contents give "${c.title}" its page`);
      if (j === 0) assert.equal(contentsPage(runs, contentsPages, chapter.title), page, 'a chapter starts on its first case page');
      page++;
    });
    // The extras start on the page after the last case: no opener page, no blank page. The next chapter, or the answer key,
    // starts on the page after the checklist, the last extra.
    assert.ok(runs.some((r) => r.page === page && r.text === t('book.extras.tips', 'en')), `chapter ${i + 1}'s extras start on page ${page}`);
    const checklist = runs.find((r) => r.page >= page && r.text === t('book.extras.checklist', 'en'));
    assert.ok(checklist);
    page = checklist.page + 1;
  });
  // The answer key, its chapters each under the chapter's title, then the back cover.
  const key = runs.find((r) => r.page === page && r.text === t('book.answerKey', 'en') && r.size > 12);
  assert.ok(key, `the answer key's title is on page ${page}`);
  content.body.chapters.forEach((c: Json, i: number) => find(runs, t('book.chapter.runningHead', 'en', { n: i + 1, title: c.title }), runs.indexOf(key)));
  assert.equal(result.pages, page + 1, 'the back cover is the last page');
  assert.ok(runs.some((r) => r.page === result.pages && r.text.startsWith(content.backCover.description[0].split(' ').slice(0, 3).join(' '))));
});

test('real engine, AC2: a general book shows the general headings on every case page, in English and in Hindi', onHindi, async () => {
  const render = await realRender();
  for (const lang of ['en', 'hi'] as const) {
    const content = asGeneral(caseSample(lang));
    const { runs } = textRuns((await render(book(content), 'screen', { costRef })).bytes);
    const cases = content.body.chapters.flatMap((c: Json) => c.cases);
    for (const k of ['situation', 'whatItIs', 'howToCheck', 'whatToDo', 'advice', 'whenToReview', 'whatCanGoWrong']) {
      // Each heading is in the 8.5 pt text of every case page, each case on a page of its own. A heading may wrap in its column,
      // and a Devanagari line is drawn in several runs, so a page's 8.5 pt text is read whole, without its spaces.
      const word = t(`case.heading.general.${k}` as Key, lang as Lang).toLocaleUpperCase(lang).replace(/\s/g, '');
      const pages = [...new Set(runs.map((r) => r.page))].filter((page) => runs.filter((r) => r.page === page && r.size === 8.5).map((r) => r.text).join('').replace(/\s/g, '').includes(word));
      assert.equal(pages.length, cases.length, `${lang}: "${word}" on every case page`);
    }
  }
});

test('real engine, AC3: a part taller than its box is reported and clipped to it; a too-long title too; the page count is unchanged', onEnglish, async () => {
  const content = english();
  const render = await realRender();
  const fits = await render(book(content), 'screen', { costRef });
  const long = structuredClone(content);
  const target = long.body.chapters[0].cases[1];
  const marker = 'Overflowing line';
  target.parts[3] = [{ kind: 'list', items: Array.from({ length: 14 }, (_, i) => `${marker} ${i + 1}: amoxicillin 500 mg three times a day`) }];
  target.title = 'A case title long enough that it cannot fit in two lines of the title box however the lines are broken by the engine here';
  const over = await render(book(long), 'screen', { costRef });
  assert.equal(over.pages, fits.pages, 'the page count is unchanged');
  const ref = { kind: 'case', chapter: 0, case: 1 };
  assert.equal(over.overflows.length, 2, JSON.stringify(over.overflows));
  for (const o of over.overflows) {
    assert.deepEqual(o.partRef, ref);
    assert.ok(o.neededPt > o.boxPt && o.boxPt > 0, JSON.stringify(o));
  }
  const input = compose(book(long), 'screen');
  const titleBoxPt = (input.parts.find((p) => p.kind === 'case-chapter') as Json).frame.titleMm * PT;
  assert.ok(over.overflows.some((o) => Math.abs(o.boxPt - titleBoxPt) < 0.01), 'one is the title\'s box');
  // Clipped: every line of the long part is drawn inside a clip, and the clip ends above the next part's heading.
  const { runs } = textRuns(over.bytes);
  const advice = runs.find((r) => r.text === 'ADVICE' && runs.some((s) => s.page === r.page && s.text.startsWith(marker)))!;
  const lines = runs.filter((r) => r.text.startsWith(marker));
  assert.ok(lines.length > 0);
  for (const line of lines) assert.ok(line.clip && line.clip.bottom > advice.y, `"${line.text}" is clipped above the next part`);
  // The other cases are where they were.
  const before = textRuns(fits.bytes).runs;
  for (const c of content.body.chapters.flatMap((ch: Json) => ch.cases).filter((c: Json) => c !== content.body.chapters[0].cases[1])) assert.equal(find(runs, c.title).page, find(before, c.title).page, c.title);
});

test('real engine, round 1 High 1: a Treatment table of a header and 4 one-line rows fits its row, as 5 do; 6 rows overflow it: a row costs a line', onEnglish, async () => {
  const render = await realRender();
  for (const rows of [4, 5]) {
    const result = await render(book(withTreatment(caseSample('en'), rows)), 'screen', { costRef });
    assert.deepEqual(result.overflows, [], `${rows} rows fit the five lines of the Treatment row`);
    const { runs } = textRuns(result.bytes);
    // Each row is one numbered line: the number, the medicine and its dose on one baseline.
    for (let n = 1; n <= rows; n++) {
      const dose = runs.find((r) => r.text === `${n * 100} mg a day`)!;
      assert.ok(dose, `row ${n}'s dose is drawn`);
      assert.equal(dose.face, 'AvenirNext-Bold', 'the dose in bold');
      assert.ok(runs.some((r) => r.page === dose.page && r.text === `${n}.` && Math.abs(r.y - dose.y) < 0.2), `row ${n} is numbered on its line`);
    }
    assert.ok(!runs.some((r) => r.text === 'MEDICINE' || r.text === 'Medicine'), 'no header line');
  }
  const six = await render(book(withTreatment(caseSample('en'), 6)), 'screen', { costRef });
  assert.equal(six.overflows.length, 1, JSON.stringify(six.overflows));
  assert.deepEqual(six.overflows[0].partRef, { kind: 'case', chapter: 0, case: 0 });
});

test('real engine, round 1 High 2: a 60-character chapter title takes two lines in the bar and bands, uncut; one too long for two is reported and clipped', onEnglish, async () => {
  const render = await realRender();
  const title = 'Respiratory infections and chronic lung conditions in adults';
  assert.equal(title.length, 60);
  const content = withChapterTitle(caseSample('en'), title);
  const fits = await render(book(content), 'screen', { costRef });
  assert.deepEqual(fits.overflows, [], 'two lines of the title hold it');
  const { runs } = textRuns(fits.bytes);
  const firstCase = content.body.chapters[0].cases;
  for (const c of firstCase) {
    const page = find(runs, c.title).page;
    // The kicker and both lines of the title are drawn inside the band's clip, not cut at its top or foot.
    // (The running head names the chapter too, at 8 pt: only the band's large type is read as the title.)
    const words = runs.filter((r) => r.page === page && r.size > 12 && r.text !== '' && title.includes(r.text));
    assert.equal(new Set(words.map((r) => r.y.toFixed(1))).size, 2, `the title in two lines on page ${page}`);
    assert.equal(words.map((r) => r.text).join(' '), title);
    const kicker = runs.filter((r) => r.page === page && r.text === 'CHAPTER 1');
    assert.equal(kicker.length, 1);
    for (const r of [...kicker, ...words]) {
      const mm = r.size / PT;
      assert.ok(r.clip && r.y - 0.25 * mm >= r.clip.bottom && r.y + 0.75 * mm <= r.clip.top, `"${r.text}" is inside the band on page ${page}`);
    }
  }
  const longer = withChapterTitle(caseSample('en'), `${title}, ${title.toLowerCase()}, ${title.toLowerCase()}`);
  const over = await render(book(longer), 'screen', { costRef });
  assert.equal(over.pages, fits.pages, 'the page count is unchanged');
  const bandPt = (compose(book(longer), 'screen').parts.find((p) => p.kind === 'case-chapter') as Json).frame.bandMm * PT;
  assert.equal(over.overflows.length, 1, JSON.stringify(over.overflows));
  assert.deepEqual(over.overflows[0].partRef, { kind: 'case', chapter: 0, case: 0 }, 'the page the bar is on');
  assert.ok(Math.abs(over.overflows[0].boxPt - bandPt) < 0.01 && over.overflows[0].neededPt > bandPt, JSON.stringify(over.overflows[0]));
});

// ---- p6-f05-04-lay-out-case-book.m4-band-limit-and-cell-gap-tests (round 2 findings 4 and 5) ----

test('real engine, m4 AC1: a chapter title just past the band\'s two lines (126 characters, three lines of the long style) is reported against the band\'s box', onEnglish, async () => {
  const render = await realRender();
  const title = 'Respiratory infections and chronic lung conditions in adults, and the long list of the conditions that follow them in children';
  assert.ok(title.length >= 100 && title.length <= 145, `${title.length} characters`);
  const content = withChapterTitle(caseSample('en'), title);
  const bandPt = (compose(book(content), 'screen').parts.find((p) => p.kind === 'case-chapter') as Json).frame.bandMm * PT;
  const result = await render(book(content), 'screen', { costRef });
  assert.equal(result.overflows.length, 1, `three lines are over the band's two: ${JSON.stringify(result.overflows)}`);
  const [over] = result.overflows;
  assert.deepEqual(over.partRef, { kind: 'case', chapter: 0, case: 0 }, 'the page the bar is on');
  assert.ok(Math.abs(over.boxPt - bandPt) < 0.01, `the band's box: ${JSON.stringify(over)}`);
  // The kicker and three lines of the long style need 70.55 pt against the box's 51.84; a fourth line would need about 90.
  assert.ok(over.neededPt > bandPt + 10 && over.neededPt < bandPt + 30, JSON.stringify(over));
});

test('real engine, m4 AC2: a numbered line\'s cells are a space apart: the dose starts at least a space\'s width after the drug\'s end', onEnglish, async () => {
  const render = await realRender();
  // A drug of n letters "i" ends n advances after it starts, so the dose's start less the drug's start is n advances plus the gap
  // between the cells: with n = 1 and 2 the gap is 2 * d(1) - d(2), whatever the letter's width. A space's width is the difference
  // between "i i" and "ii".
  const start = async (drug: string) => {
    const content = withTreatmentTable(caseSample('en'), { kind: 'table', columns: ['Medicine', 'Dose', 'Note'], rows: [[drug, '100 mcg', 'x'], ['Inhaled steroid', 'twice a day', 'x'], ['Spacer device', 'with every puff', 'x']] });
    const { runs } = textRuns((await render(book(content), 'screen', { costRef })).bytes);
    const number = runs.find((r) => r.text === '1.' && r.size === 10.5 && r.clip !== null)!;
    const line = runs.filter((r) => r.page === number.page && Math.abs(r.y - number.y) < 0.2);
    const dose = line.find((r) => r.text === '100 mcg')!;
    const first = line.find((r) => r.text === drug)!;
    assert.ok(dose && first && /Bold/.test(dose.face), `"${drug}" and its dose are on one line: ${JSON.stringify(line.map((r) => r.text))}`);
    return dose.x - first.x;
  };
  const [one, two, spaced] = [await start('i'), await start('ii'), await start('i i')];
  const gap = 2 * one - two;
  const space = spaced - two;
  assert.ok(space > 0.5, `a space is ${space} mm wide`);
  assert.ok(gap >= space - 0.001, `the gap between the cells is ${gap} mm, a space is ${space} mm`);
});

test('real engine, AC3: a photo not made yet is an empty frame of its size; with every photo given the book has the same pages', onEnglish, async () => {
  const content = english();
  const render = await realRender();
  const without = await render(book(content), 'screen', { costRef });
  const given = await render(book(content), 'screen', { costRef, pictures: await pictures(content) });
  assert.equal(given.pages, without.pages);
  assert.deepEqual(textRuns(without.bytes).images, []);
  const cases = content.body.chapters.reduce((n: number, c: Json) => n + c.cases.length, 0);
  assert.equal(textRuns(given.bytes).images.length, 1 + cases, 'the cover and one photo a case');
});

test('real engine, AC5: English embeds the heading face at the theme\'s weight; Hindi is set in the Hindi faces; /Lang is the book\'s; neither overflows', onHindi, async () => {
  const render = await realRender();
  const en = await render(book(english()), 'screen', { costRef });
  const enRuns = textRuns(en.bytes).runs;
  const chapterTitle = english().body.chapters[0].title;
  assert.equal(enRuns.find((r) => r.text === chapterTitle && r.size === 22)?.face, 'Georgia-Bold', 'the chapter bar is Georgia at 700');
  assert.equal(find(enRuns, english().body.chapters[0].cases[0].title).face, 'Georgia-Bold');
  assert.match(latin1(en.bytes), /\/BaseFont\s*\/[A-Z]{6}\+AvenirNext-/);
  assert.match(latin1(en.bytes), /\/Lang\s*\(en\)/);
  assert.deepEqual(en.overflows, []);

  const content = caseSample('hi');
  const hi = await render(book(content), 'screen', { costRef });
  const hiRuns = textRuns(hi.bytes).runs;
  assert.match(latin1(hi.bytes), /\/Lang\s*\(hi\)/);
  assert.deepEqual(hi.overflows, [], 'the Hindi fixture fits every box');
  // On the first case page: the case title (17 pt) in the Hindi display face at its bold, the part headings (8.5 pt) in the Hindi
  // text face at its bold. (A Devanagari cluster's text is in /ActualText, so runs are found by their size, not their words.)
  const casePage = hiRuns.find((r) => r.size === 22 && r.text !== '' && /\p{Script=Devanagari}/u.test(r.text) && r.page > 5)!.page;
  const titles = hiRuns.filter((r) => r.page === casePage && r.size === 17 && r.text !== '');
  assert.ok(titles.length > 0);
  for (const run of titles) assert.match(run.face, /^DevanagariSangamMN-Bold\b/, 'a Hindi case title is in the Hindi display face, bold');
  const headings = hiRuns.filter((r) => r.page === casePage && r.size === 8.5 && r.text !== '' && /\p{Script=Devanagari}/u.test(r.text));
  assert.ok(headings.length >= 7, 'the case number and the seven headings');
  for (const run of headings) assert.match(run.face, /^KohinoorDevanagari-Bold\b/, 'a Hindi heading is in the Hindi text face, bold');
  const devanagari = hiRuns.filter((r) => /\p{Script=Devanagari}/u.test(r.text));
  assert.ok(devanagari.length > 50);
  for (const run of devanagari) assert.match(run.face, /^(KohinoorDevanagari|DevanagariSangamMN)/, `"${run.text.slice(0, 20)}" is in a Hindi face: ${run.face}`);
});

// ---- p6-f05-04-lay-out-case-book.f1-case-table-shape, round 1 High 1: a Treatment cell whose column is not the dose or the note by a
// usual name is drawn with its column's name before it. Its labels can make the row wrap: an English two-dose row measured two lines,
// and a part over its five lines is reported (the measure below).

test('real engine, f1 H1: the reviewer\'s three two-dose tables draw each dose\'s column name before it, in English and Hindi; the row fits its five lines or is reported', onHindi, async () => {
  const render = await realRender();
  const measured: string[] = [];
  for (const { lang, table, labels } of TWO_DOSE_TABLES) {
    const content = withTreatmentTable(caseSample(lang), table);
    const result = await render(book(content), 'screen', { costRef });
    const { runs } = textRuns(result.bytes);
    // The first case's page: the first with a numbered line in a clipped box (a Devanagari title is drawn in pieces, so not by its title).
    const page = runs.find((r) => r.text === '1.' && r.size === 10.5 && r.clip !== null)!.page;
    const numbers = [1, 2, 3].map((n) => runs.find((r) => r.page === page && r.text === `${n}.` && r.size === 10.5)!);
    assert.ok(numbers.every(Boolean), `${labels.join(' ')}: the three rows are numbered`);
    // The Treatment row's text is what its box clips; its lines are the baselines of its runs.
    const inBox = runs.filter((r) => r.page === page && JSON.stringify(r.clip) === JSON.stringify(numbers[0].clip));
    const baselines = [...new Set(inBox.map((r) => r.y.toFixed(1)))].map(Number).sort((a, b) => b - a);
    const rowLines = numbers.map((number, n) => baselines.filter((y) => y <= number.y + 0.05 && (n === 2 || y > numbers[n + 1].y + 0.05)));
    measured.push(`${lang} ${labels.join(' ')}: rows of ${rowLines.map((l) => l.length).join(', ')} lines, ${baselines.length} in all, overflows ${result.overflows.length}`);
    // Five lines is the Treatment row's room (page-fit README §AC3): a labelled table that needs more is reported, so `generation`
    // has it rewritten; one that fits is not.
    if (baselines.length <= 5) assert.deepEqual(result.overflows, [], measured.at(-1));
    else assert.deepEqual(result.overflows.map((o) => o.partRef), [{ kind: 'case', chapter: 0, case: 0 }], measured.at(-1));
    // Each row's labels are drawn among its own lines, 8.5 pt; a Devanagari line is drawn in several runs, so the row's small text is read whole.
    for (const [n, lines] of rowLines.entries()) {
      const small = inBox.filter((r) => r.size === 8.5 && lines.some((y) => Math.abs(r.y - y) < 0.1)).map((r) => r.text).join('').replace(/\s/g, '');
      for (const label of labels) assert.ok(small.includes(label.toLocaleUpperCase(lang).replace(/\s/g, '')), `row ${n + 1}: "${label}" drawn on its lines, in: ${small}`);
    }
    if (lang === 'en') {
      const dose = inBox.find((r) => r.text === table.rows[0][1])!;
      assert.ok(dose && dose.face === 'AvenirNext-Bold' && Math.abs(dose.y - numbers[0].y) < 0.1, 'the dose is bold, on its row\'s first line');
    }
  }
  // The measure, for the card: printed when the suite runs with the real engine.
  console.log(`f1 H1 measured: ${measured.join('; ')}`);
  // English rows that wrap once their labels are drawn fill the five lines with three rows; a fourth such row is over the room and is
  // reported, not drawn past the box.
  const [english] = TWO_DOSE_TABLES;
  const four = { ...english.table, rows: [...english.table.rows, ['Cetirizine', '1 tablet once a day at night', 'half a tablet once a day at night']] };
  const over = await render(book(withTreatmentTable(caseSample('en'), four)), 'screen', { costRef });
  assert.deepEqual(over.overflows.map((o) => o.partRef), [{ kind: 'case', chapter: 0, case: 0 }], 'four labelled rows that wrap are reported');
});

test('real engine, f1 H1: a usual drug / dose / note table draws no label: the sample\'s Treatment lines carry no 8.5 pt text', onEnglish, async () => {
  const render = await realRender();
  const content = caseSample('en');
  const { runs } = textRuns((await render(book(content), 'screen', { costRef })).bytes);
  const page = find(runs, content.body.chapters[0].cases[0].title).page;
  const numbers = runs.filter((r) => r.page === page && /^[1-9]\.$/.test(r.text) && r.size === 10.5);
  assert.ok(numbers.length >= 3);
  for (const number of numbers) assert.ok(!runs.some((r) => r.page === page && r.size === 8.5 && Math.abs(r.y - number.y) < 0.2), `no label on the line of ${number.text}`);
});

// ---- p6-f05-04-lay-out-case-book.f1-case-table-shape.f1-label-order-on-page: the page, read in order, sets each label immediately
// before its own column's cell. The tests above find a label somewhere on its row; this one fixes its place and its cell.

test('real engine, f1.f1 AC1: read in order, each row of the reviewer\'s three tables is number and drug, then each label immediately followed by its own column\'s cell', onHindi, async () => {
  const render = await realRender();
  for (const { lang, table, labels } of TWO_DOSE_TABLES) {
    const content = withTreatmentTable(caseSample(lang), table);
    const { runs } = textRuns((await render(book(content), 'screen', { costRef })).bytes);
    const page = runs.find((r) => r.text === '1.' && r.size === 10.5 && r.clip !== null)!.page;
    const numbers = [1, 2, 3].map((n) => runs.find((r) => r.page === page && r.text === `${n}.` && r.size === 10.5)!);
    const inBox = runs.filter((r) => r.page === page && JSON.stringify(r.clip) === JSON.stringify(numbers[0].clip) && r.text.trim() !== '');
    const baselines = [...new Set(inBox.map((r) => r.y.toFixed(1)))].map(Number).sort((a, b) => b - a);
    const lineOf = (r: TextRun) => baselines.findIndex((y) => Math.abs(r.y - y) < 0.1);
    // A run is a label (8.5 pt), the dose (the bold body face) or other body text; a row is its runs line by line, left to right,
    // with neighbouring runs of one kind joined and white space dropped, as a reader meets them.
    const kind = (r: TextRun) => (r.size === 8.5 ? 'label' : /Bold/.test(r.face) ? 'dose' : 'text');
    const squeeze = (text: string) => text.replace(/\s/g, '');
    table.rows.forEach((row: string[], n: number) => {
      const lines = baselines.filter((y) => y <= numbers[n].y + 0.05 && (n === 2 || y > numbers[n + 1].y + 0.05));
      const ordered = inBox
        .filter((r) => lines.some((y) => Math.abs(r.y - y) < 0.1))
        .sort((a, b) => lineOf(a) - lineOf(b) || a.x - b.x);
      const read: [string, string][] = [];
      for (const r of ordered) {
        const last = read.at(-1);
        if (last && last[0] === kind(r)) last[1] += squeeze(r.text);
        else read.push([kind(r), squeeze(r.text)]);
      }
      const expected: [string, string][] = [
        ['text', squeeze(`${n + 1}.${row[0]}`)],
        ['label', squeeze(labels[0].toLocaleUpperCase(lang))],
        ['dose', squeeze(row[1])],
        ['label', squeeze(labels[1].toLocaleUpperCase(lang))],
        ['text', squeeze(row[2])],
      ];
      assert.deepEqual(read, expected, `${lang} ${labels.join(' ')}, row ${n + 1}: each label is followed at once by its own column's cell`);
    });
  }
});

// ---- p6-f05-04-lay-out-case-book.m2-running-head-width (round 2 finding 2): each side of the running head has a width, and a head
// too long for its side is shortened, on its one line at the head line. A side narrower than half the line keeps its width and the
// other side takes the rest; two sides both wider than half each take half. A head wider than its side shows its first words, as
// many as fit, with an ellipsis; a first word too wide alone shows its first letters. A shortened head is not an overflow: the
// chapter title is drawn whole on the chapter's bar and bands, the contents and the bookmarks, the book title on the cover and the
// title page.

/** The book with the title `title`: the cover's, so the running head's left side. */
function withBookTitle(content: Json, title: string): Json {
  const book = structuredClone(content);
  book.cover.title = title;
  return book;
}
const squeeze = (text: string) => text.replace(/\s/g, '');
/** What a head may show of `title`, white space dropped: the title, or its first words, less a comma or stop they end on, and "…". */
const showable = (title: string) => {
  const words = title.split(' ');
  return [squeeze(title), ...words.slice(1).map((_, n) => `${squeeze(words.slice(0, n + 1).join(' ').replace(/[\s,;:.\-–—।]+$/u, ''))}…`)];
};
/**
 * Every page's running head: its runs, one line, at the head line (the line box's top at the theme's distance from the top edge and a
 * hairline's width below it, the rule's own width; the baseline 0.8 em and half the leading below that), read left to right
 * and split at the first ellipsis or, when the left side is whole, after the left side's text.
 */
function heads(runs: TextRun[], content: Json, left: string) {
  const input = compose(book(content), 'screen');
  const s = input.styles.runningHead;
  const baseline = input.page.headFromEdgeMm + input.spacingMm.ruleHair + ((0.8 + (s.lineHeight - 1) / 2) * s.sizePt) / PT;
  const top = (r: TextRun) => 297 - r.y;
  const inHead = runs.filter((r) => r.size === s.sizePt && top(r) < input.page.margins.topMm && r.text !== '');
  const pages = [...new Set(inHead.map((r) => r.page))];
  return pages.map((page) => {
    const own = inHead.filter((r) => r.page === page).sort((a, b) => a.x - b.x);
    for (const r of own) assert.ok(Math.abs(top(r) - baseline) < 0.05, `page ${page}: "${r.text}" is on the head line, ${top(r).toFixed(2)} mm from the top edge, not ${baseline.toFixed(2)}`);
    const line = squeeze(own.map((r) => r.text).join(''));
    const cut = line.startsWith(squeeze(left)) ? squeeze(left).length : line.indexOf('…') + 1;
    assert.ok(cut > 0, `page ${page}: the left side is "${left}" or shortened: "${line}"`);
    return { page, left: line.slice(0, cut), right: line.slice(cut) };
  });
}
/** The pages the heads are on: every page from the first one with a head, after the front pages, to the page before the back cover. */
const everyPageFrom = (all: { page: number }[], pages: number) => {
  assert.ok(all.length > 0 && all[0].page > 5, `the first head is after the front pages: ${all[0]?.page}`);
  return Array.from({ length: pages - all[0].page }, (_, i) => all[0].page + i);
};

test('real engine, m2 AC1: a 62-character English chapter title is drawn whole on one line at the head line on every page of its chapter, the book title beside it; no overflow', onEnglish, async () => {
  const render = await realRender();
  // 62 characters, 243.7 pt at 8 pt: wider than half the head line (235.6 pt), as the reviewer's were.
  const title = 'COPD, asthma and pneumonia: chronic lung conditions in old men';
  assert.equal(title.length, 62);
  const content = withChapterTitle(caseSample('en'), title);
  const result = await render(book(content), 'screen', { costRef });
  assert.deepEqual(result.overflows, []);
  const all = heads(textRuns(result.bytes).runs, content, content.cover.title);
  assert.deepEqual(all.map((h) => h.page), everyPageFrom(all, result.pages), 'a head on every page from the first case to the back cover');
  for (const h of all) assert.equal(h.left, squeeze(content.cover.title), `page ${h.page}: the book title, whole`);
  const chapter = all.filter((h) => h.right === squeeze(title));
  assert.ok(chapter.length >= content.body.chapters[0].cases.length + 1, `the whole title on each case and extras page of chapter 1: ${chapter.length} pages`);
});

test('real engine, m2 AC1: a 104-character English chapter title is drawn on one line at the head line, whole or as its first words and an ellipsis; no mark for the head', onEnglish, async () => {
  const render = await realRender();
  const title = 'Respiratory infections and chronic lung conditions in adults, including asthma, bronchitis and pneumonia';
  assert.equal(title.length, 104);
  const content = withChapterTitle(caseSample('en'), title);
  const bandPt = (compose(book(content), 'screen').parts.find((p) => p.kind === 'case-chapter') as Json).frame.bandMm * PT;
  const result = await render(book(content), 'screen', { costRef });
  for (const o of result.overflows) assert.ok(Math.abs(o.boxPt - bandPt) < 0.01, `only the band may report the title: ${JSON.stringify(o)}`);
  const all = heads(textRuns(result.bytes).runs, content, content.cover.title);
  const chapter = all.filter((h) => !content.body.chapters.slice(1).some((c: Json) => h.right === squeeze(c.title)) && h.right !== squeeze(t('book.answerKey', 'en')));
  assert.ok(chapter.length >= content.body.chapters[0].cases.length + 1, `chapter 1's pages: ${chapter.length}`);
  for (const h of chapter) assert.ok(showable(title).includes(h.right), `page ${h.page}: "${h.right}" is the title or its first words and an ellipsis`);
});

test('real engine, m2 AC1: a 70-character English book title is drawn whole on one line at the left of every head, beside the chapter titles', onEnglish, async () => {
  const render = await realRender();
  const title = 'Everyday Medicine: a case book of the usual conditions of primary care';
  assert.equal(title.length, 70);
  const content = withBookTitle(caseSample('en'), title);
  const result = await render(book(content), 'screen', { costRef });
  assert.deepEqual(result.overflows, []);
  const all = heads(textRuns(result.bytes).runs, content, title);
  assert.deepEqual(all.map((h) => h.page), everyPageFrom(all, result.pages));
  for (const h of all) {
    assert.equal(h.left, squeeze(title), `page ${h.page}: the book title, whole`);
    assert.ok(content.body.chapters.some((c: Json) => h.right === squeeze(c.title)) || h.right === squeeze(t('book.answerKey', 'en')), `page ${h.page}: "${h.right}" whole`);
  }
});

test('real engine, m2 AC1: a 70-character book title beside a 104-character chapter title: each side takes half the line and shows its first words and an ellipsis, on one line', onEnglish, async () => {
  const render = await realRender();
  const book70 = 'Everyday Medicine: a case book of the usual conditions of primary care';
  const chapter104 = 'Respiratory infections and chronic lung conditions in adults, including asthma, bronchitis and pneumonia';
  const content = withChapterTitle(withBookTitle(caseSample('en'), book70), chapter104);
  const result = await render(book(content), 'screen', { costRef });
  const all = heads(textRuns(result.bytes).runs, content, book70);
  const first = all.filter((h) => h.right.startsWith('Respiratory'));
  assert.ok(first.length >= content.body.chapters[0].cases.length + 1);
  // The most words that fit half the line (235.6 pt at 8 pt): the next word, "primary" or "including", would not.
  for (const h of first) {
    assert.equal(h.left, squeeze('Everyday Medicine: a case book of the usual conditions of…'), `page ${h.page}: the book title shortened at a word`);
    assert.equal(h.right, squeeze('Respiratory infections and chronic lung conditions in adults…'), `page ${h.page}: the chapter title shortened at a word, its comma dropped`);
  }
  for (const h of all.filter((x) => !x.right.startsWith('Respiratory'))) assert.ok(showable(book70).includes(h.left), `page ${h.page}: "${h.left}"`);
});

test('real engine, m2 AC1: a chapter title of one word too wide for its side shows its first letters and an ellipsis, on one line', onEnglish, async () => {
  const render = await realRender();
  const title = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(3);
  const content = withChapterTitle(caseSample('en'), title);
  const result = await render(book(content), 'screen', { costRef });
  const all = heads(textRuns(result.bytes).runs, content, content.cover.title);
  const chapter = all.filter((h) => h.right.startsWith('Pneumono'));
  assert.ok(chapter.length >= content.body.chapters[0].cases.length + 1);
  for (const h of chapter) assert.ok(h.right.endsWith('…') && title.startsWith(h.right.slice(0, -1)) && h.right.length > 60, `page ${h.page}: "${h.right}"`);
});

test('real engine, m2 round 1 Medium 1: a Hindi chapter title of one word too wide for its side is cut at a whole grapheme cluster, never inside a conjunct', onHindi, async () => {
  const render = await realRender();
  const word = 'संक्षिप्तीकरणक्षत्रिय'.repeat(12);
  // Intl's grapheme clusters are Typst's here: "क्षि" and "त्रि" are one cluster each (Unicode 15.1 conjuncts).
  const clusters = [...new Intl.Segmenter('hi', { granularity: 'grapheme' }).segment(word)].map((c) => c.segment);
  assert.deepEqual(clusters.slice(0, 9), ['सं', 'क्षि', 'प्ती', 'क', 'र', 'ण', 'क्ष', 'त्रि', 'य']);
  // With this book title the side's width ends inside "क्षि": a cut by code points would show "…संक्ष…", a conjunct without its vowel sign.
  const bookTitle = 'रोज़ की चिकित्सा बुक';
  const content = withBookTitle(withChapterTitle(caseSample('hi'), word), bookTitle);
  const result = await render(book(content), 'screen', { costRef });
  const all = heads(textRuns(result.bytes).runs, content, bookTitle);
  const chapter = all.filter((h) => h.right.startsWith('संक्षि'));
  assert.ok(chapter.length >= content.body.chapters[0].cases.length + 1, `chapter 1's pages: ${chapter.length}`);
  const whole = new Set(clusters.map((_, k) => clusters.slice(0, k + 1).join('')));
  for (const h of chapter) {
    assert.ok(h.right.endsWith('…') && h.right.length > 40, `page ${h.page}: "${h.right}"`);
    assert.ok(whole.has(h.right.slice(0, -1)), `page ${h.page}: "${h.right}" ends on a whole cluster`);
  }
});

test('real engine, m2 AC1: Hindi: an 83-character chapter title is drawn whole on one line; with a 73-character book title each side is shortened at a word, on one line', onHindi, async () => {
  const render = await realRender();
  const title = 'साँस की पुरानी बीमारियाँ और वयस्कों में फेफड़ों के संक्रमण, दमा और उसकी देखभाल सहित';
  const long = 'रोज़ की चिकित्सा: प्राथमिक देखभाल की आम बीमारियों और उनके इलाज की केस बुक';
  assert.equal(title.length, 83);
  const content = withChapterTitle(caseSample('hi'), title);
  const whole = await render(book(content), 'screen', { costRef });
  assert.deepEqual(whole.overflows, []);
  const all = heads(textRuns(whole.bytes).runs, content, content.cover.title);
  assert.deepEqual(all.map((h) => h.page), everyPageFrom(all, whole.pages));
  const chapter = all.filter((h) => h.right === squeeze(title));
  assert.ok(chapter.length >= content.body.chapters[0].cases.length + 1, `the whole title on chapter 1's pages: ${chapter.length}`);
  for (const h of all) assert.equal(h.left, squeeze(content.cover.title));

  const both = withBookTitle(content, long);
  const shortened = await render(book(both), 'screen', { costRef });
  assert.deepEqual(shortened.overflows, []);
  const heads2 = heads(textRuns(shortened.bytes).runs, both, long);
  const first = heads2.filter((h) => h.right.startsWith(squeeze('साँस की')));
  assert.ok(first.length >= content.body.chapters[0].cases.length + 1);
  for (const h of first) {
    assert.equal(h.left, squeeze('रोज़ की चिकित्सा: प्राथमिक देखभाल की आम बीमारियों और उनके इलाज की…'), `page ${h.page}: the book title shortened at a word`);
    assert.equal(h.right, squeeze('साँस की पुरानी बीमारियाँ और वयस्कों में फेफड़ों के संक्रमण, दमा और उसकी…'), `page ${h.page}: the chapter title shortened at a word`);
  }
});

// ---- p6-f05-04-lay-out-case-book.m3-chapter-title-overflow-target: the writer's chapter title limit, measured in the band ----

// The writer refuses a case book chapter title over CASE_CHAPTER_TITLE_MAX characters (writer/checks.ts), so the band's mark, which
// names case 1 of the chapter, is never reached by a title the writer kept. The limit is held here to the band in its widest forms.
// Measured 2027-01-02, Typst 0.15.1, a title cut at each length (kicker and three lines need 70.55 pt against the band's 51.84):
// English of long words ("Musculoskeletal, gastroenterological, ...") first overflows at 90 characters, all capitals ("WOMEN'S
// MENTAL HEALTH, ...") at 72, sentence case (the reviewer's) at 108; Hindi ("वयस्कों में श्वसन ...", "मस्कुलोस्केलेटल, ...",
// "महिलाओं का ...") fits at 123, 117 and 107 characters, the longest tried. Only a title of runs of "W" overflows under 60 (at 48).
const atLimit = (base: string) => {
  const cut = [...base].slice(0, CASE_CHAPTER_TITLE_MAX).join('');
  assert.equal([...cut].length, CASE_CHAPTER_TITLE_MAX, base);
  return cut;
};
const WIDEST = {
  en: ['Musculoskeletal, gastroenterological, otorhinolaryngological and electroencephalographic findings', "WOMEN'S MENTAL HEALTH, MIGRAINE, MENOPAUSE AND MATERNAL WELLBEING MATTERS"],
  hi: ['मस्कुलोस्केलेटल, गैस्ट्रोएंटेरोलॉजिकल, ओटोराइनोलैरिंगोलॉजिकल और इलेक्ट्रोएन्सेफ़ेलोग्राफ़िक जाँचें', 'वयस्कों में श्वसन संक्रमण और फेफड़ों की पुरानी बीमारियाँ, और बच्चों तथा बुज़ुर्गों में उनके बाद की स्थितियाँ'],
};

for (const lang of ['en', 'hi'] as const) {
  test(`real engine, m3 AC1: ${lang === 'en' ? 'an English' : 'a Hindi'} chapter title at the writer's limit (${CASE_CHAPTER_TITLE_MAX} characters) in its widest forms fits the band: no overflow, the same pages`, lang === 'en' ? onEnglish : onHindi, async () => {
    const render = await realRender();
    const plain = await render(book(caseSample(lang)), 'screen', { costRef });
    for (const title of WIDEST[lang].map(atLimit)) {
      const result = await render(book(withChapterTitle(caseSample(lang), title)), 'screen', { costRef });
      assert.deepEqual(result.overflows, [], `"${title}" fits the band`);
      assert.equal(result.pages, plain.pages, `"${title}" moves no page`);
    }
  });
}
