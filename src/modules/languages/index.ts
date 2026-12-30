import en from './catalogue/en.ts';
import hi from './catalogue/hi.ts';

/** The languages the app offers in the core. The other seven come with their launch (feature 12). */
export type Lang = 'en' | 'hi';
export type Key = keyof typeof en;
/** A language: its ISO 639-1 code, its own name, its direction, whether the core offers it, and its script (ISO 15924). */
export type LangInfo = { code: string; name: string; dir: 'ltr' | 'rtl'; offered: boolean; script: string };

export const LANGS: readonly LangInfo[] = [
  { code: 'en', name: 'English', dir: 'ltr', offered: true, script: 'Latn' },
  { code: 'hi', name: 'हिन्दी', dir: 'ltr', offered: true, script: 'Deva' },
  { code: 'mr', name: 'मराठी', dir: 'ltr', offered: false, script: 'Deva' },
  { code: 'bn', name: 'বাংলা', dir: 'ltr', offered: false, script: 'Beng' },
  { code: 'ta', name: 'தமிழ்', dir: 'ltr', offered: false, script: 'Taml' },
  { code: 'te', name: 'తెలుగు', dir: 'ltr', offered: false, script: 'Telu' },
  { code: 'ur', name: 'اردو', dir: 'rtl', offered: false, script: 'Arab' },
  { code: 'ml', name: 'മലയാളം', dir: 'ltr', offered: false, script: 'Mlym' },
  { code: 'kn', name: 'ಕನ್ನಡ', dir: 'ltr', offered: false, script: 'Knda' },
];

export const OFFERED: readonly Lang[] = ['en', 'hi'];

/** The code point of the digit zero in each script the nine languages are written in (Urdu has both the Arabic-Indic and its own set). */
const ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xbe6, 0xc66, 0xce6, 0xd66];

/**
 * The text with every digit of a script's own (Devanagari, Bengali, Tamil, Telugu, Kannada, Malayalam, Arabic-Indic) as 0-9: a number
 * a user typed in their own digits is read as that number and shown back in 0-9 (f12 AC9, owner 2026-12-22). Other characters stay.
 */
export function digitsToAscii(text: string): string {
  return Array.from(text, (ch) => {
    const code = ch.codePointAt(0) as number;
    const zero = ZEROS.find((z) => code >= z && code < z + 10);
    return zero === undefined ? ch : String(code - zero);
  }).join('');
}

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
