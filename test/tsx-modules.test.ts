import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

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
