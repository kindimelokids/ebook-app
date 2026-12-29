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
 * Evaluated in the page. Title, description, the text on the screen, the text in the page that no state shows yet (a hidden
 * step, a closed `<details>`, a rule of CSS that hides it at this width), the attributes a browser shows or reads out, the
 * text an `aria-describedby`, `aria-labelledby` or `aria-errormessage` points at, what an input or option holds, text inside
 * drawn pictures, the text of a `<noscript>`, and the text CSS adds with `::before` and `::after`.
 */
export const COLLECT_SEEN = `(() => {
  const out = [];
  const add = (where, text) => { if (text && String(text).trim()) out.push({ where, text: String(text) }); };
  add('title', document.title);
  add('description', document.querySelector('meta[name=description]')?.content);
  add('text', document.body.innerText);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest('script, style, template, noscript, svg')) continue;
    const closed = el.closest('details:not([open])') && !el.closest('summary');
    if (closed || !el.checkVisibility()) add('not shown', n.textContent);
  }
  for (const el of document.querySelectorAll('noscript')) add('noscript', el.textContent.replace(/<[^>]*>/g, ' '));
  const attrs = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext', 'aria-braillelabel', 'title', 'alt', 'placeholder', 'label'];
  for (const el of document.querySelectorAll('*')) {
    for (const a of attrs) if (el.hasAttribute(a)) add(a, el.getAttribute(a));
    for (const a of ['aria-describedby', 'aria-labelledby', 'aria-errormessage']) {
      for (const id of (el.getAttribute(a) ?? '').split(/\s+/).filter(Boolean)) add(a, document.getElementById(id)?.textContent);
    }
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

/** The text of each `<noscript>` in served HTML, which a browser that runs scripts does not keep in the page. */
export function noscriptText(html: string): string[] {
  return [...html.matchAll(/<noscript[^>]*>([\s\S]*?)<\/noscript>/g)].map((m) =>
    m[1]
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&quot;|&#x27;|&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&'),
  );
}

/** The widths the check reads at: a desktop window, and the phone view (parent card AC5). */
export const WIDTHS = [1280, 360] as const;

/** The files Next shows in place of a page, by name. `not-found` is reached by an unknown address, the rest by rendering. */
export const SPECIAL_NAMES = ['not-found', 'error', 'global-error', 'loading'] as const;

/** Every `not-found`, `error`, `global-error` and `loading` file under `src/app`, as a path from the root of the app. */
export function specialFiles(): { name: (typeof SPECIAL_NAMES)[number]; path: string }[] {
  const base = join(root, 'src/app');
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  return walk(base).flatMap((p) => {
    const name = SPECIAL_NAMES.find((n) => p.endsWith(`${sep}${n}.tsx`) || p.endsWith(`${sep}${n}.ts`));
    return name ? [{ name, path: p }] : [];
  });
}

/** Addresses no page answers: the app root when it has no page of its own, and a made-up path. */
export function unknownAddresses(): string[] {
  return [...(routes().includes('/') ? [] : ['/']), '/no-such-page'];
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
