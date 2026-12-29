import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

/**
 * Words in Latin letters that may appear on a non-English page. Small and explicit: each entry says why.
 * Digits, ₹ and punctuation are not words and need no entry.
 */
export const LATIN_ALLOWED: ReadonlyMap<string, string> = new Map([
  ['English', 'a language is named in its own words (A07 language list, the language shown): the app language itself'],
  ['QnA', 'the spec names open questions with model answers "QnA" (feature-02 AC6); the Hindi entry keeps the name in brackets'],
]);

/** What a visitor sees on the page, as strings: where each came from, and the text. */
export type Seen = { where: string; text: string };

/**
 * Evaluated in the page. Title, description, the text on the screen, the attributes a browser shows or reads out,
 * what an input or option holds, text inside drawn pictures, and the text CSS adds with `::before` and `::after`.
 */
export const COLLECT_SEEN = `(() => {
  const out = [];
  const add = (where, text) => { if (text && String(text).trim()) out.push({ where, text: String(text) }); };
  add('title', document.title);
  add('description', document.querySelector('meta[name=description]')?.content);
  add('text', document.body.innerText);
  const attrs = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext', 'aria-braillelabel', 'title', 'alt', 'placeholder', 'label'];
  for (const el of document.querySelectorAll('*')) {
    for (const a of attrs) if (el.hasAttribute(a)) add(a, el.getAttribute(a));
    for (const pseudo of ['::before', '::after']) {
      const c = getComputedStyle(el, pseudo).content;
      if (c && c !== 'none' && c !== 'normal') add(pseudo, c);
    }
    if (el.tagName === 'INPUT' && !['radio', 'checkbox', 'hidden'].includes(el.type)) add('value', el.value);
    if (el.tagName === 'TEXTAREA') add('value', el.value);
    if (el.tagName === 'OPTION') add('option', el.textContent);
  }
  for (const el of document.querySelectorAll('svg text, svg title, svg desc')) add('svg', el.textContent);
  return out;
})()`;

/** The words in Latin letters that the page shows, bar the allow-list: `where: word` for each, once. */
export function latinWords(seen: Seen[]): string[] {
  const found = new Set<string>();
  for (const { where, text } of seen) {
    for (const [word] of text.matchAll(/\p{Script=Latin}+/gu)) {
      if (!LATIN_ALLOWED.has(word)) found.add(`${where}: ${word}`);
    }
  }
  return [...found];
}

/** The pages of the app, from the filesystem: a route is a directory of `src/app` holding a `page.tsx`. */
export function routes(): string[] {
  const base = join(root, 'src/app');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) return walk(p);
      return name === 'page.tsx' || name === 'page.ts' ? [dir] : [];
    });
  return walk(base)
    .map((d) => '/' + relative(base, d).split(sep).filter((seg) => !/^\(.*\)$/.test(seg)).join('/'))
    .map((r) => (r === '/.' || r === '/' ? '/' : r.replace(/\/$/, '')))
    .sort();
}
