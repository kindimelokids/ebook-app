import { resolve } from 'node:path';
import * as accounts from '../modules/accounts/index.ts';
import * as blobs from '../modules/blob-store/index.ts';
import { createCatalog } from '../modules/catalog/index.ts';
import { createContentPolicy, refusedTopics } from '../modules/content-policy/index.ts';
import { connect } from '../modules/db/index.ts';
import type { Lang } from '../modules/languages/index.ts';
import { createOrders } from '../modules/orders/index.ts';
import { makeAi } from './ai.ts';

type Composition = { orders: ReturnType<typeof createOrders> };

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

/**
 * What a route needs from the modules, built once per process: the database connected from `DATABASE_URL` (start-up made its tables
 * and left its address in the environment; a route's bundle has its own `db`, which this connects), the catalog (in local mode only, with
 * the owner's planning prices seeded for each tier that has none), the text AI by setting, and `orders` over `catalog` and `content-policy`. A failure is not kept: the next request tries again.
 */
export function composition(): Promise<Composition> {
  composed ??= (async () => {
    connectDatabase();
    const catalog = createCatalog({ now: Date.now });
    if (process.env.APP_MODE === 'local') await catalog.seedLocal();
    const contentPolicy = createContentPolicy({ ai: makeAi(process.env), now: Date.now });
    return { orders: createOrders({ now: Date.now, catalog, accounts, contentPolicy }) };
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
