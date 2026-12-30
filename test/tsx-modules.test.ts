import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('AC20: a module whose index.ts re-exports a .tsx screen loads under node --test', async () => {
  const orders = await import('../src/modules/orders/index.ts');
  assert.equal(typeof orders.OrderFormScreen, 'function', 'the screen is not exported');
});

test('AC20: the screen that was loaded draws, in the language it is given', async () => {
  const { OrderFormScreen } = await import('../src/modules/orders/index.ts');
  const hi = renderToStaticMarkup(createElement(OrderFormScreen, { lang: 'hi' }));
  assert.match(hi, /आपकी किताब किस बारे में है\?/);
  assert.doesNotMatch(hi, /What is your book about\?/);
});

/**
 * Runs `script` (an ES module) in a child Node under the hook, in the repo, and returns what it printed as JSON. The child is given
 * the hook by `--import`, as `npm test` gives it, and by default turns any deprecation warning into an error.
 */
function underHook(script: string, flags = ['--throw-deprecation']) {
  const run = spawnSync(process.execPath, [...flags, '--import', './test/helpers/tsx-register.ts', '--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
  });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout.trim().split('\n').pop() ?? 'null');
}

test('AC4 (p6-f02-01 m2): the hook is a module.registerHooks one (DEP0205): it runs in the thread that loads the module, not in a loader thread', () => {
  const loaded = underHook(`import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    await import('./src/modules/orders/index.ts');
    console.log(JSON.stringify(Object.keys(require.cache).includes(require.resolve('typescript'))));`);
  assert.equal(loaded, true, 'the compiler that turned the .tsx into JavaScript was not loaded in this thread: the hook runs off-thread (module.register)');
  assert.doesNotMatch(readFileSync(root + 'test/helpers/tsx-register.ts', 'utf8'), /\bregister\(/, 'module.register is deprecated (DEP0205): use module.registerHooks');
});

test('Low 6 (p6-f02-01 m2): TypeScript is loaded only once a .tsx file is, not in every process that has the hook', () => {
  const r = underHook(`import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    const has = () => Object.keys(require.cache).includes(require.resolve('typescript'));
    await import('./src/modules/languages/index.ts');
    const before = has();
    await import('./src/modules/orders/index.ts');
    console.log(JSON.stringify({ before, after: has() }));`);
  assert.deepEqual(r, { before: false, after: true });
});

test('AC4 (p6-f02-01 m2): a .tsx file asked for with a query (a second copy of a module, `…?runtime=pdf`) loads too, also behind a module.register hook', () => {
  const r = underHook(`import { register } from 'node:module';
    register('data:text/javascript,' + encodeURIComponent('export async function load(url, context, next) { return next(url, context); }'));
    const a = await import('./src/modules/orders/order-form-screen.tsx?runtime=a');
    const b = await import('./src/modules/orders/order-form-screen.tsx?runtime=b');
    console.log(JSON.stringify({ loaded: typeof a.OrderFormScreen, copies: a.OrderFormScreen !== b.OrderFormScreen }));`, []);
  assert.deepEqual(r, { loaded: 'function', copies: true });
});
