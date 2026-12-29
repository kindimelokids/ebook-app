// p6-f03-05-render-screen-pdf, written first. `render` makes a Course book's screen PDF with the pinned engine run as a child
// process, counts its pages from the PDF and lists the fixed boxes that overflow (ADR 0003 Decisions 1-3, 5, 6, 8).
// Most tests run a stand-in engine, passed to the start-up check through its expected-sha256 argument (AC5). The tests at the
// end need the real engine and the theme's fonts, the owner's one-time step (milestones §A): they run only when
// RENDER_TYPST_PATH and RENDER_FONT_DIR name them, and are skipped otherwise, saying why.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import * as render from '../src/modules/render/index.ts';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose } from '../src/modules/layout/index.ts';
import type { BookContent } from '../src/modules/book-model/index.ts';
import type { CostRef } from '../src/modules/metering/index.ts';
import { sampleContent } from './helpers/course-book.ts';

type Json = Record<string, any>;

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const renderDir = join(root, 'src/modules/render');
const sha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const costRef: CostRef = { bookId: 'book-1', jobId: 'job-1', attempt: 1 };
const english = () => sampleContent('en') as unknown as BookContent;
/** The pinned engine's sha256 for this Mac (darwin-x64): the binary of release archive typst-x86_64-apple-darwin, sha256 7f9fdd95…e0fa (ADR 0003 E19). */
const PINNED_DARWIN_X64 = 'a6fb5786e71f6f95d8323b326353770734c1e4624e7c108783ea578723916b46';

/** Every folder the tests make, removed when they end: the stand-ins keep copies of each work folder they ran in. */
const made: string[] = [];
const tempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A PDF of `pages` empty pages, as plain as a PDF gets. */
function plainPdf(pages: number): string {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = [`<</Type/Catalog/Pages 2 0 R/Lang(en)>>`, `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`];
  for (let i = 0; i < pages; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>');
  return `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<</Root 1 0 R>>\n%%EOF\n`;
}

type Call = { args: string[]; cwd: string; pid: number; files: string };
type StandIn = { path: string; sha256: string; configure(config: Json): void; calls(): Call[] };

/**
 * A stand-in for the engine: a script that copies the folder it runs in for the test to read, then for `compile` writes the PDF
 * its config says (a plain PDF of `pages` pages by default) to its last argument, and for `eval` prints the config's overflow marks.
 */
function makeStandIn(): StandIn {
  const dir = tempDir('render-standin-');
  mkdirSync(join(dir, 'calls'));
  const path = join(dir, 'engine');
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ pages: 3 }));
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
const dir = ${JSON.stringify(dir)};
const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
if (config.ignoreTerm) process.on('SIGTERM', () => {});
const args = process.argv.slice(2);
const call = path.join(dir, 'calls', String(fs.readdirSync(path.join(dir, 'calls')).length).padStart(3, '0'));
fs.mkdirSync(call);
fs.cpSync(process.cwd(), path.join(call, 'files'), { recursive: true });
fs.writeFileSync(path.join(call, 'call.json'), JSON.stringify({ args, cwd: process.cwd(), pid: process.pid }));
const plainPdf = ${plainPdf.toString()};
const answer = () => {
  if (config.exitCode) { process.stderr.write(config.stderr || 'error: the stand-in failed'); process.exit(config.exitCode); }
  if (config.warning) process.stderr.write(config.warning);
  if (args[0] === 'compile') fs.writeFileSync(path.resolve(args[args.length - 1]), config.pdf ?? plainPdf(config.pages));
  else if (args[0] === 'eval') process.stdout.write(config.evalOutput ?? JSON.stringify(config.overflows ?? []));
  else { process.stderr.write('unknown command ' + args[0]); process.exit(2); }
};
config.sleepMs ? setTimeout(answer, config.sleepMs) : answer();
`,
  );
  chmodSync(path, 0o755);
  return {
    path,
    sha256: sha256(path),
    configure: (config) => writeFileSync(join(dir, 'config.json'), JSON.stringify(config)),
    calls: () =>
      readdirSync(join(dir, 'calls'))
        .sort()
        .map((n) => ({ ...JSON.parse(readFileSync(join(dir, 'calls', n, 'call.json'), 'utf8')), files: join(dir, 'calls', n, 'files') })),
  };
}

/** A font folder holding the course theme's English font files (empty files: the stand-in reads none). */
function fontFolder(names: string[] = ['Charter.ttc', 'Avenir Next.ttc']): string {
  const dir = tempDir('render-fonts-');
  for (const name of names) writeFileSync(join(dir, name), '');
  return dir;
}

type Recorded = { ref: CostRef; kind: string; units: Json; costMinor: number | null; at?: Date };

async function setUp(config: Json = { pages: 3 }, options: { inTx?: () => boolean; fonts?: string[] } = {}) {
  const standIn = makeStandIn();
  standIn.configure(config);
  const fontDir = fontFolder(options.fonts);
  const engine = await checkEngine({ binaryPath: standIn.path, fontDir }, standIn.sha256);
  const recorded: Recorded[] = [];
  const at = new Date('2026-12-30T10:00:00+05:30');
  const make = createRender({
    engine,
    inTx: options.inTx ?? (() => false),
    record: async (ref, kind, units, costMinor, when) => {
      recorded.push({ ref, kind, units: units as Json, costMinor, at: when });
    },
    now: () => at,
  });
  return { standIn, fontDir, engine, make, recorded, at };
}

/** The compile call's main source file, as the engine was given it. */
function mainSource(call: Call): string {
  const source = call.args.at(-2)!;
  return readFileSync(join(call.files, source), 'utf8');
}

const compiles = (standIn: StandIn) => standIn.calls().filter((c) => c.args[0] === 'compile');

const picture = (rgb: { r: number; g: number; b: number }) =>
  sharp({ create: { width: 30, height: 20, channels: 3, background: rgb } }).jpeg().toBuffer().then((b) => new Uint8Array(b));

test('AC1: render returns the PDF the engine made, its page count read from that PDF, and its overflows', async () => {
  const overflows = [{ partRef: { kind: 'back-cover' }, neededPt: 512.5, boxPt: 480 }];
  const { standIn, make } = await setUp({ pages: 7, overflows });
  const result = await make(english(), 'screen', { costRef });
  assert.equal(new TextDecoder('latin1').decode(result.bytes), plainPdf(7));
  assert.equal(result.pages, 7, 'the page count is read from the PDF made');
  assert.deepEqual(result.overflows, overflows);
  assert.deepEqual(Object.keys(result).sort(), ['bytes', 'overflows', 'pages']);
  assert.equal(compiles(standIn).length, 1);
});

test('AC1: no overflow mark gives an empty list', async () => {
  const { make } = await setUp({ pages: 2 });
  assert.deepEqual((await make(english(), 'screen', { costRef })).overflows, []);
});

test('AC1: a file with no readable page count, an engine failure or a malformed overflow mark fails the render, saying which', async () => {
  const cases: [Json, RegExp][] = [
    [{ pdf: 'not a pdf' }, /page count/],
    [{ pages: 0 }, /page count/],
    [{ exitCode: 1, stderr: 'error: unknown font family: Charter' }, /unknown font family: Charter/],
    [{ pages: 2, overflows: [{ partRef: { kind: 'back-cover' }, neededPt: 'tall' }] }, /overflow/],
    [{ pages: 2, overflows: [{ partRef: { kind: 'cover' }, neededPt: 10, boxPt: 5 }] }, /overflow/],
    [{ pages: 2, evalOutput: 'error: no such label' }, /overflow marks that are not JSON/],
    [{ pages: 2, warning: 'warning: unknown font family: charter' }, /could not find a font the theme names/],
  ];
  for (const [config, message] of cases) {
    const { make } = await setUp(config);
    await assert.rejects(make(english(), 'screen', { costRef }), (e: Error) => message.test(e.message), JSON.stringify(config));
  }
});

test('AC1: no engine string crosses render/index.ts, and it exports only the port and its start-up check', () => {
  const index = readFileSync(join(renderDir, 'index.ts'), 'utf8');
  assert.doesNotMatch(index, /typst|\.typ\b/i);
  assert.deepEqual(Object.keys(render).sort(), ['checkEngine', 'createRender', 'settingsFromEnv']);
});

test('AC2: the engine runs as a child process, with only the theme font folder for fonts', async () => {
  const { standIn, fontDir, make } = await setUp();
  await make(english(), 'screen', { costRef });
  const calls = standIn.calls();
  assert.ok(calls.length >= 1);
  for (const call of calls) {
    assert.notEqual(call.pid, process.pid, 'a child process, not this one');
    assert.ok(call.args.includes('--ignore-system-fonts'), call.args.join(' '));
    assert.equal(call.args[call.args.indexOf('--font-path') + 1], fontDir, call.args.join(' '));
  }
});

test('AC2: render refuses to run inside a db.tx, before it starts the engine', async () => {
  const { standIn, make, recorded } = await setUp({ pages: 2 }, { inTx: () => true });
  await assert.rejects(make(english(), 'screen', { costRef }), /db\.tx/);
  assert.equal(standIn.calls().length, 0);
  assert.equal(recorded.length, 0);
});

test('AC2: the same content rendered twice gives the engine the same source and the same page count', async () => {
  const { standIn, make } = await setUp({ pages: 5 });
  const first = await make(english(), 'screen', { costRef });
  const second = await make(english(), 'screen', { costRef });
  assert.equal(first.pages, second.pages);
  const [a, b] = compiles(standIn);
  const files = (call: Call) => readdirSync(call.files, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(call.files.length)).sort();
  assert.deepEqual(files(a), files(b));
  for (const f of files(a)) assert.ok(readFileSync(join(a.files, f)).equals(readFileSync(join(b.files, f))), `${f} differs between two renders of the same content`);
});

test('AC3: the first rule of the document sets the book language before any content, read from the book', async () => {
  // A Hindi book is p6-f03-05a's (D); here it only shows the language is the book's, so its font files are empty stand-ins too.
  const fonts = ['Charter.ttc', 'Avenir Next.ttc', 'Devanagari Sangam MN.ttc', 'Kohinoor.ttc'];
  for (const lang of ['en', 'hi'] as const) {
    const { standIn, make } = await setUp({ pages: 3 }, { fonts });
    await make(sampleContent(lang) as unknown as BookContent, 'screen', { costRef });
    const lines = mainSource(compiles(standIn)[0]).split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('//'));
    assert.equal(lines[0], `#set text(lang: "${lang}")`, lang);
  }
});

test('AC3: the binding side follows the book direction, never auto', async () => {
  for (const [direction, side] of [['ltr', 'left'], ['rtl', 'right']] as const) {
    const content = sampleContent('en');
    content.profile.language.direction = direction;
    const { standIn, make } = await setUp();
    await make(content as unknown as BookContent, 'screen', { costRef });
    const source = mainSource(compiles(standIn)[0]);
    assert.match(source, new RegExp(`#set page\\(binding: ${side}\\)`), direction);
    assert.doesNotMatch(source, /binding: auto/);
  }
});

test('AC3: no module file writes the language as English', () => {
  for (const entry of readdirSync(renderDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    assert.doesNotMatch(text, /lang:\s*"en"|lang:\s*'en'/, entry.name);
  }
});

test('the pictures given reach the engine byte for byte', async () => {
  const content = sampleContent('en');
  const cover = await picture({ r: 200, g: 40, b: 40 });
  const { standIn, make } = await setUp();
  await make(content as unknown as BookContent, 'screen', { costRef, pictures: new Map([[content.cover.image.asset, cover]]) });
  const [call] = compiles(standIn);
  const files = readdirSync(call.files, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  const same = files.filter((f) => readFileSync(f).equals(Buffer.from(cover)));
  assert.equal(same.length, 1, 'the cover picture is written once, as given');
  // The input names the file at the cover's place, and no file at a place with no picture: the element library draws what it names.
  const input = JSON.parse(readFileSync(join(call.files, 'input.json'), 'utf8'));
  const places: Json[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node !== null && typeof node === 'object') {
      if ('placeRef' in node && 'asset' in node) places.push(node as Json);
      else Object.values(node).forEach(walk);
    }
  };
  walk(input.parts);
  assert.ok(places.length > 1);
  for (const place of places) {
    if (place.asset === content.cover.image.asset) assert.ok(readFileSync(join(call.files, place.file)).equals(Buffer.from(cover)), 'the cover place names the cover picture file');
    else assert.equal(place.file, undefined, `${place.asset} has no picture, so names no file`);
  }
});

test('a picture that is not an image file fails the render, naming its asset', async () => {
  const content = sampleContent('en');
  const { standIn, make } = await setUp();
  const pictures = new Map([[content.cover.image.asset, new TextEncoder().encode('not a picture')]]);
  await assert.rejects(make(content as unknown as BookContent, 'screen', { costRef, pictures }), (e: Error) => e.message.includes(content.cover.image.asset));
  assert.equal(standIn.calls().length, 0);
});

test('AC5: a platform with no pinned sha256 is refused, saying so', async () => {
  const standIn = makeStandIn();
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, null), (e: Error) => /No sha256 is pinned/.test(e.message) && e.message.includes(standIn.path));
});

test('AC5: settings name the engine binary and the font folder, and nothing else', () => {
  assert.deepEqual(settingsFromEnv({ RENDER_TYPST_PATH: '/opt/typst/typst', RENDER_FONT_DIR: '/opt/fonts', RENDER_TYPST_SHA256: 'f'.repeat(64) }), {
    binaryPath: '/opt/typst/typst',
    fontDir: '/opt/fonts',
  });
  assert.deepEqual(settingsFromEnv({}), { binaryPath: undefined, fontDir: undefined });
});

test('AC5: the default expected sha256 is the one pinned for this platform, and no setting changes it', async () => {
  const standIn = makeStandIn();
  const fontDir = fontFolder();
  const env = { RENDER_TYPST_PATH: standIn.path, RENDER_FONT_DIR: fontDir, RENDER_TYPST_SHA256: standIn.sha256, TYPST_SHA256: standIn.sha256 };
  const pinned = `${process.platform}-${process.arch}` === 'darwin-x64' ? PINNED_DARWIN_X64 : null;
  // The environment itself holds the stand-in's hash under every likely name, while the check runs with its default.
  const names = ['RENDER_TYPST_SHA256', 'TYPST_SHA256', 'RENDER_SHA256', 'RENDER_ENGINE_SHA256'];
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) process.env[name] = standIn.sha256;
  after(() => {
    for (const [name, value] of saved) value === undefined ? delete process.env[name] : (process.env[name] = value);
  });
  await assert.rejects(checkEngine(settingsFromEnv(env)), (e: Error) => {
    assert.ok(e.message.includes(standIn.path), e.message);
    assert.ok(e.message.includes('0.15.1'), e.message);
    if (pinned) assert.ok(e.message.includes(pinned), `the message names the hash expected: ${e.message}`);
    else assert.match(e.message, new RegExp(`${process.platform}-${process.arch}`));
    return true;
  });
});

test('AC5: a binary that is not the pinned one is refused, naming the hash expected', async () => {
  const standIn = makeStandIn();
  const expected = 'b'.repeat(64);
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, expected), (e: Error) => e.message.includes(expected) && e.message.includes(standIn.path));
});

test('AC5: a missing binary, or none named, stops start-up naming the path looked at and the version wanted', async () => {
  const missing = join(tempDir('render-none-'), 'typst');
  await assert.rejects(checkEngine({ binaryPath: missing, fontDir: fontFolder() }, 'a'.repeat(64)), (e: Error) => e.message.includes(missing) && e.message.includes('0.15.1'));
  await assert.rejects(checkEngine({ binaryPath: undefined, fontDir: fontFolder() }, 'a'.repeat(64)), (e: Error) => e.message.includes('RENDER_TYPST_PATH') && e.message.includes('0.15.1'));
});

test('AC5: a missing font file of the course theme stops start-up, naming each file and where it was looked for', async () => {
  const standIn = makeStandIn();
  const empty = fontFolder([]);
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: empty }, standIn.sha256), (e: Error) => {
    for (const name of ['Charter.ttc', 'Avenir Next.ttc']) assert.ok(e.message.includes(join(empty, name)), e.message);
    return true;
  });
  const half = fontFolder(['Charter.ttc']);
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: half }, standIn.sha256), (e: Error) => e.message.includes(join(half, 'Avenir Next.ttc')) && !e.message.includes(join(half, 'Charter.ttc')));
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: undefined }, standIn.sha256), /RENDER_FONT_DIR/);
});

test('AC5: a missing binary and missing fonts are named together, so one start-up shows all of it', async () => {
  const missing = join(tempDir('render-none-'), 'typst');
  const empty = fontFolder([]);
  await assert.rejects(checkEngine({ binaryPath: missing, fontDir: empty }, 'a'.repeat(64)), (e: Error) => e.message.includes(missing) && e.message.includes(join(empty, 'Charter.ttc')));
});

test('AC5: a book whose fonts are not in the folder is refused before the engine runs, naming each file', async () => {
  const { standIn, fontDir, make } = await setUp();
  await assert.rejects(make(sampleContent('hi') as unknown as BookContent, 'screen', { costRef }), (e: Error) => e.message.includes(fontDir) && /Kohinoor\.ttc/.test(e.message));
  assert.equal(standIn.calls().length, 0);
});

test('AC5: only an engine the start-up check passed can render', () => {
  const forged = { binaryPath: '/bin/sh', fontDir: '/tmp' } as unknown as Engine;
  assert.throws(() => createRender({ engine: forged, inTx: () => false }), /check/);
});

test('AC5: each render is recorded by metering against its costRef, at the injected time; a failed render records nothing', async () => {
  const { make, recorded, at } = await setUp({ pages: 4 });
  await make(english(), 'screen', { costRef });
  assert.deepEqual(recorded, [{ ref: costRef, kind: 'render', units: { format: 'screen', pages: 4 }, costMinor: 0, at }]);
  const failing = await setUp({ exitCode: 1 });
  await assert.rejects(failing.make(english(), 'screen', { costRef }));
  assert.equal(failing.recorded.length, 0);
});

async function timed(config: Json, timeoutMs: number) {
  const standIn = makeStandIn();
  standIn.configure(config);
  const engine = await checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, standIn.sha256);
  const recorded: unknown[] = [];
  const make = createRender({ engine, inTx: () => false, record: async (...args) => void recorded.push(args), timeoutMs });
  const started = Date.now();
  const outcome = await make(english(), 'screen', { costRef }).then(() => null, (e: Error) => e);
  return { standIn, error: outcome, ms: Date.now() - started, recorded };
}

test('an engine that runs past the time limit is stopped and the render fails', async () => {
  const { error, ms, recorded } = await timed({ pages: 1, sleepMs: 5_000 }, 300);
  assert.match(String(error?.message), /time limit/);
  assert.ok(ms < 2_500, `the render did not wait for the engine to finish: ${ms} ms`);
  assert.equal(recorded.length, 0);
});

test('the time limit is for the whole render, not for each engine run (ADR 0002: no step over 300 s)', async () => {
  // Compile and eval each take about 850 ms (the stand-in's start and a 500 ms wait), under the limit of 1300 ms alone, over it together.
  const { standIn, error } = await timed({ pages: 1, sleepMs: 500 }, 1_300);
  assert.match(String(error?.message), /time limit/);
  assert.deepEqual(standIn.calls().map((c) => c.args[0]), ['compile', 'eval']);
});

test('an engine that ignores SIGTERM is killed after a short grace, and its late exit 0 is no success', async () => {
  // The limit leaves the stand-in time to start and install its handler, so SIGTERM finds it ignoring.
  const { error, ms } = await timed({ pages: 1, sleepMs: 20_000, ignoreTerm: true }, 1_500);
  assert.match(String(error?.message), /time limit/);
  assert.ok(ms < 7_000, `the render ended ${ms} ms after it started, not after the engine's 20 s`);
});

test('the work folder is removed after every render: made, failed or stopped', async () => {
  const cases: Json[] = [{ pages: 2 }, { exitCode: 1 }, { pages: 2, evalOutput: 'not json' }];
  for (const config of cases) {
    const { standIn, make } = await setUp(config);
    await make(english(), 'screen', { costRef }).catch(() => null);
    const calls = standIn.calls();
    assert.ok(calls.length >= 1);
    for (const call of calls) assert.equal(existsSync(call.cwd), false, `${JSON.stringify(config)}: ${call.cwd} is left behind`);
  }
  const stopped = await timed({ pages: 1, sleepMs: 5_000 }, 300);
  for (const call of stopped.standIn.calls()) assert.equal(existsSync(call.cwd), false, `stopped: ${call.cwd} is left behind`);
});

// ---- The real engine: Typst 0.15.1 and the theme's fonts, the owner's one-time step (milestones §A) ----

const realSettings = settingsFromEnv(process.env);
const absent =
  realSettings.binaryPath && realSettings.fontDir && existsSync(realSettings.binaryPath)
    ? false
    : 'needs the real Typst 0.15.1 and the course theme fonts (milestones §A, the owner\'s setup): set RENDER_TYPST_PATH and RENDER_FONT_DIR';

let real: Promise<{ engine: Engine }> | null = null;
const realEngine = () => (real ??= checkEngine(realSettings).then((engine) => ({ engine })));
const realRender = async () => createRender({ engine: (await realEngine()).engine, inTx: () => false, record: async () => {} });

/** The PDF's objects as text, and a stream's bytes inflated. */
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

/**
 * Each line of text the PDF shows, in page and stream order: its page (1-based), the face it is set in, its size and its text,
 * read through each font's ToUnicode map. Enough of PDF 1.7 §9.4 and §9.10 for the engine's output: literal strings of 2-byte glyph ids.
 */
type TextRun = { page: number; face: string; size: number; text: string };
function textRuns(bytes: Uint8Array): TextRun[] {
  const pdf = latin1(bytes);
  const ref = (text: string, key: string) => new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`).exec(text)?.[1];
  const catalog = objectText(pdf, [...pdf.slice(0, pdf.search(/\/Type\s*\/Catalog/)).matchAll(/(\d+) 0 obj/g)].at(-1)![1]);
  const kids = [...objectText(pdf, ref(catalog, 'Pages')!).match(/\/Kids\s*\[([^\]]*)\]/)![1].matchAll(/(\d+)\s+0\s+R/g)].map((m) => m[1]);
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
  const runs: TextRun[] = [];
  kids.forEach((kid, k) => {
    const page = objectText(pdf, kid);
    const fonts = Object.fromEntries([...objectText(pdf, ref(page, 'Resources')!).match(/\/Font\s*<<([^>]*)>>/)?.[1].matchAll(/\/(\w+)\s+(\d+)\s+0\s+R/g) ?? []].map((m) => [m[1], m[2]]));
    const content = streamOf(bytes, ref(page, 'Contents')!).toString('latin1');
    for (const bt of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const tf = /\/(\w+)\s+([\d.]+)\s+Tf/.exec(bt[1]);
      if (!tf) continue;
      const map = mapOf(fonts[tf[1]]);
      const ids = [...bt[1].matchAll(/\(((?:\\[\s\S]|[^\\)])*)\)/g)].flatMap((m) => unescape(m[1]));
      let text = '';
      for (let i = 0; i + 1 < ids.length; i += 2) text += map.get(ids[i] * 256 + ids[i + 1]) ?? '\uFFFD';
      const face = /\/BaseFont\s*\/(?:[A-Z]{6}\+)?([\w-]+)/.exec(objectText(pdf, fonts[tf[1]]))![1];
      runs.push({ page: k + 1, face, size: Number(tf[2]), text: text.replace(/\s+/g, ' ').trim() });
    }
  });
  return runs;
}

test('real engine, AC1-AC3: an English Course book renders; its pages are the PDF\'s, twice the same; /Lang and direction from the book', { skip: absent }, async () => {
  const make = await realRender();
  const first = await make(english(), 'screen', { costRef });
  const second = await make(english(), 'screen', { costRef });
  const pdf = latin1(first.bytes);
  assert.ok(pdf.startsWith('%PDF-'));
  assert.equal(first.pages, (pdf.match(/\/Type\s*\/Page[^s]/g) ?? []).length, 'pages are the page objects in the PDF');
  assert.ok(first.pages >= 10, `a 4-chapter Course book has more than its front matter: ${first.pages}`);
  assert.equal(second.pages, first.pages);
  assert.ok(Buffer.from(first.bytes).equals(Buffer.from(second.bytes)), 'the same content gives the same file');
  assert.match(pdf, /\/Lang\s*\(en\)/);
  assert.match(pdf, /\/Direction\s*\/L2R/);
  assert.deepEqual(first.overflows, []);
});

test('real engine, AC4: the heading face is Avenir Next Heavy, every face used is embedded, the PDF is sRGB with bookmarks', { skip: absent }, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const pictures = new Map([[content.cover.image.asset, await picture({ r: 30, g: 120, b: 200 })]]);
  const { bytes } = await make(content as unknown as BookContent, 'screen', { costRef, pictures });
  const pdf = latin1(bytes);
  const faces = new Set([...pdf.matchAll(/\/FontName\s*\/[A-Z]{6}\+([A-Za-z-]+)/g)].map((m) => m[1]));
  assert.ok(faces.has('AvenirNext-Heavy'), [...faces].join(', '));
  assert.ok(faces.has('Charter-Roman'), [...faces].join(', '));
  const descriptors = [...pdf.matchAll(/\/Type\s*\/FontDescriptor[^>]*>/g)].map((m) => m[0]);
  assert.ok(descriptors.length >= 2);
  for (const d of descriptors) assert.match(d, /\/FontFile[23]?\s/, `a face is not embedded: ${d}`);
  assert.doesNotMatch(pdf, /\/DeviceCMYK/);
  const profiles = [...pdf.matchAll(/\/ICCBased\s+(\d+)\s+0\s+R/g)].map((m) => m[1]);
  const rgb = profiles.filter((n) => /\/N\s*3\b/.test(objectText(pdf, n)));
  assert.ok(rgb.length >= 1, 'colour is in an RGB ICC space');
  // The profile's description names it, in ASCII or (an ICC v4 mluc tag) in UTF-16BE.
  for (const n of rgb) {
    const icc = streamOf(bytes, n).toString('latin1');
    assert.ok(icc.includes('sRGB') || icc.includes('\0s\0R\0G\0B'), `ICC profile ${n} is sRGB`);
  }
  for (const n of profiles) assert.doesNotMatch(objectText(pdf, n), /\/N\s*4\b/, 'no CMYK profile on a screen PDF');
  assert.match(pdf, /\/Type\s*\/Outlines/);
  for (const chapter of content.body.chapters) assert.ok(pdf.includes(`/Title(${chapter.title})`) || pdf.includes('/Title<FEFF'), `bookmark for ${chapter.title}`);
});

test('real engine, AC4: every chapter title and section heading is set in Avenir Next Heavy at its size, not Bold', { skip: absent }, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const styles = compose(content as unknown as BookContent, 'screen').styles;
  const runs = textRuns((await make(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const headings: [string, number][] = content.body.chapters.flatMap((chapter: Json, i: number) => [
    [chapter.title, styles.chapterTitle.sizePt] as [string, number],
    ...chapter.sections.map((section: Json, j: number) => [`${i + 1}.${j + 1} ${section.heading}`, styles.sectionHeading.sizePt] as [string, number]),
  ]);
  for (const [text, size] of headings) {
    const set = runs.filter((r) => r.text === text && r.size === size);
    assert.equal(set.length, 1, `"${text}" is shown once at ${size} pt; found ${JSON.stringify(runs.filter((r) => r.text.includes(text)))}`);
    assert.equal(set[0].face, 'AvenirNext-Heavy', `"${text}" at ${size} pt`);
  }
});

test('real engine: a picture given is drawn as an image, and a book without pictures draws none', { skip: absent }, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const images = (bytes: Uint8Array) => (latin1(bytes).match(/\/Subtype\s*\/Image\b/g) ?? []).length;
  const cover = await picture({ r: 30, g: 120, b: 200 });
  const opener = await picture({ r: 200, g: 120, b: 30 });
  const asset = content.body.chapters[0].openerImage.asset;
  assert.equal(images((await make(content as unknown as BookContent, 'screen', { costRef })).bytes), 0);
  assert.equal(images((await make(content as unknown as BookContent, 'screen', { costRef, pictures: new Map([[content.cover.image.asset, cover]]) })).bytes), 1);
  const both = (await make(content as unknown as BookContent, 'screen', { costRef, pictures: new Map([[content.cover.image.asset, cover], [asset, opener]]) })).bytes;
  assert.equal(images(both), 2);
});

test('real engine: a quiz question is on the page of its options, and a table row is never on a page without its header', { skip: absent }, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const runs = textRuns((await make(content as unknown as BookContent, 'screen', { costRef })).bytes);
  /** The index of the first run at or after `from` that shows `text`. */
  const next = (text: string, from: number) => {
    const at = runs.findIndex((r, i) => i >= from && r.text === text);
    assert.ok(at >= 0, `"${text}" is shown after run ${from}`);
    return at;
  };
  let at = 0;
  for (const chapter of content.body.chapters) {
    for (const [n, mcq] of (chapter.extras.mcqs ?? []).entries()) {
      at = next(`${n + 1}. ${mcq.question}`, at);
      const question = runs[at];
      for (const option of mcq.options) assert.equal(runs[next(option, at)].page, question.page, `"${mcq.question}" and its option "${option}"`);
    }
  }
  at = 0;
  const tables = content.body.chapters.flatMap((c: Json) => (c.extras.worksheet?.items ?? []).filter((item: Json) => item.kind === 'table'));
  assert.ok(tables.length > 0);
  for (const table of tables) {
    at = next(table.columns[0], at);
    for (const row of table.rows) {
      at = next(row[0], at);
      const header = runs.slice(0, at).findLast((r) => r.text === table.columns[0])!;
      assert.equal(header.page, runs[at].page, `the row "${row[0]}" has its header "${table.columns[0]}" on its page`);
    }
  }
});

test('real engine, AC1: a back cover text taller than its fixed box is reported as an overflow', { skip: absent }, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  content.backCover.description = Array.from({ length: 30 }, () => content.backCover.description[0]);
  const { overflows } = await make(content as unknown as BookContent, 'screen', { costRef });
  assert.equal(overflows.length, 1, JSON.stringify(overflows));
  assert.deepEqual(overflows[0].partRef, { kind: 'back-cover' });
  assert.ok(overflows[0].neededPt > overflows[0].boxPt, JSON.stringify(overflows[0]));
});
