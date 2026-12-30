import { LANGS, OFFERED, digitsToAscii, type Lang } from '../languages/index.ts';

export const BOOK_TYPES = ['course', 'reference', 'howto', 'picture'] as const;
export const TIERS = ['basic', 'standard', 'premium'] as const;
export const LEVELS = ['child', 'teen', 'adult', 'expert'] as const;
export const EXTRAS = ['mcq', 'qna', 'checklist', 'tips', 'worksheets'] as const;
/** The form's steps, in order. */
export const STEPS = ['topic', 'shape', 'extras'] as const;

export type BookType = (typeof BOOK_TYPES)[number];
export type Tier = (typeof TIERS)[number];
export type Level = (typeof LEVELS)[number];
export type Extra = (typeof EXTRAS)[number];
export type Step = (typeof STEPS)[number];

export type FormState = {
  topic: string;
  /** The name on the book (feature-02 D4): required, kept trimmed at both ends; it starts empty in milestone A. */
  author: string;
  sensitive: boolean;
  type: BookType | null;
  /** A book language `languages` offers, or what a crafted request sent in its place: `checkForm` refuses the latter by name. */
  language: string | null;
  tier: Tier | null;
  pages: string;
  level: Level | null;
  extras: Extra[];
};

export function emptyForm(): FormState {
  return { topic: '', author: '', sensitive: false, type: null, language: null, tier: null, pages: '', level: null, extras: [] };
}

/** The languages a book may be written in: those `languages` offers in the core. */
export function bookLanguages(): { code: Lang; name: string }[] {
  return LANGS.filter((l) => OFFERED.some((o) => o === l.code)).map((l) => ({ code: l.code as Lang, name: l.name }));
}

/** The picture book has no checklist; every other extra is offered for every type. */
export function extrasOffered(type: BookType | null): Extra[] {
  return EXTRAS.filter((e) => !(type === 'picture' && e === 'checklist'));
}

export function chooseType(form: FormState, type: BookType): FormState {
  const offered = extrasOffered(type);
  return { ...form, type, extras: form.extras.filter((e) => offered.includes(e)) };
}

export function toggleExtra(form: FormState, extra: Extra): FormState {
  if (!extrasOffered(form.type).includes(extra)) return form;
  const on = form.extras.includes(extra);
  return { ...form, extras: on ? form.extras.filter((e) => e !== extra) : [...form.extras, extra] };
}

/** The fewest pages any book has: the bottom of the range of every tier (`catalog` gives each tier's top). */
export const MIN_PAGES = 24;

/** The reader level a type has when the user chose none (f02 AC8). */
export const LEVEL_DEFAULT: Record<BookType, Level> = { picture: 'child', reference: 'expert', course: 'adult', howto: 'adult' };

/** The reader level the order carries: the one chosen, else the type's default, none while neither is known. */
export const levelFor = (form: FormState): Level | null => form.level ?? (form.type === null ? null : LEVEL_DEFAULT[form.type]);

/** A page count as a whole number, typed in 0-9 or in a script's own digits; null when it is not one ("30.5", "abc", nothing). */
export function readPages(text: string): number | null {
  const typed = digitsToAscii(text.trim());
  return /^-?\d+$/.test(typed) ? Number(typed) : null;
}

/** The tiers on sale, each with its maximum pages, as `catalog` gives them; a tier not for sale is absent. */
export type Limits = Partial<Record<Tier, number>>;

/**
 * What stops a form going on to the price: the field, and why. The page range comes with a page-count problem when the tier gives one.
 * `not-offered-yet` is what milestone A cannot make yet (`p6-f02-16`): a sensitive topic or a ticked box, a type but the course book, a
 * book language but English.
 */
export type Problem =
  | { field: 'topic' | 'author' | 'type' | 'language' | 'tier' | 'pages'; reason: 'missing' }
  | { field: 'language'; reason: 'not-offered' }
  | { field: 'tier'; reason: 'not-for-sale' }
  | { field: 'pages'; reason: 'not-whole' | 'too-few' | 'too-many'; tier: Tier | null; range: [number, number] | null }
  | { field: 'topic' | 'sensitive' | 'type' | 'language'; reason: 'not-offered-yet' };

/**
 * Every problem of the form, in the order of its fields: a field not filled in (a topic or an author name of only spaces is none), a book
 * language the core does not offer, a tier not for sale, and a page count that is not a whole number or is outside 24 to the tier's maximum (the range comes with it when the tier gives one).
 */
export function checkForm(form: FormState, limits: Limits): Problem[] {
  const out: Problem[] = [];
  if (form.topic.trim() === '') out.push({ field: 'topic', reason: 'missing' });
  if (form.author.trim() === '') out.push({ field: 'author', reason: 'missing' });
  if (form.type === null) out.push({ field: 'type', reason: 'missing' });
  if (form.language === null) out.push({ field: 'language', reason: 'missing' });
  else if (!member(OFFERED, form.language)) out.push({ field: 'language', reason: 'not-offered' });
  if (form.tier === null) out.push({ field: 'tier', reason: 'missing' });
  else if (limits[form.tier] === undefined) out.push({ field: 'tier', reason: 'not-for-sale' });
  if (form.pages.trim() === '') {
    out.push({ field: 'pages', reason: 'missing' });
    return out;
  }
  const max = form.tier === null ? undefined : limits[form.tier];
  const range: [number, number] | null = max === undefined ? null : [MIN_PAGES, max];
  const tier = range === null ? null : form.tier;
  const pages = readPages(form.pages);
  if (pages === null) out.push({ field: 'pages', reason: 'not-whole', tier, range });
  else if (pages < MIN_PAGES) out.push({ field: 'pages', reason: 'too-few', tier, range });
  else if (range !== null && pages > range[1]) out.push({ field: 'pages', reason: 'too-many', tier, range });
  return out;
}

/**
 * A whole-number page count as the digits entered: in 0-9, without a sign on nothing or the zeros in front. The digits are kept as they
 * are, not read through `Number`, which would make a count of 309 digits "Infinity" and round one of 17 or more. The check is the linear
 * one of `readPages`, and the zeros are stripped by a loop: a pattern with `0*` before `\d+` backtracks in quadratic time on raw input.
 */
const wholeDigits = (text: string): string | null => {
  const typed = digitsToAscii(text.trim());
  if (!/^-?\d+$/.test(typed)) return null;
  const negative = typed.startsWith('-');
  let at = negative ? 1 : 0;
  while (at < typed.length - 1 && typed[at] === '0') at++;
  const digits = typed.slice(at);
  return negative && digits !== '0' ? `-${digits}` : digits;
};

/** The form as a draft keeps it: the author name trimmed at both ends, a page count typed in a script's own digits in 0-9 (every digit kept); the rest as entered. */
export const asKept = (form: FormState): FormState => ({ ...form, author: form.author.trim(), pages: wholeDigits(form.pages) ?? form.pages });

/** A form as a draft stored it: one stored before the author name was asked (`p6-f02-18`) has an empty one. */
export const fromStored = (stored: Omit<FormState, 'author'> & { author?: unknown }): FormState => ({
  ...stored,
  author: typeof stored.author === 'string' ? stored.author : '',
});

const member = <T extends string>(list: readonly T[], value: unknown): value is T => list.some((x) => x === value);

/**
 * The form as `input` holds it, or null when `input` is not a form the order form builds: a request from a browser is not trusted to be
 * one. Whether the fields are complete or in range is not asked here (`checkForm` does that, in `draft`); only that each has the kind of
 * value it has, and nothing else is kept. A book language the core does not offer passes, for `checkForm` to refuse by name.
 */
export function parseForm(input: unknown): FormState | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const f = input as Record<string, unknown>;
  const { topic, author, sensitive, type, language, tier, pages, level, extras } = f;
  if (typeof topic !== 'string' || typeof author !== 'string' || typeof sensitive !== 'boolean' || typeof pages !== 'string') return null;
  if (type !== null && !member(BOOK_TYPES, type)) return null;
  if (language !== null && typeof language !== 'string') return null;
  if (tier !== null && !member(TIERS, tier)) return null;
  if (level !== null && !member(LEVELS, level)) return null;
  if (!Array.isArray(extras) || !extras.every((e) => member(EXTRAS, e))) return null;
  return { topic, author, sensitive, type, language, tier, pages, level, extras };
}
