// p6-f03-05-render-screen-pdf, written first. `render` makes a Course book's screen PDF with the pinned engine run as a child
// process, counts its pages from the PDF and lists the fixed boxes that overflow (ADR 0003 Decisions 1-3, 5, 6, 8).
// Most tests run a stand-in engine, passed to the start-up check through its expected-sha256 argument (AC5). The tests at the
// end need the real engine and the theme's fonts, the owner's one-time step (milestones §A): they run only when
// RENDER_TYPST_PATH and RENDER_FONT_DIR name them, and are skipped otherwise, saying why.
import { after, afterEach, test, type TestOptions } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import sharp from 'sharp';
import * as render from '../src/modules/render/index.ts';
import { checkEngine, createRender, settingsFromEnv, type Engine } from '../src/modules/render/index.ts';
import { compose, type TextStyle } from '../src/modules/layout/index.ts';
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
const removeMade = () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
};
after(removeMade);

/**
 * Each test has a time bound, so a regression that leaves a render waiting fails here, naming its test, instead of holding
 * `npm test` for ever (p6-f03-05-render-screen-pdf.m1-gathered AC3). A stand-in that hangs ends only when the code under test
 * stops it; if that code is broken, the bound ends the test, and `afterEach` then kills the stand-ins the test left running.
 * The bound decides no outcome: the slowest stand-in test here takes about 3 s, and 7 s with three copies of this file running
 * at once.
 */
const BOUND_MS = 60_000;
/** The slowest real-engine test takes about 17 s, and 20 s with three copies running; this bound is below the render's 300 s. */
const REAL_BOUND_MS = 180_000;
/** Given to each stand-in test, so it has a bound; `test` is node's own, so a failing test's location is its own line. */
const bounded: TestOptions = { timeout: BOUND_MS };

/** A PDF of `pages` empty pages, as plain as a PDF gets. */
function plainPdf(pages: number): string {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = [`<</Type/Catalog/Pages 2 0 R/Lang(en)>>`, `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`];
  for (let i = 0; i < pages; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>');
  return `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<</Root 1 0 R>>\n%%EOF\n`;
}

type Call = { args: string[]; cwd: string; pid: number; files: string };
type StandIn = { path: string; sha256: string; configure(config: Json): void; calls(): Call[]; ready(command: string): Promise<number> };

/** Each stand-in's folder: a stand-in writes its pid to `pids/` there before anything else, so a test's leftovers can be found. */
const standIns: { dir: string; path: string }[] = [];
/**
 * Kills stand-ins still running: only a pid a stand-in wrote, and only while that pid is still the stand-in's own process (its
 * command line names the stand-in's script), so no other process is ever signalled.
 */
function killStandIns(list: { dir: string; path: string }[]) {
  for (const { dir, path } of list) {
    for (const pid of readdirSync(join(dir, 'pids')).map(Number)) {
      let command = '';
      try {
        command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
      } catch {
        continue; // ended already
      }
      if (command.includes(path)) process.kill(pid, 'SIGKILL');
    }
  }
}
/** The stand-ins a test left running are killed when it ends, passed, failed or out of time. */
afterEach(() => killStandIns(standIns.splice(0)));
/**
 * A run killed from outside ends this file's process too: if the test runner that started it is gone, it kills its stand-ins, removes its
 * temporary folders and exits, rather than wait for a test's bound. A stand-in whose own parent is gone ends itself (`makeStandIn`).
 */
const runner = process.ppid;
setInterval(() => {
  if (process.ppid === runner) return;
  killStandIns(standIns);
  removeMade(); // process.exit skips `after`, so a killed run removes its folders here
  process.exit(1);
}, 200).unref();
/** A run stopped with SIGTERM or SIGINT (the runner passes them on) cleans up the same way. */
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    killStandIns(standIns);
    removeMade();
    process.exit(1);
  });
}

/**
 * A stand-in for the engine: a script that copies the folder it runs in for the test to read, then for `compile` writes the PDF
 * its config says (a plain PDF of `pages` pages by default) to its last argument, and for `eval` prints the config's overflow marks.
 * Nothing in it waits on wall time. Its record of a call appears whole or not at all (built aside, then renamed into place), and
 * only then does it write `ready-<command>`. A command its config lists in `hang` then waits for a signal: by default SIGTERM
 * ends it; `onTerm: 'ignore'` ignores SIGTERM, so only SIGKILL ends it; `onTerm: 'exit0'` answers as if it had finished and exits 0.
 */
function makeStandIn(): StandIn {
  const dir = tempDir('render-standin-');
  mkdirSync(join(dir, 'calls'));
  mkdirSync(join(dir, 'pids'));
  const path = join(dir, 'engine');
  standIns.push({ dir, path });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ pages: 3 }));
  writeFileSync(
    path,
    `#!${process.execPath}
const fs = require('fs'), path = require('path');
const dir = ${JSON.stringify(dir)};
fs.writeFileSync(path.join(dir, 'pids', String(process.pid)), '');
const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
if (config.onTerm === 'ignore') process.on('SIGTERM', () => {});
const args = process.argv.slice(2);
const calls = path.join(dir, 'calls');
const aside = path.join(calls, '.partial-' + process.pid);
fs.mkdirSync(aside);
fs.cpSync(process.cwd(), path.join(aside, 'files'), { recursive: true });
fs.writeFileSync(path.join(aside, 'call.json'), JSON.stringify({ args, cwd: process.cwd(), pid: process.pid }));
fs.renameSync(aside, path.join(calls, String(fs.readdirSync(calls).filter((n) => !n.startsWith('.')).length).padStart(3, '0')));
const plainPdf = ${plainPdf.toString()};
const answer = () => {
  if (config.exitCode) { process.stderr.write(config.stderr || 'error: the stand-in failed'); process.exit(config.exitCode); }
  if (config.warning) process.stderr.write(config.warning);
  if (args[0] === 'compile') fs.writeFileSync(path.resolve(args[args.length - 1]), config.pdf ?? plainPdf(config.pages));
  else if (args[0] === 'eval') process.stdout.write(config.evalOutput ?? JSON.stringify(config.overflows ?? []));
  else { process.stderr.write('unknown command ' + args[0]); process.exit(2); }
};
if ((config.hang || []).includes(args[0])) {
  if (config.onTerm === 'exit0') process.on('SIGTERM', () => { answer(); process.exit(0); });
  fs.writeFileSync(path.join(dir, 'ready-' + args[0]), String(process.pid));
  // Waits for a signal; a stand-in whose test run has died (its parent is gone) ends itself, so none is ever left behind.
  const parent = process.ppid;
  setInterval(() => { if (process.ppid !== parent) process.exit(1); }, 100);
} else {
  answer();
  fs.writeFileSync(path.join(dir, 'ready-' + args[0]), String(process.pid));
}
`,
  );
  chmodSync(path, 0o755);
  return {
    path,
    sha256: sha256(path),
    configure: (config) => writeFileSync(join(dir, 'config.json'), JSON.stringify(config)),
    calls: () =>
      readdirSync(join(dir, 'calls'))
        .filter((n) => !n.startsWith('.'))
        .sort()
        .map((n) => ({ ...JSON.parse(readFileSync(join(dir, 'calls', n, 'call.json'), 'utf8')), files: join(dir, 'calls', n, 'files') })),
    ready: async (command) => {
      const file = join(dir, `ready-${command}`);
      // Polls for the file; the bound only turns a stand-in that never starts into a failure, it decides no outcome. It is
      // shorter than the test's own bound, so the poll has ended by the time that bound ends the test.
      for (let i = 0; i < 4_000 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(existsSync(file), `the stand-in never got ready for ${command}`);
      return Number(readFileSync(file, 'utf8'));
    },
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

test('AC1: render returns the PDF the engine made, its page count read from that PDF, and its overflows', bounded, async () => {
  const overflows = [{ partRef: { kind: 'back-cover' }, neededPt: 512.5, boxPt: 480 }];
  const { standIn, make } = await setUp({ pages: 7, overflows });
  const result = await make(english(), 'screen', { costRef });
  assert.equal(new TextDecoder('latin1').decode(result.bytes), plainPdf(7));
  assert.equal(result.pages, 7, 'the page count is read from the PDF made');
  assert.deepEqual(result.overflows, overflows);
  assert.deepEqual(Object.keys(result).sort(), ['bytes', 'overflows', 'pages']);
  assert.equal(compiles(standIn).length, 1);
});

test('AC1: no overflow mark gives an empty list', bounded, async () => {
  const { make } = await setUp({ pages: 2 });
  assert.deepEqual((await make(english(), 'screen', { costRef })).overflows, []);
});

test('AC1: a file with no readable page count, an engine failure or a malformed overflow mark fails the render, saying which', bounded, async () => {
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

test('AC1: no engine string crosses render/index.ts, and it exports only the port and its start-up check', bounded, () => {
  const index = readFileSync(join(renderDir, 'index.ts'), 'utf8');
  assert.doesNotMatch(index, /typst|\.typ\b/i);
  assert.deepEqual(Object.keys(render).sort(), ['checkEngine', 'createRender', 'settingsFromEnv']);
});

test('AC2: the engine runs as a child process, with only the theme font folder for fonts', bounded, async () => {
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

test('AC2: render refuses to run inside a db.tx, before it starts the engine', bounded, async () => {
  const { standIn, make, recorded } = await setUp({ pages: 2 }, { inTx: () => true });
  await assert.rejects(make(english(), 'screen', { costRef }), /db\.tx/);
  assert.equal(standIn.calls().length, 0);
  assert.equal(recorded.length, 0);
});

test('AC2: the same content rendered twice gives the engine the same source and the same page count', bounded, async () => {
  const { standIn, make } = await setUp({ pages: 5 });
  const first = await make(english(), 'screen', { costRef });
  const second = await make(english(), 'screen', { costRef });
  assert.equal(first.pages, second.pages);
  const [a, b] = compiles(standIn);
  const files = (call: Call) => readdirSync(call.files, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(call.files.length)).sort();
  assert.deepEqual(files(a), files(b));
  for (const f of files(a)) assert.ok(readFileSync(join(a.files, f)).equals(readFileSync(join(b.files, f))), `${f} differs between two renders of the same content`);
});

test('AC3: the first rule of the document sets the book language before any content, read from the book', bounded, async () => {
  // A Hindi book is p6-f03-05a's (D); here it only shows the language is the book's, so its font files are empty stand-ins too.
  const fonts = ['Charter.ttc', 'Avenir Next.ttc', 'Devanagari Sangam MN.ttc', 'Kohinoor.ttc'];
  for (const lang of ['en', 'hi'] as const) {
    const { standIn, make } = await setUp({ pages: 3 }, { fonts });
    await make(sampleContent(lang) as unknown as BookContent, 'screen', { costRef });
    const lines = mainSource(compiles(standIn)[0]).split('\n').filter((l) => l.trim() !== '' && !l.trim().startsWith('//'));
    assert.equal(lines[0], `#set text(lang: "${lang}")`, lang);
  }
});

test('AC3: the binding side follows the book direction, never auto', bounded, async () => {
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

test('AC3: no module file writes the language as English', bounded, () => {
  for (const entry of readdirSync(renderDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    assert.doesNotMatch(text, /lang:\s*"en"|lang:\s*'en'/, entry.name);
  }
});

test('the pictures given reach the engine byte for byte', bounded, async () => {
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

test('a picture that is not an image file fails the render, naming its asset', bounded, async () => {
  const content = sampleContent('en');
  const { standIn, make } = await setUp();
  const pictures = new Map([[content.cover.image.asset, new TextEncoder().encode('not a picture')]]);
  await assert.rejects(make(content as unknown as BookContent, 'screen', { costRef, pictures }), (e: Error) => e.message.includes(content.cover.image.asset));
  assert.equal(standIn.calls().length, 0);
});

test('AC5: a platform with no pinned sha256 is refused, saying so', bounded, async () => {
  const standIn = makeStandIn();
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, null), (e: Error) => /No sha256 is pinned/.test(e.message) && e.message.includes(standIn.path));
});

test('AC5: settings name the engine binary and the font folder, and nothing else', bounded, () => {
  assert.deepEqual(settingsFromEnv({ RENDER_TYPST_PATH: '/opt/typst/typst', RENDER_FONT_DIR: '/opt/fonts', RENDER_TYPST_SHA256: 'f'.repeat(64) }), {
    binaryPath: '/opt/typst/typst',
    fontDir: '/opt/fonts',
  });
  assert.deepEqual(settingsFromEnv({}), { binaryPath: undefined, fontDir: undefined });
});

test('AC5: the default expected sha256 is the one pinned for this platform, and no setting changes it', bounded, async () => {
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

test('AC5: a binary that is not the pinned one is refused, naming the hash expected', bounded, async () => {
  const standIn = makeStandIn();
  const expected = 'b'.repeat(64);
  await assert.rejects(checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, expected), (e: Error) => e.message.includes(expected) && e.message.includes(standIn.path));
});

test('AC5: a missing binary, or none named, stops start-up naming the path looked at and the version wanted', bounded, async () => {
  const missing = join(tempDir('render-none-'), 'typst');
  await assert.rejects(checkEngine({ binaryPath: missing, fontDir: fontFolder() }, 'a'.repeat(64)), (e: Error) => e.message.includes(missing) && e.message.includes('0.15.1'));
  await assert.rejects(checkEngine({ binaryPath: undefined, fontDir: fontFolder() }, 'a'.repeat(64)), (e: Error) => e.message.includes('RENDER_TYPST_PATH') && e.message.includes('0.15.1'));
});

test('AC5: a missing font file of the course theme stops start-up, naming each file and where it was looked for', bounded, async () => {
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

test('AC5: a missing binary and missing fonts are named together, so one start-up shows all of it', bounded, async () => {
  const missing = join(tempDir('render-none-'), 'typst');
  const empty = fontFolder([]);
  await assert.rejects(checkEngine({ binaryPath: missing, fontDir: empty }, 'a'.repeat(64)), (e: Error) => e.message.includes(missing) && e.message.includes(join(empty, 'Charter.ttc')));
});

test('AC5: a book whose fonts are not in the folder is refused before the engine runs, naming each file', bounded, async () => {
  const { standIn, fontDir, make } = await setUp();
  await assert.rejects(make(sampleContent('hi') as unknown as BookContent, 'screen', { costRef }), (e: Error) => e.message.includes(fontDir) && /Kohinoor\.ttc/.test(e.message));
  assert.equal(standIn.calls().length, 0);
});

test('AC5: only an engine the start-up check passed can render', bounded, () => {
  const forged = { binaryPath: '/bin/sh', fontDir: '/tmp' } as unknown as Engine;
  assert.throws(() => createRender({ engine: forged, inTx: () => false }), /check/);
});

test('AC5: each render is recorded by metering against its costRef, at the injected time; a failed render records nothing', bounded, async () => {
  const { make, recorded, at } = await setUp({ pages: 4 });
  await make(english(), 'screen', { costRef });
  assert.deepEqual(recorded, [{ ref: costRef, kind: 'render', units: { format: 'screen', pages: 4 }, costMinor: 0, at }]);
  const failing = await setUp({ exitCode: 1 });
  await assert.rejects(failing.make(english(), 'screen', { costRef }));
  assert.equal(failing.recorded.length, 0);
});

/** A time limit the test passes by hand: `timeLimit` is what `createRender` is given, `pass()` makes the limit pass now. */
function handLimit() {
  const controller = new AbortController();
  const asked: number[] = [];
  return { asked, pass: () => controller.abort(), timeLimit: (ms: number) => (asked.push(ms), controller.signal) };
}

async function limited(config: Json, options: { timeoutMs?: number; timeLimit?: (ms: number) => AbortSignal } = {}) {
  const standIn = makeStandIn();
  standIn.configure(config);
  const engine = await checkEngine({ binaryPath: standIn.path, fontDir: fontFolder() }, standIn.sha256);
  const recorded: unknown[] = [];
  const make = createRender({ engine, inTx: () => false, record: async (...args) => void recorded.push(args), ...options });
  const outcome = make(english(), 'screen', { costRef }).then(() => null, (e: Error) => e);
  return { standIn, outcome, recorded };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('an engine that runs past the time limit is stopped and the render fails, recording nothing', bounded, async () => {
  // The default limit, AbortSignal.timeout: the engine hangs, so the limit passes whenever the stand-in has got to.
  const { outcome, recorded } = await limited({ pages: 1, hang: ['compile'] }, { timeoutMs: 300 });
  assert.match(String((await outcome)?.message), /time limit of 300 ms/);
  assert.equal(recorded.length, 0);
});

test('the time limit is for the whole render, not for each engine run (ADR 0002: no step over 300 s)', bounded, async () => {
  // One limit is asked for per render, with the render's timeoutMs, and it still holds once compile is done: passed while eval
  // runs, it stops eval. The timeoutMs is far longer than the test's bound, so only the render's own limit can stop eval in
  // time: an eval run given a new limit of its own instead (mutant a5) is still running when the bound ends the test.
  const limit = handLimit();
  const timeoutMs = 3_600_000;
  const { standIn, outcome, recorded } = await limited({ pages: 1, hang: ['eval'] }, { timeoutMs, timeLimit: limit.timeLimit });
  await standIn.ready('eval');
  limit.pass();
  assert.match(String((await outcome)?.message), new RegExp(`Typst eval was stopped: the render passed its time limit of ${timeoutMs} ms`));
  assert.deepEqual(standIn.calls().map((c) => c.args[0]), ['compile', 'eval']);
  assert.deepEqual(limit.asked, [timeoutMs]);
  assert.equal(recorded.length, 0);
});

test('the default time limit is 300 s, asked for once per render', bounded, async () => {
  const limit = handLimit();
  const { outcome } = await limited({ pages: 1 }, { timeLimit: limit.timeLimit });
  assert.equal(await outcome, null);
  assert.deepEqual(limit.asked, [300_000]);
});

test('an engine that ignores SIGTERM is killed after a short grace', bounded, async () => {
  const limit = handLimit();
  const { standIn, outcome } = await limited({ pages: 1, hang: ['compile'], onTerm: 'ignore' }, { timeLimit: limit.timeLimit });
  const pid = await standIn.ready('compile');
  limit.pass();
  assert.match(String((await outcome)?.message), /time limit/);
  assert.equal(alive(pid), false, 'the engine was killed');
});

test('a stopped engine that exits 0 after SIGTERM is no success: the render fails on the time limit and records nothing', bounded, async () => {
  // On SIGTERM the stand-in prints its overflow marks and exits 0, as a finished eval would.
  const limit = handLimit();
  const { standIn, outcome, recorded } = await limited({ pages: 1, hang: ['eval'], onTerm: 'exit0' }, { timeLimit: limit.timeLimit });
  await standIn.ready('eval');
  limit.pass();
  assert.match(String((await outcome)?.message), /Typst eval was stopped/);
  assert.equal(recorded.length, 0);
});

test('a limit already passed starts no engine', bounded, async () => {
  const limit = handLimit();
  limit.pass();
  const { standIn, outcome } = await limited({ pages: 1 }, { timeLimit: limit.timeLimit });
  assert.match(String((await outcome)?.message), /time limit/);
  assert.equal(standIn.calls().length, 0);
});

test('the work folder is removed after every render: made, failed or stopped', bounded, async () => {
  const cases: Json[] = [{ pages: 2 }, { exitCode: 1 }, { pages: 2, evalOutput: 'not json' }];
  for (const config of cases) {
    const { standIn, make } = await setUp(config);
    await make(english(), 'screen', { costRef }).catch(() => null);
    const calls = standIn.calls();
    assert.ok(calls.length >= 1);
    for (const call of calls) assert.equal(existsSync(call.cwd), false, `${JSON.stringify(config)}: ${call.cwd} is left behind`);
  }
  const limit = handLimit();
  const stopped = await limited({ pages: 1, hang: ['compile'] }, { timeLimit: limit.timeLimit });
  await stopped.standIn.ready('compile');
  limit.pass();
  assert.match(String((await stopped.outcome)?.message), /time limit/);
  const [call] = stopped.standIn.calls();
  assert.equal(existsSync(call.cwd), false, `stopped: ${call.cwd} is left behind`);
});

test('relative settings are made absolute once, so the engine is run and given its fonts by the paths the check looked at', bounded, async () => {
  const standIn = makeStandIn();
  const fontDir = fontFolder();
  const settings = settingsFromEnv({ RENDER_TYPST_PATH: relative(process.cwd(), standIn.path), RENDER_FONT_DIR: relative(process.cwd(), fontDir) });
  assert.deepEqual(settings, { binaryPath: standIn.path, fontDir });
  const make = createRender({ engine: await checkEngine(settings, standIn.sha256), inTx: () => false, record: async () => {} });
  assert.equal((await make(english(), 'screen', { costRef })).pages, 3);
  for (const call of standIn.calls()) assert.equal(call.args[call.args.indexOf('--font-path') + 1], fontDir);
});

// ---- The real engine: Typst 0.15.1 and the theme's fonts, the owner's one-time step (milestones §A) ----

const realSettings = settingsFromEnv(process.env);
const absent =
  realSettings.binaryPath && realSettings.fontDir && existsSync(realSettings.binaryPath)
    ? false
    : 'needs the real Typst 0.15.1 and the course theme fonts (milestones §A, the owner\'s setup): set RENDER_TYPST_PATH and RENDER_FONT_DIR';
/** A real-engine test: skipped, saying why, with no engine; bounded by REAL_BOUND_MS. */
const onRealEngine: TestOptions = { skip: absent, timeout: REAL_BOUND_MS };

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
 * What each page of the PDF draws, in page and stream order. A run is a line of text: its page (1-based), the face it is set in,
 * its size, its text read through the font's ToUnicode map, and where its baseline starts, in mm from the page's left and bottom
 * edges. A shape is a painted path or an image: its colour (#rrggbb; images have none), whether it is filled, stroked with a dash,
 * or an image, and its box in mm. A run also has the clip it is drawn in, the box of the clipping paths around it (§8.5.4), or
 * null. Enough of PDF 1.7 §8.4-8.5, §8.9, §9.4 and §9.10 for the engine's output: literal strings of 2-byte glyph ids, colours as
 * three components, transforms by `cm`, clipping paths as boxes.
 */
/** The tokens of a content stream (PDF 1.7 §7.2, §7.3): a literal string may hold balanced parentheses unescaped. */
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
        else if (content.startsWith('>>', j) && --depth === 0) { j++; break; }
        else if (content.startsWith('>>', j)) j++;
      }
      yield content.slice(i, j + 1);
      i = j + 1;
    } else {
      simple.lastIndex = i;
      const m = simple.exec(content);
      assert.ok(m, `an unreadable content stream at ${i}: ${JSON.stringify(content.slice(i, i + 20))}`);
      if (!/^\s|^%/.test(m[0])) yield m[0];
      i = simple.lastIndex;
    }
  }
}
type Clip = { left: number; right: number; bottom: number; top: number };
type TextRun = { page: number; face: string; size: number; text: string; x: number; y: number; clip: Clip | null };
type Shape = { page: number; kind: 'fill' | 'stroke' | 'image'; colour: string | null; dashed: boolean; left: number; right: number; bottom: number; top: number };
const PT = 72 / 25.4;
/** The object number of each page of the PDF, in page order: the catalog's page tree's kids. */
function pageObjects(pdf: string): string[] {
  const catalog = objectText(pdf, [...pdf.slice(0, pdf.search(/\/Type\s*\/Catalog/)).matchAll(/(\d+) 0 obj/g)].at(-1)![1]);
  const pages = /\/Pages\s+(\d+)\s+0\s+R/.exec(catalog)![1];
  return [...objectText(pdf, pages).match(/\/Kids\s*\[([^\]]*)\]/)![1].matchAll(/(\d+)\s+0\s+R/g)].map((m) => m[1]);
}
function pageMarks(bytes: Uint8Array): { runs: TextRun[]; shapes: Shape[] } {
  const pdf = latin1(bytes);
  const ref = (text: string, key: string) => new RegExp(`/${key}\\s+(\\d+)\\s+0\\s+R`).exec(text)?.[1];
  const kids = pageObjects(pdf);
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
  const hex = (c: number[]) => (c.length === 3 ? '#' + c.map((v) => Math.round(v * 255).toString(16).padStart(2, '0').toUpperCase()).join('') : null);
  const runs: TextRun[] = [];
  const shapes: Shape[] = [];
  kids.forEach((kid, k) => {
    const page = objectText(pdf, kid);
    const fonts = Object.fromEntries([...objectText(pdf, ref(page, 'Resources')!).match(/\/Font\s*<<([^>]*)>>/)?.[1].matchAll(/\/(\w+)\s+(\d+)\s+0\s+R/g) ?? []].map((m) => [m[1], m[2]]));
    const content = streamOf(bytes, ref(page, 'Contents')!).toString('latin1');
    type State = { ctm: M; fill: number[]; stroke: number[]; dashed: boolean; clip: Clip | null };
    let state: State = { ctm: [1, 0, 0, 1, 0, 0], fill: [0, 0, 0], stroke: [0, 0, 0], dashed: false, clip: null };
    // A W or W* makes the current path a clip once the path is ended (§8.5.4): the clip is then the box it shares with the old one.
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
    const num = (i: number) => Number(args[args.length - i]);
    const box = (pts: number[][], kind: Shape['kind'], colour: string | null) => {
      const xs = pts.map((p) => p[0] / PT), ys = pts.map((p) => p[1] / PT);
      shapes.push({ page: k + 1, kind, colour, dashed: state.dashed, left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) });
    };
    for (const t of tokens(content)) {
      if (!/^[A-Za-z'"*]/.test(t)) { args.push(t); continue; }
      if (t === 'q') saved.push({ ...state });
      else if (t === 'Q') state = saved.pop()!;
      else if (t === 'cm') state.ctm = times(args.slice(-6).map(Number), state.ctm);
      else if (t === 'scn' || t === 'sc' || t === 'rg') state.fill = args.filter((a) => /^[+-.\d]/.test(a)).map(Number);
      else if (t === 'SCN' || t === 'SC' || t === 'RG') state.stroke = args.filter((a) => /^[+-.\d]/.test(a)).map(Number);
      else if (t === 'd') state.dashed = args.indexOf(']') - args.indexOf('[') > 1;
      else if (t === 'm' || t === 'l') points.push(apply(state.ctm, num(2), num(1)));
      else if (t === 'c') for (const i of [6, 4, 2]) points.push(apply(state.ctm, num(i), num(i - 1)));
      else if (t === 'v' || t === 'y') for (const i of [4, 2]) points.push(apply(state.ctm, num(i), num(i - 1)));
      else if (t === 're') { const [x, y, w, h] = [num(4), num(3), num(2), num(1)]; points.push(apply(state.ctm, x, y), apply(state.ctm, x + w, y + h)); }
      else if (t === 'W' || t === 'W*') clipping = true;
      else if (/^(f\*?|F|b\*?|B\*?)$/.test(t)) { if (points.length) box(points, 'fill', hex(state.fill)); clipTo(points); points = []; }
      else if (t === 'S' || t === 's') { if (points.length) box(points, 'stroke', hex(state.stroke)); clipTo(points); points = []; }
      else if (t === 'n') { clipTo(points); points = []; }
      else if (t === 'Do') box([apply(state.ctm, 0, 0), apply(state.ctm, 1, 1)], 'image', null);
      else if (t === 'BT') tm = [1, 0, 0, 1, 0, 0];
      else if (t === 'Tf') font = { ref: fonts[args[args.length - 2].slice(1)], size: num(1) };
      else if (t === 'Tm') tm = args.slice(-6).map(Number);
      else if (t === 'TJ' || t === 'Tj') {
        const map = mapOf(font.ref);
        const ids = args.filter((a) => a.startsWith('(')).flatMap((a) => unescape(a.slice(1, -1)));
        let text = '';
        for (let i = 0; i + 1 < ids.length; i += 2) text += map.get(ids[i] * 256 + ids[i + 1]) ?? '\uFFFD';
        const face = /\/BaseFont\s*\/(?:[A-Z]{6}\+)?([\w-]+)/.exec(objectText(pdf, font.ref))![1];
        const [x, y] = apply(times(tm, state.ctm), 0, 0);
        runs.push({ page: k + 1, face, size: font.size, text: text.replace(/\s+/g, ' ').trim(), x: x / PT, y: y / PT, clip: state.clip });
      }
      args = [];
    }
  });
  return { runs, shapes };
}
const textRuns = (bytes: Uint8Array): TextRun[] => pageMarks(bytes).runs;
/** The first run at or after index `from` that shows `text`, or its first line when it wraps. */
function firstLine(runs: TextRun[], text: string, from = 0): number {
  const at = runs.findIndex((r, i) => i >= from && r.text !== '' && (r.text === text || text.startsWith(r.text + ' ')));
  assert.ok(at >= 0, `"${text}" is shown after run ${from}`);
  return at;
}

test('real engine, AC1-AC3: an English Course book renders; its pages are the PDF\'s, twice the same; /Lang and direction from the book', onRealEngine, async () => {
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

test('real engine, AC4: the heading face is Avenir Next Heavy, every face used is embedded, the PDF is sRGB with bookmarks', onRealEngine, async () => {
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

test('real engine, AC4: every chapter title and section heading is set in Avenir Next Heavy at its size, not Bold', onRealEngine, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const styles = compose(content as unknown as BookContent, 'screen').styles;
  const runs = textRuns((await make(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const headings: [string, number, string | null][] = content.body.chapters.flatMap((chapter: Json, i: number) => [
    [chapter.title, styles.chapterTitle.sizePt, null] as [string, number, null],
    ...chapter.sections.map((section: Json, j: number) => [section.heading, styles.sectionHeading.sizePt, `${i + 1}.${j + 1}`] as [string, number, string]),
  ]);
  for (const [text, size, number] of headings) {
    const set = runs.filter((r) => r.text === text && r.size === size);
    assert.equal(set.length, 1, `"${text}" is shown once at ${size} pt; found ${JSON.stringify(runs.filter((r) => r.text.includes(text)))}`);
    assert.equal(set[0].face, 'AvenirNext-Heavy', `"${text}" at ${size} pt`);
    if (number === null) continue;
    // The section's number is set in its chip, on the heading's line, before it, in the same face and size.
    const chip = runs.filter((r) => r.text === number && r.size === size && r.page === set[0].page && Math.abs(r.y - set[0].y) < 0.5 && r.x < set[0].x);
    assert.equal(chip.length, 1, `"${number}" is shown before "${text}"`);
    assert.equal(chip[0].face, 'AvenirNext-Heavy', `"${number}" at ${size} pt`);
  }
});

test('real engine: a picture given is drawn as an image, and a book without pictures draws none', onRealEngine, async () => {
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

test('real engine: a quiz question is on the page of its options, and a table row is never on a page without its header', onRealEngine, async () => {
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
    // The question's number hangs in a column of its own, a run of its own (p6-f03-05b.m1 AC6).
    for (const mcq of chapter.extras.mcqs ?? []) {
      at = next(mcq.question, at);
      const question = runs[at];
      for (const option of mcq.options) assert.equal(runs[firstLine(runs, option, at)].page, question.page, `"${mcq.question}" and its option "${option}"`);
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

/**
 * A book of 12 chapters, each the sample's first, with 1 to 12 tips: what follows the tips lands at a different place on its page
 * in each chapter, so a table or a heading near a page's foot occurs somewhere in the book. Each table's rows are named by chapter.
 */
function sweepBook(): Json {
  const content = sampleContent('en');
  const first = content.body.chapters[0];
  content.body.chapters = Array.from({ length: 12 }, (_, i) => {
    const chapter = structuredClone(first);
    chapter.title = `${first.title} ${i + 1}`;
    chapter.extras.tips = Array.from({ length: i + 1 }, (_, k) => first.extras.tips[k % first.extras.tips.length]);
    for (const item of chapter.extras.worksheet.items) if (item.kind === 'table') item.rows = item.rows.map((row: string[]) => [`${i + 1}-${row[0]}`, ...row.slice(1)]);
    return chapter;
  });
  return content;
}

test('real engine: a table that fits on a page is never split, and an extras heading is never the last thing on its page', onRealEngine, async () => {
  const make = await realRender();
  const content = sweepBook();
  const input = compose(content as unknown as BookContent, 'screen');
  const runs = textRuns((await make(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const pageOf = (text: string) => {
    const found = runs.filter((r) => r.text === text);
    assert.equal(found.length, 1, `"${text}" is shown once`);
    return found[0].page;
  };
  for (const chapter of content.body.chapters) {
    for (const table of chapter.extras.worksheet.items.filter((item: Json) => item.kind === 'table')) {
      const pages = new Set(table.rows.map((row: string[]) => pageOf(row[0])));
      assert.equal(pages.size, 1, `the rows of "${chapter.title}"'s table are on one page, not ${[...pages].join(', ')}`);
    }
  }
  // A running head, a folio and a caption are 9 pt: the text that follows a heading is the next run of another size.
  const small = input.styles.runningHead.sizePt;
  const headings = new Set(input.parts.flatMap((part) => (part.kind === 'chapter' ? part.extras.map((e) => e.heading.text) : [])));
  const body = runs.filter((r) => r.size !== small);
  let seen = 0;
  body.forEach((run, i) => {
    // A worksheet's heading carries its title after it.
    if (![...headings].some((h) => run.text.startsWith(h)) || run.size !== input.styles.extrasHeading.sizePt) return;
    seen++;
    assert.equal(body[i + 1]?.page, run.page, `the heading "${run.text}" on page ${run.page} is followed on its page`);
  });
  assert.equal(seen, 12 * headings.size);
});

test('real engine: a table longer than a page repeats its header on every page it runs onto', onRealEngine, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  const table = content.body.chapters[0].extras.worksheet.items.find((item: Json) => item.kind === 'table');
  table.rows = Array.from({ length: 70 }, (_, i) => [`Row ${i + 1}`, ...table.columns.slice(1).map(() => '')]);
  const runs = textRuns((await make(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const pages = new Set(table.rows.map((row: string[]) => runs.find((r) => r.text === row[0])!.page));
  assert.ok(pages.size >= 2, `70 rows run onto more than one page: ${[...pages].join(', ')}`);
  for (const page of pages) assert.ok(runs.some((r) => r.page === page && r.text === table.columns[0]), `page ${page} holds the header "${table.columns[0]}"`);
});

test('real engine, AC1: a back cover text taller than its fixed box is reported as an overflow', onRealEngine, async () => {
  const make = await realRender();
  const content = sampleContent('en');
  content.backCover.description = Array.from({ length: 30 }, () => content.backCover.description[0]);
  const { overflows } = await make(content as unknown as BookContent, 'screen', { costRef });
  assert.equal(overflows.length, 1, JSON.stringify(overflows));
  assert.deepEqual(overflows[0].partRef, { kind: 'back-cover' });
  assert.ok(overflows[0].neededPt > overflows[0].boxPt, JSON.stringify(overflows[0]));
});

test('real engine (p6-f03-05-render-screen-pdf.m1-gathered AC2): a back cover text taller than its fixed box is clipped, so nothing is drawn below the box', onRealEngine, async () => {
  const content = sampleContent('en');
  content.backCover.description = Array.from({ length: 30 }, () => content.backCover.description[0]);
  const input = compose(content as unknown as BookContent, 'screen');
  const made = await (await realRender())(content as unknown as BookContent, 'screen', { costRef });
  assert.equal(made.overflows.length, 1, 'the text is taller than its box');
  // The box is the back cover page inside the theme's s7 all round, so its bottom edge is s7 above the page's; the back cover is
  // the last page.
  const edge = input.spacingMm.steps[6];
  const runs = textRuns(made.bytes).filter((r) => r.page === made.pages);
  assert.ok(runs.some((r) => r.y < edge), 'the text runs on below the box, where only a clip keeps it from being drawn');
  for (const r of runs) {
    // What a run can draw reaches down to a size below its baseline at most, and to its clip's bottom at least.
    const lowest = Math.max(r.y - r.size / PT, r.clip?.bottom ?? -Infinity);
    assert.ok(lowest >= edge - 0.01, `"${r.text.slice(0, 30)}…" at ${r.y.toFixed(1)} mm is drawn below the box's bottom edge at ${edge} mm (clip ${JSON.stringify(r.clip)})`);
  }
});

// ---- p6-f03-05b: the arrangement of the approved sample, design/book-themes/course-workbook/sample-screen.pdf ----

/** The English sample as the real engine draws it, with its composed input: made once, read by each test below. */
let englishDrawn: Promise<{ input: ReturnType<typeof compose>; runs: TextRun[]; shapes: Shape[]; pages: number }> | null = null;
const drawnEnglish = () =>
  (englishDrawn ??= (async () => {
    const content = english();
    const made = await (await realRender())(content, 'screen', { costRef });
    return { input: compose(content, 'screen'), ...pageMarks(made.bytes), pages: made.pages };
  })());

type ChapterPart = Extract<ReturnType<typeof compose>['parts'][number], { kind: 'chapter' }>;
const chapterParts = (input: ReturnType<typeof compose>) => input.parts.filter((p): p is ChapterPart => p.kind === 'chapter');
/** The one run that shows `text` at `size`; a section heading's number may be a run of its own before it. */
const runOf = (runs: TextRun[], text: string, size: number) => {
  const found = runs.filter((r) => r.size === size && (r.text === text || r.text.endsWith(` ${text}`) && /^[\d.]+ /.test(r.text)));
  assert.equal(found.length, 1, `"${text}" is shown once at ${size} pt; found ${JSON.stringify(runs.filter((r) => r.text.includes(text)))}`);
  return found[0];
};
/** The first run at or after index `from` whose text is `text`. */
const indexOf = (runs: TextRun[], text: string, from = 0) => {
  const at = runs.findIndex((r, i) => i >= from && r.text === text);
  assert.ok(at >= 0, `"${text}" is shown after run ${from}`);
  return at;
};
/** A shape on `page` of `colour` whose top is at most `depth` mm below the baseline of `run`, and not above it. */
const under = (shapes: Shape[], run: TextRun, colour: string, depth: number) =>
  shapes.filter((s) => s.page === run.page && s.colour === colour && s.kind !== 'image' && s.top <= run.y + 0.01 && s.top >= run.y - depth);

test('real engine, AC2 (p6-f03-05b): the English sample makes the approved 26 pages, on the sample\'s page map', onRealEngine, async () => {
  const { input, runs, pages } = await drawnEnglish();
  assert.equal(pages, 26);
  const chapters = chapterParts(input);
  assert.deepEqual(chapters.map((c) => runOf(runs, c.title.text, input.styles.chapterTitle.sizePt).page), [5, 10, 15, 20], 'the chapter openers');
  for (const [i, c] of chapters.entries()) {
    assert.equal(runOf(runs, c.sections[0].heading.text, input.styles.sectionHeading.sizePt).page, 6 + 5 * i, `${c.sections[0].number} starts the page after its opener`);
  }
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  assert.equal(runOf(runs, key.title.text, input.styles.answerKeyTitle.sizePt).page, 25, 'the answer key is one page');
});

test('real engine, AC1 (p6-f03-05b): the cover sets its title first, then its subtitle and picture, and the author at the foot', onRealEngine, async () => {
  const content = sampleContent('en');
  const input = compose(content as unknown as BookContent, 'screen');
  const pictures = new Map([[content.cover.image.asset, await picture({ r: 30, g: 120, b: 200 })]]);
  const { runs, shapes } = pageMarks((await (await realRender())(content as unknown as BookContent, 'screen', { costRef, pictures })).bytes);
  const image = shapes.find((s) => s.page === 1 && s.kind === 'image')!;
  assert.ok(image, 'the cover draws its picture');
  const cover = runs.filter((r) => r.page === 1);
  const title = cover.filter((r) => r.size === input.styles.coverTitle.sizePt);
  const subtitle = cover.filter((r) => r.size === input.styles.coverSubtitle.sizePt && r.face === runs.find((x) => x.text === content.cover.subtitle)?.face);
  const author = cover.find((r) => r.text === content.cover.author)!;
  assert.ok(title.length >= 1 && title.every((r) => r.y > image.top), `the title (${title.map((r) => r.y)}) is above the picture (top ${image.top})`);
  assert.ok(subtitle.every((r) => r.y > image.top), 'the subtitle is above the picture');
  assert.ok(author.y < image.bottom, `the author (${author.y}) is below the picture (bottom ${image.bottom})`);
});

test('real engine, AC1 (p6-f03-05b): callouts are in the side column on the outer side of their page, the text beside them', onRealEngine, async () => {
  const { input, runs } = await drawnEnglish();
  const { page } = input;
  const m = page.margins, cols = page.columns;
  const labels = new Set(chapterParts(input).flatMap((c) => c.sections.flatMap((s) => s.callouts.map((k) => k.label.text))));
  const shown = runs.filter((r) => labels.has(r.text) && r.size === input.styles.calloutLabel.sizePt);
  assert.ok(shown.some((r) => r.page % 2 === 0) && shown.some((r) => r.page % 2 === 1), 'callouts on both sides of the spread');
  for (const r of shown) {
    const [left, right] = r.page % 2 === 1 ? [m.innerMm + cols.mainMm + cols.gapMm, page.widthMm - m.outerMm] : [m.outerMm, m.outerMm + cols.sideMm];
    assert.ok(r.x >= left - 0.01 && r.x <= right, `the callout "${r.text}" on page ${r.page} is at ${r.x.toFixed(1)} mm, not in its side column ${left}-${right}`);
  }
  for (const c of chapterParts(input))
    for (const s of c.sections) {
      const h = runOf(runs, s.heading.text, input.styles.sectionHeading.sizePt);
      const mainLeft = h.page % 2 === 1 ? m.innerMm : m.outerMm + cols.sideMm + cols.gapMm;
      assert.ok(h.x >= mainLeft - 0.01, `${s.number} on page ${h.page} is in the main column (${h.x.toFixed(1)} mm, from ${mainLeft})`);
    }
});

test('real engine, AC1 (p6-f03-05b): the contents title, each section heading and each extras heading has an accent rule under it', onRealEngine, async () => {
  const { input, runs, shapes } = await drawnEnglish();
  const accent = input.colours.accent.rgb.toUpperCase();
  const contents = input.parts.find((p) => p.kind === 'contents')!;
  const ruled: [TextRun, number][] = [[runOf(runs, contents.title.text, input.styles.contentsTitle.sizePt), input.page.columns.mainMm]];
  for (const c of chapterParts(input)) {
    for (const s of c.sections) ruled.push([runOf(runs, s.heading.text, input.styles.sectionHeading.sizePt), input.spacingMm.steps[3]]);
    for (const e of c.extras) {
      const heading = runs.find((r) => r.size === input.styles.extrasHeading.sizePt && r.text.startsWith(e.heading.text) && !ruled.some(([x]) => x === r));
      assert.ok(heading, `the extras heading "${e.heading.text}" of "${c.title.text}" is shown`);
      ruled.push([heading, input.page.columns.mainMm]);
    }
  }
  for (const [run, width] of ruled) {
    const rules = under(shapes, run, accent, 6).filter((s) => s.right - s.left >= width * 0.9);
    assert.ok(rules.length >= 1, `"${run.text}" on page ${run.page} has an accent rule at least ${width * 0.9} mm long under it`);
  }
});

test('real engine, AC1 (p6-f03-05b): writing areas are grey fields, one write line high in a worksheet and three under a question', onRealEngine, async () => {
  const { input, runs, shapes } = await drawnEnglish();
  const grey = input.colours.write.rgb.toUpperCase();
  const line = input.spacingMm.writeLine;
  let fields = 0;
  for (const c of chapterParts(input))
    for (const e of c.extras) {
      const areas: [string, number, number][] =
        e.kind === 'worksheet'
          ? e.items.flatMap((item) => (item.kind === 'write' ? [[item.label.text, input.styles.fieldLabel.sizePt, 1] as [string, number, number]] : []))
          : e.kind === 'qna'
            ? e.questions.map((q) => [`${q.number}. ${q.question.text}`, input.styles.question.sizePt, 3] as [string, number, number])
            : [];
      for (const [text, size, lines] of areas) {
        const label = runs.find((r) => r.text === text && r.size === size && r.page >= 5)!;
        assert.ok(label, `"${text}" is shown`);
        const field = under(shapes, label, grey, 6).filter((s) => s.kind === 'fill' && s.top - s.bottom >= lines * line - 0.1);
        assert.ok(field.length >= 1, `"${text}" on page ${label.page} has a grey field ${lines * line} mm high under it`);
        fields++;
      }
    }
  assert.equal(fields, 4 * (3 + 3));
});

test('real engine, AC1 (p6-f03-05b): quiz options are in two columns, and so is the answer key', onRealEngine, async () => {
  const { input, runs } = await drawnEnglish();
  for (const c of chapterParts(input)) {
    const quiz = c.extras.find((e) => e.kind === 'mcqs');
    if (quiz?.kind !== 'mcqs') continue;
    let at = 0;
    for (const q of quiz.questions) {
      at = indexOf(runs, q.question.text, at);
      const [a, b, cc] = q.options.map((o) => runs[firstLine(runs, o.text.text, at)]);
      assert.ok(Math.abs(a.y - b.y) < 0.5 && b.x - a.x >= 30, `options A and B of "${q.question.text}" side by side: ${JSON.stringify([a, b])}`);
      assert.ok(Math.abs(cc.x - a.x) < 0.5 && cc.y < a.y - 2, `option C of "${q.question.text}" under A: ${JSON.stringify([a, cc])}`);
    }
  }
  const key = input.parts.find((p) => p.kind === 'answer-key');
  assert.ok(key?.kind === 'answer-key');
  const heads = key.chapters.map((c) => runOf(runs, c.title.text, input.styles.answerKeyHeading.sizePt));
  assert.ok(new Set(heads.map((h) => h.page)).size === 1, `the answer key's chapters are on one page: ${heads.map((h) => h.page)}`);
  const xs = heads.map((h) => h.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= input.page.columns.mainMm / 2, `two columns: the chapter headings start at ${xs.map((x) => x.toFixed(1))} mm`);
});

test('real engine, AC1 (p6-f03-05b): the contents have dotted leaders and, after each chapter\'s sections, an extras line with its page', onRealEngine, async () => {
  const { input, runs, shapes } = await drawnEnglish();
  const contents = input.parts.find((p) => p.kind === 'contents');
  assert.ok(contents?.kind === 'contents');
  const page = runOf(runs, contents.title.text, input.styles.contentsTitle.sizePt).page;
  const chapters = chapterParts(input);
  const pageOf = (text: string, size: number) => runOf(runs, text, size).page;
  const extrasPage = (c: ChapterPart) => runs.find((r) => r.size === input.styles.extrasHeading.sizePt && r.text.startsWith(c.extras[0].heading.text) && r.page > pageOf(c.title.text, input.styles.chapterTitle.sizePt))!.page;
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  const expected = [
    ...chapters.flatMap((c) => [pageOf(c.title.text, input.styles.chapterTitle.sizePt), ...c.sections.map((s) => pageOf(s.heading.text, input.styles.sectionHeading.sizePt)), ...(c.extras.length ? [extrasPage(c)] : [])]),
    pageOf(key.title.text, input.styles.answerKeyTitle.sizePt),
  ];
  const numbers = runs.filter((r) => r.page === page && /^\d+$/.test(r.text) && r.x > input.page.widthMm / 2).sort((p, q) => q.y - p.y);
  assert.deepEqual(numbers.map((r) => Number(r.text)), expected, 'the page numbers down the contents: each chapter, its sections and its extras line, then the answer key');
  const extrasText = contents.entries.find((e) => e.level === 'chapter' && e.extras !== null);
  assert.ok(extrasText?.level === 'chapter' && extrasText.extras);
  const extrasLines = runs.filter((r) => r.page === page && r.size === input.styles.contentsSection.sizePt && r.text === extrasText.extras!.text.text);
  assert.equal(extrasLines.length, chapters.length, 'one extras line a chapter');
  const leaders = shapes.filter((s) => s.page === page && s.kind === 'stroke' && s.dashed);
  assert.ok(leaders.length >= expected.length, `a dotted leader to each of the ${expected.length} page numbers: ${leaders.length}`);
});

/** A book whose chapters are the sample's first, each with a worksheet of one table of `rows` rows after `tips` tips. */
function tableSweep(cases: { rows: number; blankRows?: number; tips: number; titled: boolean }[]): Json {
  const content = sampleContent('en');
  const first = content.body.chapters[0];
  const columns = first.extras.worksheet.items.find((item: Json) => item.kind === 'table').columns;
  content.body.chapters = cases.map((c, i) => {
    const chapter = structuredClone(first);
    chapter.title = `${first.title} ${i + 1}`;
    chapter.extras.tips = Array.from({ length: c.tips }, (_, k) => first.extras.tips[k % first.extras.tips.length]);
    if (!c.titled) { delete chapter.extras.worksheet.title; delete chapter.extras.worksheet.instructions; }
    chapter.extras.worksheet.items = [{ kind: 'table', columns: [`${columns[0]} ${i + 1}`, ...columns.slice(1)], rows: Array.from({ length: c.rows }, (_, r) => [`${i + 1}-${r + 1}`, '']), blankRows: c.blankRows ?? 0 }];
    return chapter;
  });
  return content;
}

test('real engine, AC3 (p6-f03-05b): a worksheet table that fits on a page but not below its heading moves with the heading, or breaks with its header', onRealEngine, async () => {
  // Tables of 33 to 38 rows, a little less than a page, after 1 to 3 tips, with and without a title and instructions; then the
  // review's case: 1 row and 16 or 17 blank rows.
  const cases = [
    ...[33, 34, 35, 36, 37, 38].flatMap((rows) => [true, false].map((titled) => ({ rows, tips: 1 + (rows % 3), titled }))),
    ...[16, 17].flatMap((blankRows) => [true, false].map((titled) => ({ rows: 1, blankRows, tips: 3, titled }))),
  ];
  const content = tableSweep(cases);
  const input = compose(content as unknown as BookContent, 'screen');
  const runs = textRuns((await (await realRender())(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const heading = chapterParts(input)[0].extras.find((e) => e.kind === 'worksheet')!.heading.text;
  const headings = runs.filter((r) => r.size === input.styles.extrasHeading.sizePt && r.text.startsWith(heading));
  assert.equal(headings.length, cases.length);
  content.body.chapters.forEach((chapter: Json, i: number) => {
    const table = chapter.extras.worksheet.items[0];
    const header = runs.filter((r) => r.text === table.columns[0]);
    assert.equal(header[0]?.page, headings[i].page, `chapter ${i + 1} (${JSON.stringify(cases[i])}): the table's header is on the page of its heading, ${headings[i].page}`);
    for (const row of table.rows) {
      const shown = runs.find((r) => r.text === row[0])!;
      assert.ok(header.some((h) => h.page === shown.page), `chapter ${i + 1}: the row "${row[0]}" on page ${shown.page} has its header there`);
    }
  });
  // The sweep reaches the case: some table, whole on one page, starts that page with its heading.
  const moved = headings.filter((h, i) => {
    const rows = new Set(content.body.chapters[i].extras.worksheet.items[0].rows.map((row: string[]) => runs.find((r) => r.text === row[0])!.page));
    const first = runs.find((r) => r.page === h.page && r.size !== input.styles.runningHead.sizePt && r.size !== input.styles.calloutLabel.sizePt && r.size !== input.styles.calloutText.sizePt);
    return rows.size === 1 && rows.has(h.page) && first === h;
  });
  assert.ok(moved.length >= 1, 'a table that fits on a page but not below its heading where it falls is moved with its heading');
});

test('real engine, AC4 (p6-f03-05b): a tip, a question or a callout taller than a page breaks across pages, and none of its text runs off the page', onRealEngine, async () => {
  const content = sampleContent('en');
  // About 2.9 pages (t, q, k), and between one and two pages (u, r): a group just over a page tall may not be kept whole either.
  const counts: Record<string, number> = { t: 1600, q: 1600, k: 1600, u: 700, r: 700 };
  const words = (prefix: string) => Array.from({ length: counts[prefix] }, (_, i) => `${prefix}${i + 1}`);
  content.body.chapters[0].extras.tips[0].text = words('t').join(' ');
  content.body.chapters[1].extras.qna[0].question = words('q').join(' ');
  // A side column taller than a page cannot stay beside its section: it is set in the main column, where it can break.
  content.body.chapters[2].sections[0].callouts[0].text = words('k').join(' ');
  content.body.chapters[3].extras.tips[0].text = words('u').join(' ');
  content.body.chapters[3].extras.qna[0].question = words('r').join(' ');
  const input = compose(content as unknown as BookContent, 'screen');
  const made = await (await realRender())(content as unknown as BookContent, 'screen', { costRef });
  const runs = textRuns(made.bytes);
  const { heightMm, margins } = input.page;
  for (const prefix of Object.keys(counts)) {
    const holding = runs.filter((r) => new RegExp(`\\b${prefix}\\d+\\b`).test(r.text));
    const shown = holding.flatMap((r) => r.text.match(new RegExp(`\\b${prefix}\\d+\\b`, 'g')) ?? []);
    assert.deepEqual(shown, words(prefix), `every word of the long ${{ t: 'tip', q: 'question', k: 'callout', u: 'tip', r: 'question' }[prefix]} (${prefix}) is shown, in order`);
    assert.ok(new Set(holding.map((r) => r.page)).size >= 2, 'it breaks across pages');
    for (const r of holding) assert.ok(r.y >= margins.bottomMm - 0.5 && r.y <= heightMm - margins.topMm, `"${r.text.slice(0, 30)}…" on page ${r.page} is set at ${r.y.toFixed(1)} mm, outside the text area`);
  }
});

test('real engine, AC1 (p6-f03-05b): a block is at least as tall as its side column, so the next callout starts below it', onRealEngine, async () => {
  const content = sampleContent('en');
  const [first, second] = content.body.chapters[0].sections;
  first.paragraphs = ['Start small.'];
  first.figure = null;
  first.callouts = [{ kind: 'key-point', text: 'Finish a small area completely before you start another. A finished shelf shows you what a finished room will look like.' }];
  assert.ok(second.callouts.length >= 1);
  const input = compose(content as unknown as BookContent, 'screen');
  const { runs, shapes } = pageMarks((await (await realRender())(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const tints = new Set([input.colours.accentTint.rgb, input.colours.keyTint.rgb].map((c) => c.toUpperCase()));
  const page = runOf(runs, second.heading, input.styles.sectionHeading.sizePt).page;
  assert.equal(runOf(runs, first.heading, input.styles.sectionHeading.sizePt).page, page, 'both sections start on one page');
  const { margins, columns } = input.page;
  const sideLeft = page % 2 === 1 ? margins.innerMm + columns.mainMm + columns.gapMm : margins.outerMm;
  const boxes = shapes
    .filter((s) => s.page === page && s.kind === 'fill' && tints.has(s.colour!) && Math.abs(s.left - sideLeft) < 1)
    .sort((a, b) => b.top - a.top);
  assert.ok(boxes.length >= 2, `the two sections' callouts are drawn on page ${page}: ${JSON.stringify(boxes)}`);
  for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].top <= boxes[i - 1].bottom, `a callout (top ${boxes[i].top.toFixed(1)} mm) is drawn over the one above it (bottom ${boxes[i - 1].bottom.toFixed(1)} mm)`);
});

// ---- p6-f04-02: the disclaimer page, its own page after the copyright page (feature-05 AC8; feature-04 AC26) ----

type Kind = 'medical' | 'legal' | 'financial';
const KINDS: readonly Kind[] = ['medical', 'legal', 'financial'];
/** A wording as the content holds it (book-schema `DisclaimerPage`), `paragraphs` long ones when `long`, short ones otherwise. */
function disclaimerWording(lang: 'en' | 'hi', kind: Kind, long = false) {
  const heading = lang === 'en' ? `${kind[0].toUpperCase()}${kind.slice(1)} disclaimer` : { medical: 'चिकित्सा अस्वीकरण', legal: 'कानूनी अस्वीकरण', financial: 'वित्तीय अस्वीकरण' }[kind];
  const sentence =
    lang === 'en'
      ? `This book is general information about ${kind} matters and is not ${kind} advice; check what you read with a qualified person who knows your own case before you act on it.`
      : 'यह पुस्तक सामान्य जानकारी है और सलाह नहीं है; कुछ भी करने से पहले किसी योग्य व्यक्ति से पूछें जो आपकी स्थिति जानता हो।';
  const paragraphs = long ? [1, 2, 3, 4].map((n) => `${n}. ${Array(4).fill(sentence).join(' ')}`) : [sentence];
  return { kind, wordingRef: `wording-${kind}-${lang}-1`, heading, paragraphs };
}
function withDisclaimer(lang: 'en' | 'hi', kinds: readonly Kind[], long = false): BookContent {
  const content = sampleContent(lang);
  content.disclaimerPage = { addedBecause: 'tick', wordings: kinds.map((kind) => disclaimerWording(lang, kind, long)) };
  return content as unknown as BookContent;
}
const drawnWith = async (content: BookContent) => {
  const made = await (await realRender())(content, 'screen', { costRef });
  return { input: compose(content, 'screen'), ...pageMarks(made.bytes), pages: made.pages, overflows: made.overflows };
};

test('real engine, p6-f04-02 AC1, AC5: one wording is one page after the copyright page; the book is one page longer and nothing else moves out of order', onRealEngine, async () => {
  const without = await drawnEnglish();
  const content = withDisclaimer('en', ['medical']);
  const drawn = await drawnWith(content);
  const [wording] = (content.disclaimerPage as { wordings: ReturnType<typeof disclaimerWording>[] }).wordings;
  const { styles } = drawn.input;
  const copyright = drawn.input.parts.find((p) => p.kind === 'copyright')!;
  const contents = drawn.input.parts.find((p) => p.kind === 'contents')!;
  assert.equal(runOf(drawn.runs, copyright.line.text, styles.copyright.sizePt).page, 3, 'the copyright page is the third');
  const heading = runOf(drawn.runs, wording.heading, styles.sectionHeading.sizePt);
  assert.equal(heading.page, 4, 'the disclaimer page is the one after it');
  assert.equal(drawn.runs[firstLine(drawn.runs, wording.paragraphs[0], drawn.runs.indexOf(heading))].page, 4, 'its paragraph is on it');
  const [first, ...rest] = drawn.runs.filter((r) => r.page === 4);
  assert.equal(first.face, 'AvenirNext-Heavy', 'its heading in the heading face');
  for (const run of rest) assert.equal(run.face, 'Charter-Roman', `its text in the body face: ${run.text}`);
  assert.equal(runOf(drawn.runs, contents.title.text, styles.contentsTitle.sizePt).page, 5, 'the contents come after it');
  assert.equal(drawn.pages, without.pages + 1);
  assert.deepEqual(drawn.overflows, []);
  // Every page from the contents on shows what it showed without the disclaimer page, one page later: the same lines, faces and
  // sizes in the same order, only a page number (a folio, a contents entry's page) one more. Running heads are left out: odd
  // pages head with the chapter, even ones with the book title, so one more page before them swaps each page's head by design.
  const head = drawn.input.styles.runningHead.sizePt;
  const after = (runs: TextRun[], from: number, shift: number) =>
    runs.filter((r) => r.page >= from && r.size !== head).map((r) => ({ page: r.page + shift, face: r.face, size: r.size, text: r.text }));
  const later = after(without.runs, 4, 1);
  const now = after(drawn.runs, 5, 0);
  assert.equal(now.length, later.length);
  for (const [i, run] of now.entries()) {
    const was = later[i];
    const pageNumber = /^\d+$/.test(run.text) && Number(run.text) === Number(was.text) + 1;
    assert.deepEqual({ ...run, text: pageNumber ? was.text : run.text }, was, `line ${i} of the pages after the copyright page`);
  }
});

test('real engine, p6-f04-02 AC2, AC5: three long wordings run medical, legal, financial onto a second page at their own size, inside the text area', onRealEngine, async () => {
  const without = await drawnEnglish();
  const content = withDisclaimer('en', ['financial', 'legal', 'medical'], true);
  const drawn = await drawnWith(content);
  const { styles, page } = drawn.input;
  const wordings = (content.disclaimerPage as { wordings: ReturnType<typeof disclaimerWording>[] }).wordings;
  const byKind = (kind: Kind) => wordings.find((w) => w.kind === kind)!;
  const headings = KINDS.map((kind) => drawn.runs.indexOf(runOf(drawn.runs, byKind(kind).heading, styles.sectionHeading.sizePt)));
  assert.deepEqual([...headings].sort((a, b) => a - b), headings, 'the headings come medical, legal, financial');
  // Each wording's paragraphs follow its heading, in order, before the next heading.
  for (const [k, kind] of KINDS.entries()) {
    let at = headings[k];
    for (const paragraph of byKind(kind).paragraphs) {
      at = firstLine(drawn.runs, paragraph, at + 1);
      assert.ok(k === KINDS.length - 1 || at < headings[k + 1], `${kind}: "${paragraph.slice(0, 20)}" is under its own heading`);
    }
  }
  const contents = drawn.input.parts.find((p) => p.kind === 'contents')!;
  const contentsPage = runOf(drawn.runs, contents.title.text, styles.contentsTitle.sizePt).page;
  const disclaimerPages = contentsPage - 4;
  assert.equal(drawn.runs[headings[0]].page, 4, 'the page starts right after the copyright page');
  assert.ok(disclaimerPages >= 2, `three long wordings run onto a second page: ${disclaimerPages}`);
  const onIt = drawn.runs.filter((r) => r.page >= 4 && r.page < contentsPage);
  for (const run of onIt) {
    assert.ok([styles.sectionHeading.sizePt, styles.body.sizePt].includes(run.size), `"${run.text.slice(0, 20)}" is set at ${run.size} pt, its style's size`);
    assert.ok(run.y >= page.margins.bottomMm - 0.5 && run.y <= page.heightMm - page.margins.topMm, `"${run.text.slice(0, 20)}" on page ${run.page} is inside the text area: ${run.y.toFixed(1)} mm`);
    assert.equal(run.clip, null, 'no disclaimer text is clipped to a box');
  }
  assert.equal(drawn.pages, without.pages + disclaimerPages, 'the book is longer by the disclaimer pages and nothing else');
  assert.deepEqual(drawn.overflows, []);
});

/** A real-engine test of a Hindi book: also skipped, saying why, when the font folder lacks the Hindi theme fonts. */
const lackingHindi = absent ? [] : compose(sampleContent('hi') as unknown as BookContent, 'screen').fonts.filter((f) => !existsSync(join(realSettings.fontDir!, basename(f.path))));
const onHindiEngine: TestOptions = {
  ...onRealEngine,
  skip: absent || (lackingHindi.length > 0 && `needs the Hindi theme fonts in RENDER_FONT_DIR: ${lackingHindi.map((f) => f.family).join(', ')}`),
};

test('real engine, p6-f04-02 AC3: a Hindi page is set in the faces the Indian-language tokens name, heading and body', onHindiEngine, async () => {
  const plain = sampleContent('hi') as unknown as BookContent;
  const without = (await (await realRender())(plain, 'screen', { costRef })).pages;
  const content = withDisclaimer('hi', KINDS);
  const input = compose(content, 'screen');
  const made = await (await realRender())(content, 'screen', { costRef });
  // The faces page 4 draws with, from its resources: the Devanagari content streams hold marked content this file's reader skips.
  const pdf = latin1(made.bytes);
  const facesOn = (n: number) => {
    const resources = objectText(pdf, /\/Resources\s+(\d+)\s+0\s+R/.exec(objectText(pdf, pageObjects(pdf)[n - 1]))![1]);
    const fonts = [...(resources.match(/\/Font\s*<<([^>]*)>>/)?.[1].matchAll(/(\d+)\s+0\s+R/g) ?? [])].map((m) => m[1]);
    return new Set(fonts.map((f) => /\/BaseFont\s*\/(?:[A-Z]{6}\+)?([A-Za-z]+)/.exec(objectText(pdf, f))![1]));
  };
  assert.deepEqual([...facesOn(4)].sort(), ['DevanagariSangamMN', 'KohinoorDevanagari'], `page 4 is set in the Hindi tokens' body and heading faces: ${[...facesOn(4)]}`);
  assert.deepEqual(input.parts.map((p) => p.kind).slice(2, 5), ['copyright', 'disclaimer', 'contents']);
  assert.equal(made.pages, without + 1);
});

// ---- p6-f05-02: the front pages every type shares (feature-05 AC1-AC7, AC24, A1, A3, D8), written first ----

/** A Course book of `chapters` chapters, the sample's four in turn, each with every extra and a title of its own. */
function longCourse(chapters: number, kinds: readonly Kind[] = []): BookContent {
  const content = sampleContent('en');
  const source = content.body.chapters;
  content.body.chapters = Array.from({ length: chapters }, (_, i) => ({ ...structuredClone(source[i % source.length]), title: `${source[i % source.length].title} ${i + 1}` }));
  if (kinds.length) content.disclaimerPage = { addedBecause: 'tick', wordings: kinds.map((kind) => disclaimerWording('en', kind)) };
  return content as unknown as BookContent;
}

/** The page each chapter's opener is on: the page of its numeral, which no other run shows at the numeral's size. */
const openerPages = (input: ReturnType<typeof compose>, runs: TextRun[]) =>
  chapterParts(input).map((c) => {
    const found = runs.filter((r) => r.size === input.styles.chapterNumeral.sizePt && r.text === c.numeral.text);
    assert.equal(found.length, 1, `chapter ${c.number}'s numeral is shown once`);
    return found[0];
  });

/**
 * The contents as drawn: its pages, and every page number down them in order; and the page the PDF starts each entry on, in the
 * contents' order: each chapter (its opener), its sections (their headings), its extras line (its first extra's heading), then
 * the answer key.
 */
function contentsAsDrawn(drawn: { input: ReturnType<typeof compose>; runs: TextRun[] }) {
  const { input, runs } = drawn;
  const { styles } = input;
  const contents = input.parts.find((p) => p.kind === 'contents')!;
  const first = runOf(runs, contents.title.text, styles.contentsTitle.sizePt).page;
  const openers = openerPages(input, runs);
  const last = openers[0].page - 1;
  const expected = chapterParts(input).flatMap((c, i) => {
    const at = runs.indexOf(openers[i]);
    const sections = c.sections.map((s) => {
      const heading = runs.filter((r) => r.size === styles.sectionHeading.sizePt && (r.text === s.number || r.text.startsWith(`${s.number} `)));
      assert.equal(heading.length, 1, `section ${s.number}'s heading is shown once`);
      return heading[0].page;
    });
    const extras = runs.find((r, k) => k > at && r.size === styles.extrasHeading.sizePt && r.text.startsWith(c.extras[0].heading.text))!;
    return [openers[i].page, ...sections, extras.page];
  });
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  expected.push(runOf(runs, key.title.text, styles.answerKeyTitle.sizePt).page);
  const shown = runs
    .filter((r) => r.page >= first && r.page <= last && /^\d+$/.test(r.text) && r.x > input.page.widthMm / 2)
    .sort((p, q) => p.page - q.page || q.y - p.y)
    .map((r) => Number(r.text));
  return { first, last, expected, shown };
}

test('real engine, p6-f05-02 AC1: a 300-page book\'s contents run onto more pages, each counted, each entry on the page the PDF starts it on, no front page numbered', { ...onRealEngine, timeout: 2 * 300_000 }, async () => {
  for (const kinds of [[], ['medical']] as const) {
    const content = longCourse(56, kinds);
    const drawn = await drawnWith(content);
    const { input, runs, pages } = drawn;
    assert.ok(pages >= 300, `a 300-page book: ${pages} pages`);
    assert.equal(Math.max(...runs.map((r) => r.page)), pages, 'every page counted is a page drawn');
    const disclaimer = kinds.length;
    const { first, last, expected, shown } = contentsAsDrawn(drawn);
    assert.equal(first, 4 + disclaimer, 'the contents follow the copyright page, or the disclaimer page when there is one');
    assert.ok(last - first + 1 >= 2, `the contents run onto more pages: pages ${first} to ${last}`);
    assert.deepEqual(shown, expected, 'each entry\'s page number is the page the PDF starts it on');
    // No front page carries a page number or a running head: nothing on them is set at the folio's or the head's size.
    const marks = new Set([input.styles.folio.sizePt, input.styles.runningHead.sizePt]);
    for (const run of runs.filter((r) => r.page <= last)) assert.ok(!marks.has(run.size), `page ${run.page} shows "${run.text}" at ${run.size} pt, a folio or head`);
    // Every page after them does, from the first chapter to the answer key.
    for (let n = last + 1; n < pages; n++) {
      assert.ok(runs.some((r) => r.page === n && r.size === input.styles.folio.sizePt && r.text === String(n)), `page ${n} shows its number`);
    }
    assert.deepEqual(drawn.overflows, []);
  }
});

test('real engine, p6-f05-02 AC2: with no subtitle, the cover and the title page show none and leave no gap where it was', onRealEngine, async () => {
  const withSub = sampleContent('en');
  const without = sampleContent('en');
  delete without.cover.subtitle;
  const a = await drawnWith(withSub as unknown as BookContent);
  const b = await drawnWith(without as unknown as BookContent);
  const { styles } = a.input;
  /**
   * The room the subtitle takes on `page`, in mm: from the foot of the title's last line to the foot of the subtitle's last, so
   * its lines and the gap above them. A line's box is its style's line height: 1 em, 0.2 em of it below the baseline, and half
   * the leading below that (p6-f03-05b.m1 AC2).
   */
  const subtitleRoom = (page: number, title: TextStyle, subtitle: TextStyle) => {
    const foot = (runs: TextRun[], s: TextStyle) => runs.at(-1)!.y - ((0.2 + (s.lineHeight - 1) / 2) * s.sizePt) / PT;
    const titles = a.runs.filter((r) => r.page === page && r.size === title.sizePt);
    const lines = a.runs.filter((r) => r.page === page && r.size === subtitle.sizePt && withSub.cover.subtitle.includes(r.text) && r.text !== '');
    assert.ok(titles.length >= 1 && lines.length >= 1, `the title and the subtitle are on page ${page}`);
    return foot(titles, title) - foot(lines, subtitle);
  };
  for (const page of [1, 2]) assert.ok(!b.runs.some((r) => r.page === page && withSub.cover.subtitle.includes(r.text) && r.text !== ''), `page ${page} shows no subtitle`);
  // The cover: the picture's frame (paper on the accent ground) moves up by the subtitle and its gap.
  const frame = (drawn: typeof a) => drawn.shapes.find((s) => s.page === 1 && s.kind === 'fill' && s.colour === drawn.input.colours.paper.rgb && Math.abs(s.right - s.left - 160) < 0.5)!;
  const coverShift = frame(b).top - frame(a).top;
  const coverExpected = subtitleRoom(1, styles.coverTitle, styles.coverSubtitle);
  assert.ok(Math.abs(coverShift - coverExpected) < 0.5, `the cover picture moves up ${coverShift.toFixed(2)} mm, the subtitle's ${coverExpected.toFixed(2)} mm`);
  // The title page: the author moves up by the same.
  const author = (drawn: typeof a) => drawn.runs.find((r) => r.page === 2 && r.text === withSub.cover.author)!;
  const titleShift = author(b).y - author(a).y;
  const titleExpected = subtitleRoom(2, styles.titlePageTitle, styles.titlePageSubtitle);
  assert.ok(Math.abs(titleShift - titleExpected) < 0.5, `the title page's author moves up ${titleShift.toFixed(2)} mm, the subtitle's ${titleExpected.toFixed(2)} mm`);
});

test('real engine, p6-f05-02 AC2: the copyright page shows its line and the title, and no other text, picture or link', onRealEngine, async () => {
  const { input, runs, shapes } = await drawnEnglish();
  const copyright = input.parts.find((p) => p.kind === 'copyright')!;
  assert.deepEqual(runs.filter((r) => r.page === 3 && r.text !== '').map((r) => r.text), [copyright.line.text, copyright.title.text]);
  assert.ok(!shapes.some((s) => s.page === 3 && s.kind === 'image'), 'no picture');
  const made = await (await realRender())(english(), 'screen', { costRef });
  const pdf = latin1(made.bytes);
  assert.doesNotMatch(objectText(pdf, pageObjects(pdf)[2]), /\/Annots/, 'no link');
});

test('real engine, p6-f05-02 AC4: a 24-page order with every extra and a disclaimer page is A4, starts each chapter at the top of a new page, and has no blank page', onRealEngine, async () => {
  const content = withDisclaimer('en', ['medical']);
  assert.ok(chapterParts(compose(content, 'screen')).every((c) => c.extras.map((e) => e.kind).join() === 'tips,worksheet,mcqs,qna,checklist'), 'every extra ordered');
  const made = await (await realRender())(content, 'screen', { costRef });
  const { runs, shapes } = pageMarks(made.bytes);
  const input = compose(content, 'screen');
  const { page, styles } = input;
  const pdf = latin1(made.bytes);
  for (const [k, kid] of pageObjects(pdf).entries()) {
    const box = /\/MediaBox\s*\[([^\]]*)\]/.exec(objectText(pdf, kid))![1].trim().split(/\s+/).map(Number);
    assert.ok(Math.abs(box[2] - box[0] - 210 * PT) < 0.05 && Math.abs(box[3] - box[1] - 297 * PT) < 0.05, `page ${k + 1} is A4: ${box}`);
  }
  const marks = new Set([styles.folio.sizePt, styles.runningHead.sizePt]);
  const top = page.heightMm - page.margins.topMm;
  for (const numeral of openerPages(input, runs)) {
    const on = runs.filter((r) => r.page === numeral.page && !marks.has(r.size));
    // The numeral's line box is 1 em, 0.8 em of it above the baseline: its top is the text area's top.
    assert.ok(Math.abs(numeral.y + (0.8 * numeral.size) / PT - top) < 0.5, `chapter ${numeral.text} starts at the top of page ${numeral.page}: ${numeral.y.toFixed(1)} mm`);
    for (const run of on) assert.ok(run.y <= numeral.y + (0.8 * numeral.size) / PT, `"${run.text}" is above chapter ${numeral.text}'s start on its page`);
  }
  for (let n = 1; n <= made.pages; n++) {
    const drawnOn = runs.some((r) => r.page === n && !marks.has(r.size)) || shapes.some((s) => s.page === n && s.kind === 'image');
    assert.ok(drawnOn, `page ${n} of ${made.pages} is not blank`);
  }
});

// ---- p4-render-speed-theme-dict: the element functions are given the theme, not the whole book; nothing drawn changes ----

/**
 * The element library's top-level definitions, its comment lines left out: each one's name and its source up to the next.
 * Read by a test, not the engine, so CI, which has no Typst, guards it.
 */
function libraryDefinitions(): { name: string; source: string }[] {
  const source = readFileSync(join(renderDir, 'adapters/typst/book.typ'), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  return source
    .split(/^(?=#let )/m)
    .filter((s) => s.startsWith('#let '))
    .map((s) => ({ name: /^#let ([\w-]+)/.exec(s)![1], source: s }));
}

test('p4-render-speed-theme-dict AC3: no element function of book.typ is given the whole input; only `book` and `title-of` read it, field by field', bounded, () => {
  const definitions = libraryDefinitions();
  assert.ok(definitions.some((d) => d.name === 'book') && definitions.some((d) => d.name === 'contents'), 'book.typ is read as definitions');
  // Typst memoizes each call of a function on its arguments: the whole input given at every call made a 302-page render take
  // 83-147 s (p4-render-time-remeasured).
  const naming = definitions.filter((d) => /(?<![\w-])input(?![\w-])/.test(d.source)).map((d) => d.name);
  assert.deepEqual(naming.filter((name) => name !== 'book' && name !== 'title-of'), [], 'element functions that take or name the whole input');
  // `book`'s body: what follows its one parameter, the input.
  const book = definitions.find((d) => d.name === 'book')!.source.replace(/^#let book\(input\) =/, '');
  assert.ok(!book.startsWith('#let'), '`book` takes the input as its one parameter');
  // Every line of `book`'s body is one of the exact lines it needs today, or a `set` or `show` rule that does not name the input:
  // so the input is read only into the five-key theme and the part loop, and each element function is given only the theme and
  // its part. Nothing else taken from the input, the parts filtered or not, reaches the theme or an element function (round 1 of
  // this card, finding 1: every full chapter given to each part brought a 302-page render from 12 s back to 90 s). The contents
  // read each chapter's extras line from their own entries (p6-f03-05b.m1 AC3), so they too are given only their part.
  const needed = new Set([
    'let theme = (page: input.page, styles: input.styles, colours: input.colours, spacingMm: input.spacingMm, language: input.language)',
    'for part in input.parts {',
    '(draw.at(part.kind))(theme, part)',
    '{',
    '}',
  ]);
  const rule = (line: string) => /^(set|show) /.test(line) && !/(?<![\w-])input(?![\w-])/.test(line);
  const lines = book.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  assert.deepEqual(lines.filter((line) => !needed.has(line) && !rule(line)), [], '`book` lines beyond the theme, the contents\' chapters and the part loop');
  for (const line of needed) assert.ok(lines.includes(line), `\`book\` has the line: ${line}`);
});

/**
 * The PDFs four of this file's books made at app cbb7091, before the element functions were given the theme in place of the whole
 * input (p4-render-speed-theme-dict AC1): their sha256, made with the pinned Typst 0.15.1 and the font files whose sha256 are
 * listed. With other font files the PDFs differ for that reason alone, so the test is skipped, saying so. A card that changes
 * what is drawn records its own PDFs here, naming itself.
 * Recorded again by p6-f03-05b-match-the-approved-course-layout.m1-gathered, which changes what is drawn: the extras' notes and the
 * answer key's line, line boxes of their style's line height, the short extras line, bold numbers, an extra kept on one page when
 * it fits, balanced titles. The longCourse(56) book is one page longer for it: 303 pages. Its round 1 re-pins the three English
 * books once more, as their back cover's title is now balanced too (Low 2); the Hindi sample's one-line title is unchanged.
 */
const DRAWN = {
  fonts: {
    'Charter.ttc': '6ab86ae2c687f80652a8afdc851b3e3234c5ae702e307c0593adfcc63079e19f',
    'Avenir Next.ttc': '98dec241f3ee712a37fad61aafdb83e225ed54c3e5b6e9f0abeb24eba13743ba',
    'Devanagari Sangam MN.ttc': 'aa26617121bda473948944563b7aae9b155236ec31340d3062ebad4d0b54d79b',
    'Kohinoor.ttc': '464b1d1eb2bde3bdd68bed5a2e87af1c54c35712ba532d2c7ec9822be17a01d7',
  } as Record<string, string>,
  books: [
    { name: 'the English sample', content: english, sha256: '6353c6ab3b9b954750ad32885f840e768c3cfa86d737e97905884661ee51a859' },
    { name: 'the Hindi sample', content: () => sampleContent('hi') as unknown as BookContent, sha256: '5b87b642288566c802375bd85289788b684925feb9d2959da6950f4dcee74fa8' },
    { name: 'the 24-page order with every extra', content: () => withDisclaimer('en', ['medical']), sha256: '99df186d5057fe469871eb03ae33241b269699f8c5627d60d54f2ca181d533ca' },
    { name: 'the 303-page longCourse(56)', content: () => longCourse(56), sha256: 'dcfe9ad33804bf6d9fa0594a8c0c008b4b27dd211dca7297eda4e68f13bee465' },
  ],
};
const otherFonts = absent
  ? []
  : Object.entries(DRAWN.fonts).filter(([file, hash]) => !existsSync(join(realSettings.fontDir!, file)) || sha256(join(realSettings.fontDir!, file)) !== hash).map(([file]) => file);
const onDrawnFonts: TestOptions = {
  skip: absent || (otherFonts.length > 0 && `the recorded PDFs were made with other font files than RENDER_FONT_DIR holds: ${otherFonts.join(', ')}`),
  timeout: 2 * 300_000,
};

test('real engine, p4-render-speed-theme-dict AC1: the sample, the Hindi sample, the every-extra order and the 303-page book are byte-identical to the PDFs recorded', onDrawnFonts, async () => {
  const make = await realRender();
  for (const book of DRAWN.books) {
    const made = await make(book.content(), 'screen', { costRef });
    assert.equal(createHash('sha256').update(made.bytes).digest('hex'), book.sha256, `${book.name}'s PDF is the one recorded`);
  }
});

// ---- p6-f03-05b-match-the-approved-course-layout.m1-gathered: the sample's notes, line heights, short extras line, bold numbers,
// table lead and balanced titles, written first ----

/** The pages each part of chapter `i` of the sample is on, in the sample's page map (style-spec §Page map): its opener at 5 + 5i. */
const sampleMap = (i: number) => ({ opener: 5 + 5 * i, sections: [6, 6, 7].map((p) => p + 5 * i), extras: { tips: 7, worksheet: 8, mcqs: 8, qna: 9, checklist: 9 } });

/** The run of each extra's heading in chapter order: a worksheet's heading carries its title after it. */
function extrasHeadings(input: ReturnType<typeof compose>, runs: TextRun[]) {
  const found: { c: ChapterPart; e: ChapterPart['extras'][number]; run: TextRun; at: number }[] = [];
  let at = 0;
  for (const c of chapterParts(input)) {
    at = runs.findIndex((r, k) => k >= at && r.size === input.styles.chapterNumeral.sizePt && r.text === c.numeral.text);
    for (const e of c.extras) {
      at = runs.findIndex((r, k) => k > at && r.size === input.styles.extrasHeading.sizePt && r.text.startsWith(e.heading.text));
      assert.ok(at >= 0, `the heading "${e.heading.text}" of chapter ${c.number} is shown`);
      found.push({ c, e, run: runs[at], at });
    }
  }
  return found;
}

test('real engine, p6-f03-05b.m1 AC1: each extra\'s note is in the side column level with its heading, and the answer key opens with its line', onRealEngine, async () => {
  const { input, runs } = await drawnEnglish();
  const { page, styles } = input;
  const m = page.margins, cols = page.columns;
  const headings = extrasHeadings(input, runs);
  assert.equal(headings.length, 4 * 5);
  for (const { c, e, run } of headings) {
    const label = runs.find((r) => r.page === run.page && r.size === styles.calloutLabel.sizePt && r.text === e.note.label.text && Math.abs(r.y - run.y) < 4);
    assert.ok(label, `chapter ${c.number}'s ${e.kind} note "${e.note.label.text}" is level with its heading on page ${run.page}`);
    const [left, right] = run.page % 2 === 1 ? [m.innerMm + cols.mainMm + cols.gapMm, page.widthMm - m.outerMm] : [m.outerMm, m.outerMm + cols.sideMm];
    assert.ok(label.x >= left - 0.01 && label.x <= right, `the note "${label.text}" on page ${run.page} is at ${label.x.toFixed(1)} mm, in the side column ${left}-${right}`);
    const text = runs[firstLine(runs, e.note.text.text, runs.indexOf(label))];
    assert.deepEqual([text.page, text.size, text.x.toFixed(1)], [run.page, styles.calloutText.sizePt, label.x.toFixed(1)], `the note's text "${e.note.text.text.slice(0, 30)}…" is under its label`);
  }
  // The answer key: its line is under its title, above the first chapter's answers, on its page.
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  const title = runOf(runs, key.title.text, styles.answerKeyTitle.sizePt);
  const line = runs[firstLine(runs, key.note.text, runs.indexOf(title))];
  const first = runOf(runs, key.chapters[0].title.text, styles.answerKeyHeading.sizePt);
  assert.ok(line.page === title.page && line.y < title.y && line.y > first.y, `the key's line (${line.y.toFixed(1)} mm) is between its title (${title.y.toFixed(1)}) and its first chapter (${first.y.toFixed(1)})`);
  assert.equal(line.size, styles.answerKey.sizePt);
});

test('real engine, p6-f03-05b.m1 AC2: a line box is its style\'s line height, and the English sample is on the sample\'s page map, page by page', onRealEngine, async () => {
  const { input, runs, pages } = await drawnEnglish();
  const { styles, spacingMm } = input;
  // A callout's label is a line of its own over its text, s1 between them (`.callout .lab`): from baseline to baseline, the
  // label's line box below its baseline, s1, and the text's line box above its baseline, the label's line height in all.
  const [section] = chapterParts(input)[0].sections;
  const [callout] = section.callouts;
  const label = runs.find((r) => r.text === callout.label.text && r.size === styles.calloutLabel.sizePt)!;
  const text = runs[firstLine(runs, callout.text.text, runs.indexOf(label))];
  const expected = (styles.calloutLabel.lineHeight * styles.calloutLabel.sizePt) / PT + spacingMm.steps[0];
  assert.ok(Math.abs(label.y - text.y - expected) < 0.05, `the label "${label.text}" is ${(label.y - text.y).toFixed(2)} mm over its text, not ${expected.toFixed(2)} mm`);
  // The page map: no page of a chapter holds only its self check, nor the quiz and the questions together.
  assert.equal(pages, 26);
  for (const [i, c] of chapterParts(input).entries()) {
    const map = sampleMap(i);
    assert.deepEqual(c.sections.map((s) => runOf(runs, s.heading.text, styles.sectionHeading.sizePt).page), map.sections, `chapter ${c.number}'s sections`);
  }
  for (const { c, e, run } of extrasHeadings(input, runs)) {
    assert.equal(run.page, map(c.number - 1, e.kind), `chapter ${c.number}'s ${e.kind} starts on page ${map(c.number - 1, e.kind)}, not ${run.page}`);
  }
  function map(i: number, kind: string) {
    return (sampleMap(i).extras as Record<string, number>)[kind] + 5 * i;
  }
});

test('real engine, p6-f03-05b.m1 AC3: each chapter\'s extras line is the sample\'s short one, on one line in the contents and on its opener', onRealEngine, async () => {
  const { input, runs } = await drawnEnglish();
  const contents = input.parts.find((p) => p.kind === 'contents')!;
  const page = runOf(runs, contents.title.text, input.styles.contentsTitle.sizePt).page;
  const onContents = runs.filter((r) => r.page === page && r.text === 'Tips, worksheet, quiz, questions, self check');
  assert.equal(onContents.length, 4, 'one whole extras line a chapter in the contents');
  for (const [i, c] of chapterParts(input).entries()) {
    const line = runs.filter((r) => r.page === sampleMap(i).opener && r.text === 'Tips, worksheet, quiz, questions and self check');
    assert.equal(line.length, 1, `chapter ${c.number}'s opener lists its extras on one line`);
  }
});

test('real engine, p6-f03-05b.m1 AC4: opener-list, tip, quiz and model-answer numbers are set bold, each in its own style', onRealEngine, async () => {
  const { input, runs } = await drawnEnglish();
  const { styles } = input;
  for (const [i, c] of chapterParts(input).entries()) {
    const opener = sampleMap(i).opener;
    for (const s of c.sections) {
      const number = runs.find((r) => r.page === opener && r.text === s.number && r.size === styles.openerNumber.sizePt);
      assert.equal(number?.face, 'AvenirNext-Bold', `"${s.number}" in chapter ${c.number}'s opener list is bold: ${JSON.stringify(number)}`);
      assert.equal(runs.find((r) => r.page === opener && r.text === s.heading.text)?.face, 'AvenirNext-Regular', `"${s.heading.text}" beside it is regular`);
    }
    const tips = c.extras.find((e) => e.kind === 'tips');
    assert.ok(tips?.kind === 'tips');
    const discs = runs.filter((r) => r.page === sampleMap(i).extras.tips + 5 * i && /^\d+$/.test(r.text) && r.size === styles.tipNumber.sizePt);
    assert.deepEqual(discs.map((r) => [r.text, r.face]), tips.tips.map((_, k) => [String(k + 1), 'AvenirNext-Heavy']), `chapter ${c.number}'s tip numbers`);
    const quiz = c.extras.find((e) => e.kind === 'mcqs');
    assert.ok(quiz?.kind === 'mcqs');
    const numbers = runs.filter((r) => r.page === sampleMap(i).extras.mcqs + 5 * i && /^\d+\.$/.test(r.text) && r.size === styles.quizNumber.sizePt);
    assert.deepEqual(numbers.map((r) => [r.text, r.face]), quiz.questions.map((q) => [`${q.number}.`, 'AvenirNext-Bold']), `chapter ${c.number}'s quiz numbers`);
  }
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  const page = runOf(runs, key.title.text, styles.answerKeyTitle.sizePt).page;
  const numbers = runs.filter((r) => r.page === page && /^\d+\.$/.test(r.text) && r.size === styles.answerKeyNumber.sizePt);
  assert.deepEqual(numbers.map((r) => [r.text, r.face]), key.chapters.flatMap((c) => c.qna.map((q) => [`${q.number}.`, 'AvenirNext-Bold'])), 'the model answers\' numbers');
});

test('real engine, p6-f03-05b.m1 AC5: a worksheet table that fits below its heading is kept whole, however tall the note beside it', onRealEngine, async () => {
  // Each chapter's worksheet: a table of 18 to 30 rows, then two drawing areas, so the worksheet is taller than a page and only the
  // table can be kept whole; once with a note far taller than the heading, once with the fixed sentence alone.
  const long = Array.from({ length: 12 }, () => 'Fill in one row for each day, and say what you did in a few words.').join(' ');
  const cases = [18, 20, 22, 24, 26, 28, 30].flatMap((rows) => [true, false].map((tall) => ({ rows, tall })));
  const content = sampleContent('en');
  const first = content.body.chapters[0];
  const columns = first.extras.worksheet.items.find((item: Json) => item.kind === 'table').columns;
  content.body.chapters = cases.map((c, i) => {
    const chapter = structuredClone(first);
    chapter.title = `${first.title} ${i + 1}`;
    if (c.tall) chapter.extras.worksheet.instructions = long;
    else delete chapter.extras.worksheet.instructions;
    chapter.extras.worksheet.items = [
      { kind: 'table', columns: [`${columns[0]} ${i + 1}`, ...columns.slice(1)], rows: Array.from({ length: c.rows }, (_, r) => [`${i + 1}-${r + 1}`, '']) },
      { kind: 'draw', label: 'Draw the zone before' },
      { kind: 'draw', label: 'Draw the zone after' },
    ];
    return chapter;
  });
  const input = compose(content as unknown as BookContent, 'screen');
  const runs = textRuns((await (await realRender())(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const whole = content.body.chapters.map((chapter: Json) => new Set(chapter.extras.worksheet.items[0].rows.map((row: string[]) => runs.find((r) => r.text === row[0])!.page)).size === 1);
  for (let i = 0; i < cases.length; i += 2) {
    assert.equal(whole[i], whole[i + 1], `${cases[i].rows} rows: whole beside the tall note ${whole[i]}, beside the short one ${whole[i + 1]}`);
  }
  assert.ok(whole.some((w: boolean, i: number) => w && cases[i].tall && cases[i].rows >= 24), `a table of 24 rows or more is kept whole beside the tall note: ${JSON.stringify(whole)}`);
  assert.ok(whole.some((w: boolean) => !w), 'the sweep reaches a table too long to keep whole');
  // The tall note is taller than the room a 24-row table leaves on the page below the heading.
  const note = chapterParts(input)[0].extras.find((e) => e.kind === 'worksheet')!.note.text.text;
  assert.ok(note.split(' ').length > 120, 'the note is long');
});

test('real engine, p6-f03-05b.m1 AC6: the cover and title page titles are balanced as the sample breaks them, and quiz numbers hang in their own column', onRealEngine, async () => {
  const content = sampleContent('en');
  content.body.chapters[0].extras.mcqs[0].question = 'How long should each daily task take, if you want it to fit into an ordinary day of work, meals and sleep?';
  const input = compose(content as unknown as BookContent, 'screen');
  const runs = textRuns((await (await realRender())(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const { styles } = input;
  assert.deepEqual(runs.filter((r) => r.page === 1 && r.size === styles.coverTitle.sizePt).map((r) => r.text), ['Organise Your', 'Home in Small Steps']);
  assert.deepEqual(runs.filter((r) => r.page === 2 && r.size === styles.titlePageTitle.sizePt).map((r) => r.text), ['Organise Your', 'Home in Small Steps']);
  const quiz = chapterParts(input)[0].extras.find((e) => e.kind === 'mcqs');
  assert.ok(quiz?.kind === 'mcqs');
  for (const q of quiz.questions) {
    const at = firstLine(runs, q.question.text);
    const question = runs[at];
    const number = runs.findLast((r, k) => k < at && r.text === `${q.number}.`)!;
    assert.ok(number && Math.abs(number.y - question.y) < 0.01 && question.x - number.x >= input.spacingMm.steps[3] - 0.01, `"${q.number}." hangs left of its question: ${JSON.stringify([number, question])}`);
    if (q.number === 1) {
      const next = runs[at + 1];
      assert.ok(next.y < question.y && Math.abs(next.x - question.x) < 0.01, `the long question's second line starts under its first, not under its number: ${JSON.stringify(next)}`);
    }
  }
});

// ---- p6-f03-05b.m1 round 1: the answer key's columns balanced (High 1), the back cover's title balanced (Low 2) ----

/** The answer key's chapter headings as drawn, in order: the key is one page, and a heading's x says which column it is in. */
async function keyColumns(content: Json) {
  const input = compose(content as unknown as BookContent, 'screen');
  const runs = textRuns((await (await realRender())(content as unknown as BookContent, 'screen', { costRef })).bytes);
  const key = input.parts.find((p) => p.kind === 'answer-key')!;
  const heads = key.chapters.map((c) => runOf(runs, c.title.text, input.styles.answerKeyHeading.sizePt));
  assert.equal(new Set(heads.map((h) => h.page)).size, 1, `the key is one page: ${heads.map((h) => h.page)}`);
  const left = Math.min(...heads.map((h) => h.x));
  return heads.map((h) => (Math.abs(h.x - left) < 0.5 ? 'left' : 'right'));
}

test('real engine, p6-f03-05b.m1 round 1 High 1: the answer key\'s columns are balanced: the sample 2+2, the sample with longer first answers 2+2, three chapters on both columns', onRealEngine, async () => {
  // The sample: four groups of about the same height, two a column. Unbalanced (the room taken as nothing, or as too little),
  // the first column takes three and the second one.
  assert.deepEqual(await keyColumns(sampleContent('en')), ['left', 'left', 'right', 'right'], 'the sample');
  // The review's case: one sentence more in the first model answer of chapters 1 and 2 puts the best split at about 389 pt, which
  // the room measured with the head set word by word (380 pt) refused, so the key came out 3+1.
  const longer = sampleContent('en');
  for (const c of longer.body.chapters.slice(0, 2)) c.extras.qna[0].modelAnswer += ' Keep a short note of it on the fridge door.';
  assert.deepEqual(await keyColumns(longer), ['left', 'left', 'right', 'right'], 'the sample with longer first answers');
  // Three chapters: no column is left empty.
  const three = sampleContent('en');
  three.body.chapters = three.body.chapters.slice(0, 3);
  const columns = await keyColumns(three);
  assert.ok(columns.includes('left') && columns.includes('right'), `three chapters on both columns: ${columns}`);
});

test('real engine, p6-f03-05b.m1 round 1 Low 2: the back cover\'s title is balanced as the sample breaks it', onRealEngine, async () => {
  const { input, runs, pages } = await drawnEnglish();
  assert.deepEqual(runs.filter((r) => r.page === pages && r.size === input.styles.backCoverTitle.sizePt).map((r) => r.text), ['Organise Your', 'Home in Small Steps']);
});
