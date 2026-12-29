import en from './catalogue/en.ts';
import hi from './catalogue/hi.ts';

/** The languages the app offers in the core. The other seven come with their launch (feature 12). */
export type Lang = 'en' | 'hi';
export type Key = keyof typeof en;
export type LangInfo = { code: string; name: string; dir: 'ltr' | 'rtl'; offered: boolean };

export const LANGS: readonly LangInfo[] = [
  { code: 'en', name: 'English', dir: 'ltr', offered: true },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr', offered: true },
  { code: 'mr', name: 'मराठी', dir: 'ltr', offered: false },
  { code: 'bn', name: 'বাংলা', dir: 'ltr', offered: false },
  { code: 'ta', name: 'தமிழ்', dir: 'ltr', offered: false },
  { code: 'te', name: 'తెలుగు', dir: 'ltr', offered: false },
  { code: 'ur', name: 'اردو', dir: 'rtl', offered: false },
  { code: 'ml', name: 'മലയാളം', dir: 'ltr', offered: false },
  { code: 'kn', name: 'ಕನ್ನಡ', dir: 'ltr', offered: false },
];

export const OFFERED: readonly Lang[] = ['en', 'hi'];

const catalogues: Record<Lang, Record<Key, string>> = { en, hi };

const isOffered = (code: string | undefined): code is Lang => OFFERED.some((l) => l === code);

export function dir(lang: string): 'ltr' | 'rtl' {
  return LANGS.find((l) => l.code === lang)?.dir ?? 'ltr';
}

export function t(key: Key, lang: Lang, params: Record<string, string | number> = {}): string {
  const words = catalogues[lang];
  if (!words) throw new Error(`no words in language "${lang}"`);
  const text = words[key];
  if (text === undefined) throw new Error(`no entry "${key}" in language "${lang}"`);
  return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

/** The tags of an Accept-Language header, best first: by q, then as written; a tag of q 0 is not wanted. */
function ranked(accept: string): string[] {
  return accept
    .split(',')
    .map((part, written) => {
      const [tag, ...rest] = part.trim().split(';');
      const q = rest.map((p) => /^\s*q\s*=\s*([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
      return { primary: tag.trim().toLowerCase().split('-')[0], q: q === undefined ? 1 : Number(q), written };
    })
    .filter((e) => e.primary && e.primary !== '*' && e.q > 0)
    .sort((a, b) => b.q - a.q || a.written - b.written)
    .map((e) => e.primary);
}

/**
 * The language of a page: the account's if offered, else the one chosen (the `lang` cookie) if offered,
 * else the first of the browser's list that is offered, else English.
 */
export function pickLang({ account, chosen, accept }: { account?: string; chosen?: string; accept?: string }): Lang {
  if (isOffered(account)) return account;
  if (isOffered(chosen)) return chosen;
  return ranked(accept ?? '').find(isOffered) ?? 'en';
}
