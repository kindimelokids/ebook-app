import { resolve } from 'node:path';
import * as accounts from '../modules/accounts/index.ts';
import type { AiTextOptions, Env } from '../modules/ai-text/index.ts';
import * as blobs from '../modules/blob-store/index.ts';
import { createCatalog } from '../modules/catalog/index.ts';
import { createContentPolicy, refusedTopics } from '../modules/content-policy/index.ts';
import { connect } from '../modules/db/index.ts';
import { createGeneration, type Generation } from '../modules/generation/index.ts';
import { createJobs } from '../modules/jobs/index.ts';
import type { Lang } from '../modules/languages/index.ts';
import * as library from '../modules/library/index.ts';
import { createOrders } from '../modules/orders/index.ts';
import { makeAi, textAiOf } from './ai.ts';

type Composition = {
  orders: ReturnType<typeof createOrders>;
  /** All the web has of `generation`: it starts a job and reads its status; every attempt runs in the worker. */
  generation: Pick<Generation, 'start' | 'status'>;
  stop: () => Promise<void>;
};

let composed: Promise<Composition> | undefined;
let databaseConnected = false;
let filesConnected = false;

type Kept = { db: typeof connect; composition: Promise<Composition> };

/**
 * The compositions this process built, kept where a later copy of this file can find them (one `globalThis`, a fixed key). Under
 * `npm run dev` a change loads this file again, with variables of its own: its `composition()` would start another `jobs` instance,
 * and nothing would stop the old one, so they pile up until the server restarts. A copy that registers its composition stops the
 * one kept for its own `db` (a reload of a file `db` does not import shares the `db` of the copy it replaces). More than one copy of
 * this file is live at a time in the built app, though: it gives the PDF route a runtime of its own beside the pages' and server
 * actions', each with its own copy of every module, `db` included, and one `globalThis`. A copy on another `db` is live there, and its
 * web `jobs` is still in use, so outside `npm run dev` it is never stopped. Under `npm run dev` an edit of an `.env*` file, or a
 * server-HMR recovery, loads every module again, `db` included, and nothing tells that runtime from another one: there a copy that
 * registers stops every other kept composition, and a copy whose composition was stopped by another composes anew when it is asked
 * again. (Closing the old `db`'s pool is `db`'s.)
 */
const KEY = Symbol.for('ebook-app.compositions');
const globals = globalThis as typeof globalThis & { [KEY]?: Set<Kept> };
const kept = (globals[KEY] ??= new Set());
const retire = (older: Kept[]): void => {
  for (const entry of older) {
    kept.delete(entry);
    void entry.composition.then((c) => c.stop()).catch(() => {});
  }
};
/** This copy's entry in `kept`; gone from it when another copy stopped the composition. */
let mine: Kept | undefined;

/** Connects the database from `DATABASE_URL` once per process (start-up made its tables and left its address in the environment). */
function connectDatabase(): void {
  if (databaseConnected) return;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set: start-up leaves the address of the database there.');
  try {
    connect(url);
  } catch (e) {
    // A copy of this file loaded again by a dev reload finds `db` still connected by the copy before it: that connection is the one to use.
    if (!(e instanceof Error) || e.message !== 'The database is already connected.') throw e;
  }
  databaseConnected = true;
}

/** `blob-store`'s local folder: `LOCAL_BLOB_DIR`, else `.tmp/blobs` (git-ignored), the same setting the worker entry writes by. */
const DEFAULT_BLOB_DIR = '.tmp/blobs';

/**
 * What a download needs, in local mode only: the database, `library`'s clock (the system's, read at each call, so a link's 15 minutes
 * are never the database's time), and `blob-store` on its local folder, whose signed addresses the
 * `/blob/[...path]` route serves, signed with `BLOB_LOCAL_SIGNING_KEY`, else the process's random key (f08 plan Risk 4: never a refusal).
 * The one setting that picks the adapter, `APP_MODE`, picks its addresses too; production's files are ADR 0006's store, never this folder.
 */
export async function libraryStore(): Promise<void> {
  if (process.env.APP_MODE !== 'local') throw new Error('The local file folder is used in local mode only.');
  connectDatabase();
  if (filesConnected) return;
  library.configure({ clock: () => Date.now() });
  const folder = resolve(/* turbopackIgnore: true */ process.env.LOCAL_BLOB_DIR || DEFAULT_BLOB_DIR);
  blobs.connect(blobs.localFolder(folder, { signingKey: process.env.BLOB_LOCAL_SIGNING_KEY || undefined }));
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
  const ai = makeAi(env, { fetch });
  const catalog = createCatalog({ now: Date.now });
  if (env.APP_MODE === 'local') await catalog.seedLocal();
  const contentPolicy = createContentPolicy({ ai, now: Date.now });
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
  const webGeneration = { start: generation.start, status: generation.status };
  const orders = createOrders({ now: Date.now, catalog, accounts, contentPolicy, library, generation: webGeneration, textAi: textAiOf(env) });
  return { orders, generation: webGeneration, stop: () => jobs.stop() };
}

/**
 * What a route needs from the modules, built once per process: the database connected from `DATABASE_URL` (start-up made its tables
 * and left its address in the environment; a route's bundle has its own `db`, which this connects), then `composeFor` the process's own
 * settings. A failure is not kept: the next request tries again, and says the same thing: the connection is the process's, made once
 * (`connectDatabase`), so a build that fails after it leaves nothing for the next try to trip on.
 */
export function composition(): Promise<Composition> {
  if (mine && !kept.has(mine)) {
    composed = undefined;
    mine = undefined;
  }
  if (!composed) {
    const attempt: Promise<Composition> = (async () => {
      connectDatabase();
      return composeFor(process.env);
    })().catch((e) => {
      if (composed === attempt) composed = undefined;
      if (mine?.composition === attempt) {
        kept.delete(mine);
        mine = undefined;
      }
      throw e;
    });
    composed = attempt;
    retire([...kept].filter((entry) => entry.db === connect || process.env.NODE_ENV === 'development'));
    mine = { db: connect, composition: attempt };
    kept.add(mine);
  }
  return composed;
}

/**
 * The refused-topics list in `lang`, from `content-policy`; `app` reads no `policy_` table itself. It needs the database alone, not the
 * composition: a deploy missing an AI setting still serves the list, and the composition's own error stays the one its routes report.
 */
export async function refusedTopicsIn(lang: Lang) {
  connectDatabase();
  const list = await refusedTopics(lang);
  if ('error' in list) throw new Error(`the refused-topics list was refused for "${lang}": ${list.error}`);
  return list;
}
