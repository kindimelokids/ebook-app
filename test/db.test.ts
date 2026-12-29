import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, close, query, tx, migrate } from '../src/modules/db/index.ts';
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
