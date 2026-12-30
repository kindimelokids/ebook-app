import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pgDriver from 'pg';
import { connect, close, query, tx, migrate, raw, inTx } from '../src/modules/db/index.ts';
import { startTestPg, type TestPg } from './helpers/pg.ts';

let pg: TestPg;
const made: string[] = [];
before(async () => {
  pg = await startTestPg();
  connect(pg.url);
});
after(async () => {
  await close();
  await pg.stop();
});
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
after(() => {
  for (const dir of made) assert.ok(!existsSync(dir), `${dir} was left in the temp folder`);
});

const dirWith = (files: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), 'mig-'));
  made.push(dir);
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql);
  return dir;
};

test('query returns plain rows with the arguments bound', async () => {
  const rows = await query('select $1::int + $2::int as sum', [2, 3]);
  assert.deepEqual(rows, [{ sum: 5 }]);
});

test('migrate runs a module folder in file order, once, and a second run changes nothing', async () => {
  const dir = dirWith({
    '002-add.sql': 'insert into t_a (n) values (2);',
    '001-create.sql': 'create table t_a (n int); insert into t_a (n) values (1);',
  });
  await migrate('mod-a', dir);
  await migrate('mod-a', dir);
  assert.deepEqual(await query('select n from t_a order by n'), [{ n: 1 }, { n: 2 }]);
});

test('migrate picks up a new file added later, and keeps each module separate', async () => {
  const dir = dirWith({ '001.sql': 'create table t_b (n int);' });
  await migrate('mod-b', dir);
  writeFileSync(join(dir, '002.sql'), 'insert into t_b (n) values (7);');
  await migrate('mod-b', dir);
  assert.deepEqual(await query('select n from t_b'), [{ n: 7 }]);
  const same = dirWith({ '001.sql': 'create table t_c (n int);' });
  await migrate('mod-c', same);
  assert.deepEqual(await query('select to_regclass($1) is not null as ok', ['t_c']), [{ ok: true }]);
});

test('a migration file that fails leaves none of its statements and is not recorded', async () => {
  const dir = dirWith({ '001.sql': 'create table t_d (n int); select nope from nowhere;' });
  await assert.rejects(migrate('mod-d', dir));
  assert.deepEqual(await query('select to_regclass($1) is null as gone', ['t_d']), [{ gone: true }]);
});

test('tx commits all or nothing, and a tx inside a tx joins it', async () => {
  await query('create table t_tx (n int)');
  await assert.rejects(
    tx(async () => {
      await query('insert into t_tx (n) values (1)');
      await tx(async () => {
        await query('insert into t_tx (n) values (2)');
      });
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.deepEqual(await query('select n from t_tx'), []);
  const result = await tx(async () => {
    await query('insert into t_tx (n) values (1)');
    await tx(async () => query('insert into t_tx (n) values (2)'));
    return 'done';
  });
  assert.equal(result, 'done');
  assert.deepEqual(await query('select n from t_tx order by n'), [{ n: 1 }, { n: 2 }]);
});

test('an error inside a joined tx rolls back the outer one too', async () => {
  await query('create table t_join (n int)');
  await assert.rejects(
    tx(async () => {
      await query('insert into t_join (n) values (1)');
      await tx(async () => {
        throw new Error('inner');
      });
    }),
  );
  assert.deepEqual(await query('select n from t_join'), []);
});

// p6-f02-07: `raw`, for the job runner's adapter in `jobs` only (module map `db` row, A23).
test('raw returns one result per statement, in order, with the command, the row count and the rows', async () => {
  const [one] = await raw('select $1::int + $2::int as sum', [2, 3]);
  assert.deepEqual(one, { command: 'SELECT', rowCount: 1, rows: [{ sum: 5 }] });
  await raw('create table t_raw (n int)');
  const many = await raw('insert into t_raw (n) values (1), (2); select n from t_raw order by n; delete from t_raw');
  assert.deepEqual(many.map((r) => [r.command, r.rowCount]), [['INSERT', 2], ['SELECT', 2], ['DELETE', 2]]);
  assert.deepEqual(many[1].rows, [{ n: 1 }, { n: 2 }]);
});

test('raw always runs on a connection of its own: inside a tx it sees none of the tx\'s writes, and the tx\'s rollback does not undo its own', async () => {
  await query('create table t_raw_tx (n int)');
  await assert.rejects(
    tx(async () => {
      await query('insert into t_raw_tx (n) values (1)');
      const [seen] = await raw('select count(*)::int as n from t_raw_tx');
      assert.deepEqual(seen.rows, [{ n: 0 }], 'raw joined the caller\'s transaction');
      await raw('insert into t_raw_tx (n) values (2)');
      throw new Error('rollback');
    }),
    /rollback/,
  );
  assert.deepEqual(await query('select n from t_raw_tx'), [{ n: 2 }]);
});

test('raw may carry its own begin and commit, and a failure inside them leaves the pool clean for the next call', async () => {
  await raw('create table t_raw_own (n int)');
  await raw('begin; insert into t_raw_own (n) values (1); commit;');
  await assert.rejects(raw('begin; insert into t_raw_own (n) values (2); select nope from nowhere; commit;'));
  for (let i = 0; i < 12; i++) assert.deepEqual((await raw('select 1 as ok'))[0].rows, [{ ok: 1 }], 'a connection came back in an aborted transaction');
  assert.deepEqual(await query('select n from t_raw_own'), [{ n: 1 }]);
});

// Finding 7 (AC5): the pool's ceiling is per process, and a process that needs fewer says so; web and worker share one Postgres.
test('inTx is true inside a tx, also one that joined another, and false outside', async () => {
  assert.equal(inTx(), false);
  await tx(async () => {
    assert.equal(inTx(), true);
    await tx(async () => assert.equal(inTx(), true));
  });
  assert.equal(inTx(), false);
});

test('connect(url, { poolMax }) caps the connections one process opens; a bad ceiling is refused', async () => {
  await close();
  for (const poolMax of [0, -1, 2.5, Number.NaN]) assert.throws(() => connect(pg.url, { poolMax }), /poolMax/, String(poolMax));
  connect(pg.url, { poolMax: 3 });
  const observer = new pgDriver.Client({ connectionString: pg.url });
  await observer.connect();
  let most = 0;
  const watching = setInterval(() => {
    observer.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and query like '%pg_sleep%' and pid <> pg_backend_pid()`).then((r) => { most = Math.max(most, r.rows[0].n); }, () => {});
  }, 30);
  try {
    await Promise.all(Array.from({ length: 12 }, () => query('select pg_sleep(0.25)')));
  } finally {
    clearInterval(watching);
    await observer.end();
    await close();
    connect(pg.url);
  }
  assert.ok(most >= 2 && most <= 3, `saw ${most} sessions at once with a ceiling of 3`);
});
