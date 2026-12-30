import { resolve } from 'node:path';
import * as accounts from '../modules/accounts/index.ts';
import type { AiTextOptions, Env } from '../modules/ai-text/index.ts';
import * as blobs from '../modules/blob-store/index.ts';
import { createCatalog } from '../modules/catalog/index.ts';
import { createContentPolicy, refusedTopics } from '../modules/content-policy/index.ts';
import { connect } from '../modules/db/index.ts';
import { createGeneration } from '../modules/generation/index.ts';
import { createJobs } from '../modules/jobs/index.ts';
import type { Lang } from '../modules/languages/index.ts';
import * as library from '../modules/library/index.ts';
import { createOrders } from '../modules/orders/index.ts';
import { makeAi, textAiOf } from './ai.ts';

type Composition = { orders: ReturnType<typeof createOrders>; stop: () => Promise<void> };

let composed: Promise<Composition> | undefined;
let databaseConnected = false;
let filesConnected = false;

/** Connects the database from `DATABASE_URL` once per process (start-up made its tables and left its address in the environment). */
function connectDatabase(): void {
  if (databaseConnected) return;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set: start-up leaves the address of the database there.');
  connect(url);
  databaseConnected = true;
}

/** `blob-store`'s local folder: `LOCAL_BLOB_DIR`, else `.tmp/blobs` (git-ignored), the same setting the worker entry writes by. */
const DEFAULT_BLOB_DIR = '.tmp/blobs';

/**
 * What the local download needs, in local mode only: the database, and `blob-store` on its local folder. Milestone B's link replaces
 * the route that uses it (`p6-f08-04`); production's files are ADR 0006's store, never this folder.
 */
export async function libraryStore(): Promise<void> {
  if (process.env.APP_MODE !== 'local') throw new Error('The local file folder is used in local mode only.');
  connectDatabase();
  if (filesConnected) return;
  blobs.connect(blobs.localFolder(resolve(/* turbopackIgnore: true */ process.env.LOCAL_BLOB_DIR || DEFAULT_BLOB_DIR)));
  filesConnected = true;
}

/** The web process runs no attempt: its `jobs` instance only enqueues (ADR 0002 Decision 1), so nothing ever calls these; the worker's do the work. */
const inTheWorker = (): never => {
  throw new Error('The web process runs no attempt of a book: the worker does (src/worker/index.ts).');
};

/**
 * The modules a route uses, on a connected database, by the settings `env`: the catalog (in local mode only, with the owner's planning
 * prices seeded for each tier that has none), the text AI by setting, a `web` `jobs` instance (it only enqueues; ADR 0002 Decision 1),
 * `generation` on it for `start` and `status` (its attempts run in the worker), and `orders` over them, told which text AI is in use.
 * `fetch` is the text AI's, for a test. `stop()` lets go of the jobs instance.
 */
export async function composeFor(env: Env, { fetch }: Pick<AiTextOptions, 'fetch'> = {}): Promise<Composition> {
  const catalog = createCatalog({ now: Date.now });
  if (env.APP_MODE === 'local') await catalog.seedLocal();
  const contentPolicy = createContentPolicy({ ai: makeAi(env, { fetch }), now: Date.now });
  const jobs = createJobs({ now: Date.now, role: 'web' });
  let generation: Awaited<ReturnType<typeof createGeneration>>;
  try {
    generation = await createGeneration({
      now: Date.now,
      jobs,
      writer: { outline: inTheWorker, writePart: inTheWorker },
      images: { styleGuide: inTheWorker, make: inTheWorker },
      layout: { imagePlaces: inTheWorker },
      render: inTheWorker,
      validator: { judge: inTheWorker },
      freeChecks: inTheWorker,
    });
    await jobs.start();
  } catch (e) {
    await jobs.stop().catch(() => {});
    throw e;
  }
  const orders = createOrders({ now: Date.now, catalog, accounts, contentPolicy, library, generation, textAi: textAiOf(env) });
  return { orders, stop: () => jobs.stop() };
}

/**
 * What a route needs from the modules, built once per process: the database connected from `DATABASE_URL` (start-up made its tables
 * and left its address in the environment; a route's bundle has its own `db`, which this connects), then `composeFor` the process's own
 * settings. A failure is not kept: the next request tries again.
 */
export function composition(): Promise<Composition> {
  composed ??= (async () => {
    connectDatabase();
    return composeFor(process.env);
  })().catch((e) => {
    composed = undefined;
    throw e;
  });
  return composed;
}

/** The refused-topics list in `lang`, from `content-policy`; `app` reads no `policy_` table itself. */
export async function refusedTopicsIn(lang: Lang) {
  await composition();
  const list = await refusedTopics(lang);
  if ('error' in list) throw new Error(`the refused-topics list was refused for "${lang}": ${list.error}`);
  return list;
}
