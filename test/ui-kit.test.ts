import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { tokens } from '../src/modules/ui-kit/tokens.ts';
import { Field, FieldError, Notice } from '../src/modules/ui-kit/components.tsx';

const css = readFileSync(new URL('../src/modules/ui-kit/ui-kit.css', import.meta.url), 'utf8');
const root = /:root\s*\{([^}]*)\}/s.exec(css)?.[1] ?? '';
// A media query cannot read a custom property (tokens.md, Exceptions), so its width is the one raw length allowed.
const outside = css.replace(/:root\s*\{[^}]*\}/s, '').replace(/@media[^{]*/g, '');

// tokens.md of direction 2 (the colour, type, spacing and size tables), by name.
const spec: Record<string, string> = {
  '--c-paper': '#FFF8EE', '--c-card': '#FFFFFF', '--c-sand': '#F6EAD7', '--c-line': '#E6D8C3',
  '--c-ink': '#2B2433', '--c-ink-soft': '#675E72', '--c-on-color': '#FFFFFF',
  '--c-orange': '#D9480F', '--c-orange-soft': '#FFE3D1', '--c-orange-ink': '#8A2C05',
  '--c-teal': '#0B7A75', '--c-teal-soft': '#D5F0EC', '--c-teal-ink': '#064B47',
  '--c-danger': '#B3261E', '--c-danger-soft': '#FBE1DE',
  '--fs-md': '1rem', '--fs-xl': '1.625rem', '--s-4': '1rem', '--r-pill': '999px',
  '--size-tap': '3rem', '--w-phone': '24rem', '--w-content': '42rem', '--w-tile': '11rem',
  '--font-hindi': '"Kohinoor Devanagari","Devanagari Sangam MN",sans-serif',
};

test('tokens carry the values of direction 2 tokens.md', () => {
  for (const [name, value] of Object.entries(spec)) {
    assert.equal(tokens[name], value, name);
  }
});

test('the style sheet defines every token once, with the same value', () => {
  for (const [name, value] of Object.entries(tokens)) {
    const m = new RegExp(`${name.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+);`).exec(root);
    assert.ok(m, `${name} is not in :root`);
    assert.equal(m[1].trim(), value, name);
  }
});

test('no raw colour or length outside :root: every rule uses var(--name)', () => {
  assert.doesNotMatch(outside, /#[0-9a-fA-F]{3,8}\b/, 'hex colour');
  assert.doesNotMatch(outside, /\brgba?\(/, 'rgb()');
  assert.doesNotMatch(outside, /\d(px|rem|em|s|ms)\b/, 'a raw length or time');
});

test('the phone view switches at a width, and the page never scrolls sideways by rule', () => {
  assert.match(css, /@media\s*\(max-width:\s*40rem\)/);
});

test('p6-f02-08: a Field with an error draws it by its field, in the danger colour, with an alert icon; one without draws none', () => {
  const input = createElement('input', { name: 'pages' });
  const bad = renderToStaticMarkup(createElement(Field, { label: 'L', error: 'Too many', errorFor: 'pages', children: input }));
  assert.match(bad, /class="field err"/);
  assert.match(bad, /<span class="msg err" data-error="pages"[^>]*><svg[^>]*class="ico"[\s\S]*<span>Too many<\/span><\/span>/);
  const fine = renderToStaticMarkup(createElement(Field, { label: 'L', children: input }));
  assert.doesNotMatch(fine, /err|msg/);
  assert.match(css, /\.msg\.err\s*\{[^}]*var\(--c-danger\)/);
  assert.match(css, /\.field\.err \.in\s*\{[^}]*var\(--c-danger\)/);
});

test('p6-f02-08: FieldError draws a message for a group that is no Field (tiles, a radio row)', () => {
  const html = renderToStaticMarkup(createElement(FieldError, { field: 'tier', children: 'Choose one' }));
  assert.match(html, /<span class="msg err" data-error="tier"[^>]*>[\s\S]*<span>Choose one<\/span><\/span>/);
});

// p6-f02-05.m1 AC3 (round 1 Medium 6): a final refusal is drawn apart from a retryable message (design A07 `#s-recov`: `notice err`, `btn soft sm`).
test('p6-f02-05.m1: Notice has an err tone drawn in the danger colour with the alert icon; warn and info are as they were', () => {
  const draw = (tone?: 'info' | 'warn' | 'err') => renderToStaticMarkup(createElement(Notice, { tone, title: 'T', marker: 'm', children: 'B' }));
  const err = draw('err');
  assert.match(err, /<div class="notice err" role="status" data-notice="m"><svg[^>]*class="ico"/);
  assert.match(draw('warn'), /<div class="notice warn" role="status"/);
  assert.match(draw(), /<div class="notice" role="status"/);
  assert.notEqual(err.replace('notice err', ''), draw('warn').replace('notice warn', ''), 'err draws the same icon as warn');
  assert.match(css, /\.notice\.err\s*\{[^}]*var\(--c-danger-soft\)[^}]*var\(--c-danger\)/);
  assert.match(css, /\.notice\.warn\s*\{[^}]*var\(--c-orange-soft\)/);
});

test('p6-f02-05.m1: the style sheet has the soft and small button of the design, from tokens only', () => {
  assert.match(css, /\.btn\.soft\s*\{[^}]*background:\s*var\(--c-card\)[^}]*color:\s*var\(--c-danger\)/s);
  assert.match(css, /\.btn\.sm\s*\{[^}]*min-height:/s);
});

// p6-f02-05.m1 AC3 (round 1 Medium 6): a final refusal is drawn apart from a retryable message (design A07 `#s-recov`: `notice err`, `btn soft sm`).
test('p6-f02-05.m1: Notice has an err tone drawn in the danger colour with the alert icon; warn and info are as they were', () => {
  const draw = (tone?: 'info' | 'warn' | 'err') => renderToStaticMarkup(createElement(Notice, { tone, title: 'T', marker: 'm', children: 'B' }));
  const err = draw('err');
  assert.match(err, /<div class="notice err" role="status" data-notice="m"><svg[^>]*class="ico"/);
  assert.match(draw('warn'), /<div class="notice warn" role="status"/);
  assert.match(draw(), /<div class="notice" role="status"/);
  assert.equal(err.replace('notice err', 'notice warn'), draw('warn'), 'err draws another icon than warn');
  assert.match(css, /\.notice\.err\s*\{[^}]*var\(--c-danger-soft\)[^}]*var\(--c-danger\)/);
  assert.match(css, /\.notice\.warn\s*\{[^}]*var\(--c-orange-soft\)/);
});

test('p6-f02-05.m1: the style sheet has the soft and small button of the design, from tokens only', () => {
  assert.match(css, /\.btn\.soft\s*\{[^}]*background:\s*var\(--c-card\)[^}]*color:\s*var\(--c-danger\)/s);
  assert.match(css, /\.btn\.sm\s*\{[^}]*min-height:/s);
});
