// p6-f03-10-attempt-makes-book.m6-worker-concurrency, written first: the worker (`src/worker/index.ts`) reads `GENERATION_CONCURRENCY` at
// start-up, with its other settings, and makes `generation` with it. Shaped as `worker-entry.test.ts`'s start-up tests: the worker is
// started in-process on the stub Typst (`helpers/stub-typst.mjs`) and a fake text AI behind `fetch` (no paid call).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Socket } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as db from '../src/modules/db/index.ts';
import * as library from '../src/modules/library/index.ts';
import type { JobSpec } from '../src/modules/generation/index.ts';
import { startWorker } from '../src/worker/index.ts';
import { backCoverAnswer, chapterAnswer, outlineAnswer, profileOf } from './helpers/course-book.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';
import { STUB_TYPST, stubTypstSha256 } from './helpers/worker-stub-entry.ts';

type Env = Record<string, string | undefined>;

const KEY = 'sk-test-not-a-real-key';
/** Chapters in the fake outline: with the back cover, 8 parts written, more than either concurrency tested. */
const CHAPTERS = 7;
/** How long a part the fake AI writes stays under way once the barrier lets it go, so a part begun beyond the concurrency is seen. */
const WRITE_MS = 150;
/** The most a part waits at the barrier for the others: a concurrency below the one expected shows as a lower peak, not a hang. */
const BARRIER_MS = 5_000;

const folders: string[] = [];
const folder = (files: Record<string, string> = {}): string => {
  const dir = mkdtempSync(join(tmpdir(), 'ebook-worker-concurrency-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  folders.push(dir);
  return dir;
};

/** The render settings that point a worker at the stub Typst and a temporary font folder, as `worker-entry.test.ts` does. */
const stubRender = (): Env => ({ RENDER_TYPST_PATH: STUB_TYPST, RENDER_FONT_DIR: folder({ 'Charter.ttc': '', 'Avenir Next.ttc': '' }) });

let pg: TestPg;
before(async () => {
  pg = await startTestPg();
});
after(async () => {
  await pg?.stop();
  folders.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

/**
 * A text AI provider answering as the writer and the judge expect (`worker-entry.test.ts`'s `fakeProvider`), with an outline of
 * `CHAPTERS` chapters. `peak` is the most chapters and back covers under way at once. A barrier holds each of them until `expected`
 * are under way (or `BARRIER_MS` has passed), so parts that reach the AI one after another, each after its own database step, still
 * meet; then each takes `WRITE_MS` more, in which a part begun beyond the concurrency would raise the peak above `expected`.
 */
function fakeProvider(expected: number) {
  let writing = 0;
  const seen = { peak: 0 };
  const fetch = (async (_url: unknown, init: { body: string }) => {
    const prompt = String(JSON.parse(init.body).messages[1].content);
    const chapter = /Write chapter (\d+)/.exec(prompt);
    const judge = prompt.includes('You judge one chapter');
    const outline = prompt.includes('You plan a course book');
    const answer = judge
      ? { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5, kinds: [], reason: 'fake: no problem found' }
      : outline
        ? outlineAnswer('en', CHAPTERS)
        : chapter
          ? chapterAnswer('en', Number(chapter[1]) - 1)
          : backCoverAnswer('en');
    if (!judge && !outline) {
      seen.peak = Math.max(seen.peak, ++writing);
      const until = Date.now() + BARRIER_MS;
      while (seen.peak < expected && Date.now() < until) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, WRITE_MS));
      writing--;
    }
    const json = JSON.stringify(answer);
    return new Response(JSON.stringify({ choices: [{ message: { content: json, tool_calls: [{ type: 'function', function: { name: 'answer', arguments: json } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  }) as unknown as typeof globalThis.fetch;
  return { fetch, seen };
}

/**
 * Starts a worker on the test's database with `settings` added, runs one order job to its end, and answers the most parts written at
 * once, the fake AI's barrier waiting for `expected` of them.
 */
async function peakWrites(settings: Env, expected: number): Promise<number> {
  const ai = fakeProvider(expected);
  // The stub Typst draws 2 pages; this render answers N pages, so the book fits at once.
  const render = async (content: Record<string, any>) => ({ bytes: new TextEncoder().encode('%PDF-1.7 fake'), pages: content.profile.pagesOrdered, overflows: [] });
  const worker = await startWorker(
    { APP_MODE: 'local', AI_LIVE: 'on', DEEPSEEK_API_KEY: KEY, ...stubRender(), DATABASE_URL: pg.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: folder(), ...settings },
    { fetch: ai.fetch, engineSha256: stubTypstSha256(), render },
  );
  try {
    const profile = { ...profileOf('en'), pagesOrdered: 24 } as JobSpec['profile'];
    const jobId = await db.tx(async () => {
      const bookId = await library.createBook('user-1', profile);
      const spec: JobSpec = { owner: 'orders', ownerRef: 'order-1', userId: 'user-1', bookId, profile, imageCount: 3, chapterCap: CHAPTERS, presetId: null, author: 'Asha Rao' };
      return worker.generation.start(spec, { maxAttempts: 1, lateAt: new Date(Date.now() + 1_800_000), endAt: new Date(Date.now() + 86_400_000) });
    });
    const until = Date.now() + 120_000;
    for (;;) {
      const s = await worker.generation.status(jobId);
      if (s && s.state !== 'running') break;
      if (Date.now() > until) throw new Error(`the job was still running after 120 s: ${JSON.stringify(s)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
    return ai.seen.peak;
  } finally {
    await worker.stop();
  }
}

test('m6 AC1: with GENERATION_CONCURRENCY=3 the worker\'s generation writes 3 parts at a time', { timeout: 180_000 }, async () => {
  assert.equal(await peakWrites({ GENERATION_CONCURRENCY: '3' }, 3), 3);
});

test('m6 AC1: with no GENERATION_CONCURRENCY the worker\'s generation writes 6 parts at a time', { timeout: 180_000 }, async () => {
  assert.equal(await peakWrites({}, 6), 6);
});

/** A TCP server standing for the database: it counts the connections made to it and answers none. */
async function countingServer(): Promise<{ url: string; connections: () => number; close: () => Promise<void> }> {
  let count = 0;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    count++;
    sockets.add(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `postgres://postgres:postgres@127.0.0.1:${port}/none`,
    connections: () => count,
    close: async () => {
      sockets.forEach((s) => s.destroy());
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** How long a start-up may take to refuse a bad setting: one that does not refuse hangs on the server above, which answers nothing. */
const REFUSAL_MS = 5_000;

for (const bad of ['0', '-1', '2.5', 'six']) {
  test(`m6 AC2: GENERATION_CONCURRENCY=${bad} stops the worker at start-up, naming the setting, before the database is connected`, { timeout: 20_000 }, async () => {
    const server = await countingServer();
    let timer: NodeJS.Timeout | undefined;
    try {
      const start = startWorker({ APP_MODE: 'local', ...stubRender(), DATABASE_URL: server.url, IMAGE_PROVIDER: 'placeholder', LOCAL_BLOB_DIR: folder(), GENERATION_CONCURRENCY: bad }, { engineSha256: stubTypstSha256() });
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`the worker did not refuse within ${REFUSAL_MS} ms`)), REFUSAL_MS)));
      await assert.rejects(Promise.race([start, late]), (e: Error) => /GENERATION_CONCURRENCY/.test(e.message) && e.message.includes(`"${bad}"`));
      assert.throws(() => db.inTx(), /not connected/, 'the worker connected the database before it read GENERATION_CONCURRENCY');
      assert.equal(server.connections(), 0, 'the worker opened a connection to the database before it read GENERATION_CONCURRENCY');
    } finally {
      clearTimeout(timer);
      // A start that did not refuse is still connected, hanging on the server: the server drops its connections first, so the pool's
      // pending ones fail and it closes, and the next case starts on no database.
      await server.close();
      await db.close();
    }
  });
}
