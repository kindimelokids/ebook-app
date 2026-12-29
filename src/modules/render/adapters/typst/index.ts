import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImageElement, RenderInput } from '../../../layout/index.ts';
import type { Engine } from '../../types.ts';
import { SETTINGS } from './settings.ts';

export { settingsFromEnv } from './settings.ts';

/** The one Typst release the page counts are promised on (ADR 0003 Decisions 1, 8). Upgrading it is a card of its own. */
export const VERSION = '0.15.1';

/**
 * The sha256 of the `typst` binary in each platform's 0.15.1 release archive. The archive is the one ADR 0003 pins (E19):
 * darwin-x64 is `typst-x86_64-apple-darwin.tar.xz`, sha256 7f9fdd9584866245de9a79e0add8f9236fae6f40a8a45e2c4771ccc14db4e0fa,
 * equal to the digest GitHub publishes for it; the binary's hash below was taken from that archive, 2026-12-30. Another
 * platform has no pin until its archive is checked (known-issues-adr §ADR 0003 round 1, finding 6), and its start-up is refused.
 */
const PINNED: Readonly<Record<string, string>> = {
  'darwin-x64': 'a6fb5786e71f6f95d8323b326353770734c1e4624e7c108783ea578723916b46',
};
const ARCHIVE: Readonly<Record<string, string>> = { 'darwin-x64': 'typst-x86_64-apple-darwin.tar.xz' };

const platform = `${process.platform}-${process.arch}`;

/** The sha256 pinned for this platform's binary, or null when this platform has none. */
export const pinnedSha256 = (): string | null => PINNED[platform] ?? null;

const fileSha256 = (path: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });

/** What is wrong with the binary at `path` against the `expected` sha256, in words that name the path, the version and the hash; none when it is the one. */
export async function binaryProblems(path: string | undefined, expected: string | null): Promise<string[]> {
  const wanted = `Typst ${VERSION}${ARCHIVE[platform] ? ` (the typst binary of the release archive ${ARCHIVE[platform]})` : ''}`;
  if (!path) return [`${SETTINGS.binary} is not set: it names the ${wanted} this host renders with.`];
  const found = await stat(path).catch(() => null);
  if (!found?.isFile()) return [`No ${wanted} at ${path} (${SETTINGS.binary}).`];
  if (expected === null) return [`No sha256 is pinned for Typst ${VERSION} on ${platform}, so ${path} cannot be checked; pinning one is a card of its own (ADR 0003 Decision 8).`];
  const actual = await fileSha256(path);
  if (actual !== expected) return [`${path} is not ${wanted}: its sha256 is ${actual}, and the sha256 expected is ${expected}.`];
  return [];
}

/** How long a child that ignores SIGTERM is given before it is sent SIGKILL. Only the spawned child is signalled. */
const KILL_GRACE_MS = 2_000;

/** The render's one time limit, as `makePdf` is given it: the signal that says it has passed, and the limit it stands for. */
export type Limit = { signal: AbortSignal; ms: number };

/**
 * Runs the engine once as a child process, inside the render's one time limit: compile and eval share it, so together they stay
 * inside it (ADR 0002: no step over 300 s). When it passes, the child gets SIGTERM, then SIGKILL after a grace, and the run fails
 * whatever the child answers after that, an exit 0 included. A limit already passed starts no child.
 */
const run = (engine: Engine, args: string[], cwd: string, limit: Limit): Promise<string> =>
  new Promise((resolve, reject) => {
    const passed = () => new Error(`Typst ${args[0]} was stopped: the render passed its time limit of ${limit.ms} ms.`);
    if (limit.signal.aborted) return reject(passed());
    const child = spawn(engine.binaryPath, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let stopped = false;
    let kill: NodeJS.Timeout | undefined;
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    const stop = () => {
      stopped = true;
      child.kill('SIGTERM');
      kill = setTimeout(() => child.kill('SIGKILL'), KILL_GRACE_MS);
    };
    limit.signal.addEventListener('abort', stop, { once: true });
    const done = (error: Error | null) => {
      limit.signal.removeEventListener('abort', stop);
      clearTimeout(kill);
      if (error) reject(error);
      else resolve(stdout);
    };
    child.on('error', (error) => done(new Error(`Typst ${args[0]} could not start: ${error.message}`)));
    child.on('close', (code, signal) => {
      if (stopped) done(new Error(`${passed().message} ${stderr.trim()}`.trim()));
      else if (code !== 0) done(new Error(`Typst ${args[0]} failed (${code ?? signal}): ${stderr.trim()}`));
      // A family the theme names but the font folder lacks would be drawn in another face: the book would not be the theme's.
      else if (/unknown font family/.test(stderr)) done(new Error(`Typst ${args[0]} could not find a font the theme names: ${stderr.trim()}`));
      else done(null);
    });
  });

/** The file type of a picture, from its first bytes. */
function extensionOf(image: ImageElement, bytes: Uint8Array): string {
  const head = Buffer.from(bytes.subarray(0, 12));
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (head.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  throw new Error(`The picture ${image.asset} (${image.placeRef}) is not a JPEG, PNG, GIF or WebP file.`);
}

/** Every image element of the input, in book order. */
function imagesOf(node: unknown, found: ImageElement[] = []): ImageElement[] {
  if (Array.isArray(node)) node.forEach((item) => imagesOf(item, found));
  else if (node !== null && typeof node === 'object') {
    if ('placeRef' in node && 'bytes' in node) found.push(node as ImageElement);
    else Object.values(node).forEach((value) => imagesOf(value, found));
  }
  return found;
}

const LIBRARY = join(dirname(fileURLToPath(import.meta.url)), 'book.typ');

/**
 * The document's first lines: the book's language as the root rule before any content, then the binding side from its direction,
 * never `auto` (ADR 0003 Decision 6). Then the element library draws the input.
 */
function mainSource(input: RenderInput): string {
  const { code, dir } = input.language;
  return [
    `#set text(lang: ${JSON.stringify(code)})`,
    `#set page(binding: ${dir === 'rtl' ? 'right' : 'left'})`,
    '#import "book.typ": book, title-of',
    '#let input = json("input.json")',
    '#set document(title: title-of(input), date: none)',
    '#book(input)',
    '',
  ].join('\n');
}

/**
 * Writes the document into a folder of its own: the main source, the element library, the input as JSON with each picture as a
 * file beside it (a place with no picture has none and is drawn as an empty frame), then compiles it to PDF and reads the
 * overflow marks the fixed boxes wrote (ADR 0003 Decision 5). Both run as child processes inside the render's one time limit;
 * the folder is removed after, on every path.
 */
export async function makePdf(engine: Engine, input: RenderInput, limit: Limit): Promise<{ bytes: Uint8Array; overflows: unknown }> {
  const main = mainSource(input);
  const dir = await mkdtemp(join(tmpdir(), 'render-'));
  try {
    await mkdir(join(dir, 'pictures'));
    const files = new Map<ImageElement, string>();
    for (const [i, image] of imagesOf(input.parts).entries()) {
      if (image.bytes === null) continue;
      const file = `pictures/${i + 1}.${extensionOf(image, image.bytes)}`;
      await writeFile(join(dir, file), image.bytes);
      files.set(image, file);
    }
    const data = JSON.stringify(input, function (this: unknown, key, value) {
      return key === 'bytes' ? undefined : value !== null && typeof value === 'object' && files.has(value as ImageElement) ? { ...value, file: files.get(value as ImageElement) } : value;
    });
    await writeFile(join(dir, 'input.json'), data);
    await copyFile(LIBRARY, join(dir, 'book.typ'));
    await writeFile(join(dir, 'main.typ'), main);
    const fonts = ['--root', dir, '--ignore-system-fonts', '--font-path', engine.fontDir];
    await run(engine, ['compile', ...fonts, 'main.typ', 'book.pdf'], dir, limit);
    const marks = await run(engine, ['eval', ...fonts, '--in', 'main.typ', 'query(<overflow>).map(m => m.value)'], dir, limit);
    const bytes = new Uint8Array(await readFile(join(dir, 'book.pdf')));
    let overflows: unknown;
    try {
      overflows = JSON.parse(marks);
    } catch {
      throw new Error(`Typst eval gave overflow marks that are not JSON: ${marks.slice(0, 200)}`);
    }
    return { bytes, overflows };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
