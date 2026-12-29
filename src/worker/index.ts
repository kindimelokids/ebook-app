import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { makeAi } from '../app/ai.ts';
import { databaseUrl, setUpModules } from '../instrumentation.ts';
import type { AiText, AiTextOptions } from '../modules/ai-text/index.ts';
import * as blobs from '../modules/blob-store/index.ts';
import * as db from '../modules/db/index.ts';
import * as images from '../modules/images/index.ts';
import { createJobs, type Jobs } from '../modules/jobs/index.ts';

type Env = Record<string, string | undefined>;

/** How long a worker started before the web process waits for the local Postgres the web process starts (ADR 0002 Decision 6). */
const DATABASE_WAIT_MS = 120_000;
const DEFAULT_BLOB_DIR = '.tmp/blobs';

/** The files `next dev` reads its settings from, the first that sets a name winning; a name the shell set wins over all of them. */
const ENV_FILES = ['.env.development.local', '.env.local', '.env.development', '.env'];

/** Reads the settings files of `dir` into `env` as `next dev` does, so the worker sees what the web process sees. */
export function loadEnvFiles(dir: string, env: Env): void {
  for (const file of ENV_FILES) {
    const path = join(dir, file);
    if (!existsSync(path)) continue;
    for (const [name, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) if (env[name] === undefined) env[name] = value;
  }
}

export type Worker = { ai: AiText; jobs: Jobs; stop: () => Promise<void> };

/**
 * Starts the worker's half of the app (ADR 0002 Decision 1(b)): reads every setting first, so a missing one stops it before anything is
 * opened; gets the database as the web process does, waiting for the web's local Postgres when started before it; runs the same
 * `setup()` list as the web; starts `jobs` in the worker role; and connects `images` by its setting and `blob-store` on `LOCAL_BLOB_DIR`.
 * The text AI is the web's own rule, `makeAi`. `stop()` lets go of all of it, `jobs` before the database.
 *
 * `render`'s Typst adapter is not wired here: the `render` module does not exist yet (`p6-f03-05`), and its wiring and start-up check
 * are the split card that follows both (coordinator decision 2026-12-30). It is connected beside `images` and `blob-store` below.
 */
export async function startWorker(env: Env, options: Pick<AiTextOptions, 'fetch' | 'record'> = {}): Promise<Worker> {
  const imageSettings = images.settingsFromEnv(env);
  const ai = makeAi(env, options);
  const blobDir = resolve(env.LOCAL_BLOB_DIR || DEFAULT_BLOB_DIR);
  const url = await databaseUrl(env, { waitMs: DATABASE_WAIT_MS });

  db.connect(url);
  const jobs = createJobs({ now: Date.now, role: 'worker' });
  let jobsStarted = false;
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
    jobsStarted = true;
    await jobs.start();
    images.connect(imageSettings);
    blobs.connect(blobs.localFolder(blobDir));
  } catch (e) {
    await stop().catch(() => {});
    throw e;
  }
  return { ai, jobs, stop };
}

/** `node src/worker/index.ts`: the worker process `npm run dev` starts. Its error is one line on stderr and exit code 1; SIGTERM or SIGINT stop it. */
async function main(): Promise<void> {
  loadEnvFiles(process.cwd(), process.env);
  let worker: Worker;
  try {
    worker = await startWorker(process.env);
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
