import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

export type TestPg = { url: string; stop: () => Promise<void> };

/*
 * One embedded Postgres 17 (the `embedded-postgres` package, ADR 0002 Decision 6) per test RUN, and one database per
 * `startTestPg()` call. A run is what `node --test` starts: its test files are child processes, so the cluster is held
 * by a small detached "owner" process (this file, run as a script) that outlives the file that started it and stops the
 * cluster, and deletes its folder, once the runner is gone: at the end, on a failed test, on SIGINT or SIGKILL.
 * Nothing here changes how `npm test` runs files (ADR 0010 Decision 8); a hand run of one file gets its own run.
 */

const PREFIX = 'ebook-pg-run-';
const WATCH_MS = 100;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** The run's key: the runner's pid inside `node --test`, this process's own pid for a bare `node file`. */
const runKey = (): string => {
  process.env.EBOOK_TEST_PG_RUN ??= `p${process.env.NODE_TEST_CONTEXT ? process.ppid : process.pid}`;
  return process.env.EBOOK_TEST_PG_RUN;
};

/** The folder that holds this run's cluster. A child the test spawns inherits the key, so it joins the same run. */
export const testPgRunDir = (): string => join(tmpdir(), PREFIX + runKey());

type Cluster = { port: number; owner: number };
const readCluster = (runDir: string): Cluster | null => {
  try {
    return JSON.parse(readFileSync(join(runDir, 'cluster.json'), 'utf8')) as Cluster;
  } catch {
    return null;
  }
};
const readPid = (file: string): number | null => {
  try {
    return Number(readFileSync(file, 'utf8')) || null;
  } catch {
    return null;
  }
};

async function ensureCluster(): Promise<number> {
  const runDir = testPgRunDir();
  const watch = Number(runKey().slice(1));
  const deadline = Date.now() + 90_000;
  for (;;) {
    const cluster = readCluster(runDir);
    if (cluster && alive(cluster.owner)) return cluster.port;
    const errorFile = join(runDir, 'lock', 'error');
    if (existsSync(errorFile)) throw new Error(`The shared test Postgres could not start: ${readFileSync(errorFile, 'utf8')}`);
    const starter = readPid(join(runDir, 'lock', 'pid'));
    if (cluster || (starter && !alive(starter))) rmSync(runDir, { recursive: true, force: true }); // this run's own, left by a dead owner
    mkdirSync(runDir, { recursive: true });
    try {
      mkdirSync(join(runDir, 'lock'));
      const owner = spawn(process.execPath, [fileURLToPath(import.meta.url), '--run-owner', runDir, String(watch)], {
        detached: true,
        stdio: 'ignore',
      });
      owner.unref();
      writeFileSync(join(runDir, 'lock', 'pid'), String(owner.pid));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if (Date.now() > deadline) throw new Error(`The shared test Postgres did not come up in ${runDir}.`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function admin(port: number, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: `postgres://postgres:postgres@localhost:${port}/postgres` });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

let counter = 0;

/** A real Postgres 17 database of its own, on the run's one cluster, for tests that need SQL. */
export async function startTestPg(): Promise<TestPg> {
  const port = await ensureCluster();
  const name = `t_${process.pid}_${++counter}_${Math.random().toString(36).slice(2, 8)}`;
  await admin(port, `create database ${name}`);
  let dropped = false;
  return {
    url: `postgres://postgres:postgres@localhost:${port}/${name}`,
    stop: async () => {
      if (dropped) return;
      dropped = true;
      await admin(port, `drop database if exists ${name} with (force)`);
    },
  };
}

/** The owner process: starts the cluster, then stops it and removes `runDir` once `watch` (the runner) is gone. */
async function ownRun(runDir: string, watch: number): Promise<void> {
  let cluster: EmbeddedPostgres | undefined;
  let finishing = false;
  const finish = async (code: number) => {
    if (finishing) return;
    finishing = true;
    await cluster?.stop().catch(() => {});
    rmSync(runDir, { recursive: true, force: true });
    process.exit(code);
  };
  try {
    const port = 20000 + Math.floor(Math.random() * 20000);
    cluster = new EmbeddedPostgres({
      databaseDir: join(runDir, 'data'),
      port,
      user: 'postgres',
      password: 'postgres',
      persistent: false,
      onLog: () => {},
      onError: () => {},
    });
    await cluster.initialise();
    await cluster.start();
    writeFileSync(join(runDir, 'cluster.tmp'), JSON.stringify({ port, owner: process.pid }));
    renameSync(join(runDir, 'cluster.tmp'), join(runDir, 'cluster.json'));
  } catch (e) {
    writeFileSync(join(runDir, 'lock', 'error'), String((e as Error).message ?? e));
    await cluster?.stop().catch(() => {});
    process.exit(1);
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void finish(0));
  setInterval(() => {
    if (!alive(watch)) void finish(0);
  }, WATCH_MS);
}

if (process.argv[2] === '--run-owner' && process.argv[1] === fileURLToPath(import.meta.url)) {
  await ownRun(process.argv[3], Number(process.argv[4]));
}
