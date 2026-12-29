import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { literalWords } from './helpers/literals.ts';

const root = new URL('..', import.meta.url).pathname;

function screenFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return screenFiles(p);
    return /\.tsx$/.test(name) || /^(layout|page)\.ts$/.test(name) ? [p] : [];
  });
}

const found = (src: string) => literalWords('a.tsx', src);

test('the finder sees every way a literal word reaches the page', () => {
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
  assert.deepEqual(found(`export const A = () => <div>{items.map((i) => <b key={i}>{i === 'a' ? 'Yes' : 'No'}</b>)}</div>;`), ['Yes', 'No']);
  assert.deepEqual(found(`export const metadata = { title: 'A title' };`), ['A title']);
});

test('the finder lets through what is not a word: keys, codes, comparisons, handlers and t()', () => {
  const ok = `
    export const A = () => (
      <form className="stack wrap" data-ready="true" dir="ltr" role="status" aria-hidden="true" aria-current={on ? 'page' : undefined}
            onSubmit={(e) => go('shape')} hidden={!shown('topic')}>
        <input type="radio" name="type" value="course" inputMode="numeric" />
        <svg viewBox="0 0 24 24"><path d="M4 5a2 2 0 0 1 2-2" /></svg>
        <F nav={[{ href: '/new', label: t('nav.newBook', lang), icon: 'plus' }]} kind="ghost" tone="warn" goto="shape" marker="m"
           label={t(\`type.\${type}\`, lang)} hint={form.type === 'picture' ? t('k', lang) : undefined}>
          {form.type === 'picture' && <b>{t('k', lang)}</b>}
          {\`\${i + 1} \${t('k', lang)}\`}
        </F>
      </form>
    );`;
  assert.deepEqual(found(ok), []);
});

test('the three mutations of the round 1 review are each found in the real files', () => {
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  const mutate = (path: string, from: string, to: string) => {
    const src = read(path);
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

test('no literal string in the screen files: every word comes from languages.t', () => {
  const dirs = ['src/app', 'src/modules/orders', 'src/modules/ui-kit'].map((d) => join(root, d));
  const files = dirs.flatMap(screenFiles);
  assert.ok(files.length >= 4, `found only ${files.length} screen files`);
  for (const f of files) {
    const words = literalWords(f, readFileSync(f, 'utf8'));
    assert.deepEqual(words, [], `${relative(root, f)} writes its own words`);
  }
});
