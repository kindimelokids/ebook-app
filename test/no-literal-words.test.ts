import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { literalWords } from './helpers/literals.ts';

const root = new URL('..', import.meta.url).pathname;

/** The screen files: every file of the routes, and the `.tsx` of the orders screen and the ui-kit components. */
function filesUnder(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return filesUnder(p, pattern);
    return pattern.test(name) ? [p] : [];
  });
}
const screenFiles = () => [
  ...filesUnder(join(root, 'src/app'), /\.tsx?$/),
  ...filesUnder(join(root, 'src/modules/orders'), /\.tsx$/),
  ...filesUnder(join(root, 'src/modules/ui-kit'), /\.tsx$/),
];

const found = (src: string) => literalWords('a.tsx', src);

test('the finder sees a word wherever it is written, not only inside JSX', () => {
  assert.deepEqual(found(`const steps = ['Idea', 'Price'];`), ['Idea', 'Price']);
  assert.deepEqual(found('export const m = { title: `New book · ${t(\'k\', lang)}` };'), ['New book · ']);
  assert.deepEqual(found(`const HEAD = 'Extras'; export const A = () => <b>{HEAD}</b>;`), ['Extras']);
  assert.deepEqual(found(`export const A = () => { const head = 'Extras'; return <b>{head}</b>; };`), ['Extras']);
  assert.deepEqual(found(`export function Notice({ title = 'Notice' }: { title?: string }) { return <b>{title}</b>; }`), ['Notice']);
  assert.deepEqual(found(`function f(title = 'Notice') { return title; }`), ['Notice']);
  assert.deepEqual(found(`export const metadata = { title: 'A title' };`), ['A title']);
  assert.deepEqual(found(`const f = () => cond ? 'Yes' : 'No';`), ['Yes', 'No']);
  assert.deepEqual(found(`const s = 'Hello' + name;`), ['Hello']);
});

test('the finder sees every way a literal word reaches JSX', () => {
  assert.deepEqual(found(`export const A = () => <b>Hello</b>;`), ['Hello']);
  assert.deepEqual(found(`export const A = () => <div title="Hi there"/>;`), ['Hi there']);
  assert.deepEqual(found(`export const A = () => <div aria-label="x y"/>;`), ['x y']);
  assert.deepEqual(found(`export const A = () => <div>{'shown'}</div>;`), ['shown']);
  assert.deepEqual(found(`export const A = () => <F hint="Say it" brand="Ebook Maker" navLabel="Main" langName="English"/>;`), [
    'Say it',
    'Ebook Maker',
    'Main',
    'English',
  ]);
  assert.deepEqual(found(`export const A = () => <F label={x ? t('k', l) : 'Extras'}/>;`), ['Extras']);
  assert.deepEqual(found(`export const A = () => <div>{ok && 'Done'}{a ?? 'Else'}{b || 'Or'}</div>;`), ['Done', 'Else', 'Or']);
  assert.deepEqual(found('export const A = () => <F hint={`Pick ${n} things`}/>;'), ['Pick ', ' things']);
  assert.deepEqual(found(`export const A = () => <F nav={[{ href: '/new', label: 'New book', icon: 'plus' }]}/>;`), ['New book']);
  assert.deepEqual(found(`export const A = () => <b onClick={() => setError('Try again')}>{t('k', l)}</b>;`), ['Try again']);
});

test('a value the browser shows as text is a word: a submit button, a text input', () => {
  assert.deepEqual(found(`export const A = () => <input type="submit" value="Send" />;`), ['Send']);
  assert.deepEqual(found(`export const A = () => <input type="button" value="Send" />;`), ['Send']);
  assert.deepEqual(found(`export const A = () => <input type="reset" value="Clear" />;`), ['Clear']);
  assert.deepEqual(found(`export const A = () => <input type="text" value="Hello" />;`), ['Hello']);
  assert.deepEqual(found(`export const A = () => <input value="Hello" />;`), ['Hello']);
  assert.deepEqual(found(`export const A = () => <Tile value="Hello" />;`), ['Hello']);
  assert.deepEqual(found(`export const A = () => <input type="radio" name="type" value="course" />;`), []);
  assert.deepEqual(found(`export const A = () => <input type="checkbox" value="tips" />;`), []);
  assert.deepEqual(found(`export const A = () => <select><option value="en">{t('k', l)}</option></select>;`), []);
});

test('the finder lets through only what is not text: imports, types, keys, codes, comparisons, directives and t()', () => {
  const ok = `
    'use client';
    import { useState } from 'react';
    import type { Lang } from './index.ts';
    export { OrderFormScreen } from './order-form-screen.tsx';
    type Step = 'topic' | 'shape';
    const lookup: Record<string, number> = { 'rail.idea': 1 };
    export const A = () => (
      <form className="stack wrap" data-ready={ok ? 'true' : undefined} data-step="topic" dir="ltr" role="status" aria-hidden="true"
            aria-current={on ? 'page' : undefined} hidden={!shown(x)}>
        <input type="radio" name="type" value="course" inputMode="numeric" />
        <svg viewBox="0 0 24 24"><path d="M4 5a2 2 0 0 1 2-2" /></svg>
        <F nav={[{ href: '/new', label: t('nav.newBook', lang), icon: 'plus' }]} kind="ghost" tone="warn" goto="shape" marker="m"
           label={t(\`type.\${type}\`, lang)} hint={form.type === 'picture' ? t('k', lang) : undefined}>
          {form.type === 'picture' && <b>{t('k', lang)}</b>}
          {step !== 'topic' && <i>{t('k', lang)}</i>}
          {\`\${i + 1} \${t('k', lang)}\`}
        </F>
      </form>
    );
    switch (x) { case 'a': break; }
    redirect('/sign-in?next=/new');
    const c = h.get('accept-language'); const d = new Request('http://localhost/');`;
  assert.deepEqual(found(ok), []);
});

test('the cases of the round 2 review are each found when written into the real files', () => {
  const mutate = (path: string, from: string, to: string) => {
    const src = readFileSync(join(root, path), 'utf8');
    assert.ok(src.includes(from), `${path} no longer holds ${from}`);
    return literalWords(path, src.replace(from, to));
  };
  const screen = 'src/modules/orders/order-form-screen.tsx';
  const steps = `const steps = [t('rail.idea', lang), t('rail.price', lang), t('rail.making', lang), t('rail.ready', lang)];`;
  assert.deepEqual(mutate(screen, steps, `const steps = ['Idea', 'Price', 'Making', 'Ready'];`), ['Idea', 'Price', 'Making', 'Ready']);
  assert.deepEqual(
    mutate('src/app/new/page.tsx', "`${t('meta.newBook', lang)} · ${t('app.name', lang)}`", "`New book · ${t('app.name', lang)}`"),
    ['New book · '],
  );
  assert.deepEqual(mutate(screen, 'export function OrderFormScreen', `const HEAD = 'Extras';\nexport function OrderFormScreen`), ['Extras']);
  assert.deepEqual(mutate(screen, 'const steps =', `const head = 'Extras';\n  const steps =`), ['Extras']);
  assert.deepEqual(mutate('src/modules/ui-kit/components.tsx', 'const { tone, title,', `const { tone, title = 'Notice',`), ['Notice']);
  assert.deepEqual(
    mutate('src/modules/orders/order-form.tsx', '<h3>{t(\'form.extras.heading\', lang)}</h3>', '<input type="submit" value="Send" />'),
    ['Send'],
  );
});

test('the three mutations of the round 1 review are still found in the real files', () => {
  const mutate = (path: string, from: string, to: string) => {
    const src = readFileSync(join(root, path), 'utf8');
    assert.ok(src.includes(from), `${path} no longer holds ${from}`);
    return literalWords(path, src.replace(from, to));
  };
  assert.deepEqual(
    mutate('src/modules/orders/order-form.tsx', `hint={t('form.topic.hint', lang)}`, `hint="Say what your book is about"`),
    ['Say what your book is about'],
  );
  assert.deepEqual(
    mutate('src/modules/orders/order-form-screen.tsx', `brand={t('app.name', lang)}`, `brand="Ebook Maker"`),
    ['Ebook Maker'],
  );
  assert.deepEqual(
    mutate('src/modules/orders/order-form.tsx', `<h3>{t('form.extras.heading', lang)}</h3>`, `<h3>{lang === 'hi' ? t('form.extras.heading', lang) : 'Extras'}</h3>`),
    ['Extras'],
  );
});

test('no word outside languages.t in the screen files: every string with a letter is a code, a path or a key', () => {
  const files = screenFiles();
  assert.ok(files.length >= 8, `found only ${files.length} screen files`);
  for (const f of files) {
    assert.deepEqual(literalWords(f, readFileSync(f, 'utf8')), [], `${relative(root, f)} writes its own words`);
  }
});
