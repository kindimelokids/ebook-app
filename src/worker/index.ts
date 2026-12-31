import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import nextEnv from '@next/env';
import { makeAi } from '../app/ai.ts';
import { databaseUrl, setUpModules } from '../instrumentation.ts';
import type { AiText, AiTextOptions } from '../modules/ai-text/index.ts';
import * as blobs from '../modules/blob-store/index.ts';
import * as db from '../modules/db/index.ts';
// `settingsFromEnv` renamed here: `startWorker`'s own `generation` (the instance it makes) would hide a namespace of that name.
import { createGeneration, settingsFromEnv as generationSettingsFromEnv, type Generation } from '../modules/generation/index.ts';
import * as images from '../modules/images/index.ts';
import { createJobs, type Jobs } from '../modules/jobs/index.ts';
import { imagePlaces } from '../modules/layout/index.ts';
import * as render from '../modules/render/index.ts';
import { createValidator, freeChecks } from '../modules/validator/index.ts';
import { createWriter } from '../modules/writer/index.ts';

type Env = Record<string, string | undefined>;

/** How long a worker started before the web process waits for the local Postgres the web process starts (ADR 0002 Decision 6). */
const DATABASE_WAIT_MS = 120_000;
const DEFAULT_BLOB_DIR = '.tmp/blobs';

/**
 * Reads the settings files of `dir` into `process.env` with Next's own loader (`@next/env`, installed with `next`), as `next dev` does,
 * so the worker sees what the web process sees: a name the shell set wins; with `NODE_ENV=test`, as under Next, `.env.local` is not read,
 * so a worker a test starts never gets the owner's `AI_LIVE=on` or key from it.
 */
export function loadEnvFiles(dir: string): void {
  nextEnv.loadEnvConfig(dir, true, { info: () => {}, error: console.error });
}

/** The renderer port as the worker holds it: `render(content, format, request)`, made by `render.createRender`. */
export type Render = ReturnType<typeof render.createRender>;

export type Worker = { ai: AiText; jobs: Jobs; render: Render; generation: Generation; stop: () => Promise<void> };

/**
 * What a test gives `startWorker`: the text AI's `fetch` and `record`; `engineSha256`, the sha256 `render`'s start-up check
 * expects instead of the one pinned for this platform, which only the test's stub entry fills (`test/helpers/worker-stub-entry.ts`);
 * and `render`, handed to `generation` in place of the worker's own, so a test's book fits where the stub Typst's 2 pages would not.
 * The real entry fills none of them, and no setting, settings file or argument reaches them.
 */
export type StartOptions = Pick<AiTextOptions, 'fetch' | 'record'> & { engineSha256?: string; render?: Render };

/**
 * Starts the worker's half of the app (ADR 0002 Decision 1(b)): reads every setting first, so a missing one stops it before anything is
 * opened; runs `render`'s start-up check, so a missing or wrong Typst or a missing course-theme font stops it, named, before the database
 * is opened or a job taken (ADR 0003 Decisions 1, 3, 8); gets the database as the web process does, waiting for the web's local Postgres
 * when started before it; runs the same `setup()` list as the web; starts `jobs` in the worker role; and connects `images` by its setting
 * and `blob-store` on `LOCAL_BLOB_DIR`. The text AI is the web's own rule, `makeAi`; `render` is the Typst adapter at the engine its
 * settings name, run outside any `db.tx`. Before `jobs` starts, `generation` is made on them (its queue `generation.attempts` then
 * runs here): the writer and the AI judge on that text AI, the pictures, the layout's places, that `render` and the free checks.
 * `generation` writes, makes pictures and rewrites `GENERATION_CONCURRENCY` at a time (default 6), read with the other settings.
 * `stop()` lets go of all of it, `jobs` before the database.
 */
export async function startWorker(env: Env, options: StartOptions = {}): Promise<Worker> {
  const imageSettings = images.settingsFromEnv(env);
  const renderSettings = render.settingsFromEnv(env);
  const generationSettings = generationSettingsFromEnv(env);
  const ai = makeAi(env, { fetch: options.fetch, record: options.record });
  const blobDir = resolve(env.LOCAL_BLOB_DIR || DEFAULT_BLOB_DIR);
  const engine = await render.checkEngine(renderSettings, options.engineSha256);
  const renderBook = render.createRender({ engine, inTx: db.inTx });
  const url = await databaseUrl(env, { waitMs: DATABASE_WAIT_MS });

  db.connect(url);
  const jobs = createJobs({ now: Date.now, role: 'worker' });
  let jobsStarted = false;
  let generation: Generation;
  const stop = async () => {
    try {
      if (jobsStarted) await jobs.stop();
    } finally {
      images.close();
      blobs.close();
      await db.close();
    }
  };
  try {
    // Loaded from the same files as the static imports above, so every module shares this process's one `db`.
    await setUpModules(async (module) => import(pathToFileURL(join(import.meta.dirname, '..', 'modules', module)).href));
    generation = await createGeneration({
      now: Date.now,
      jobs,
      writer: createWriter({ ai }),
      images,
      layout: { imagePlaces },
      render: options.render ?? renderBook,
      validator: createValidator({ ai }),
      freeChecks,
      ...generationSettings,
    });
    // Before the runner starts: an attempt it takes at once makes pictures and keeps files
    images.connect(imageSettings);
    blobs.connect(blobs.localFolder(blobDir));
    jobsStarted = true;
    await jobs.start();
  } catch (e) {
    await stop().catch(() => {});
    throw e;
  }
  return { ai, jobs, render: renderBook, generation, stop };
}

/**
 * `node src/worker/index.ts`: the worker process `npm run dev` starts. Its error is a line on stderr and exit code 1; SIGTERM or SIGINT
 * stop it. The real entry passes no `options`; the test's stub entry runs this same `main` with the stub Typst's sha256.
 */
export async function main(options: StartOptions = {}): Promise<void> {
  loadEnvFiles(process.cwd());
  let worker: Worker;
  try {
    worker = await startWorker(process.env, options);
  } catch (e) {
    console.error(`The worker did not start: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
    return;
  }
  let stopping = false;
  const onSignal = () => {
    if (stopping) return;
    stopping = true;
    worker.stop().catch((e) => {
      console.error(`The worker did not stop cleanly: ${e instanceof Error ? e.message : String(e)}`);
      process.exitCode = 1;
    });
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  console.log('worker ready');
}

if (import.meta.main) await main();
