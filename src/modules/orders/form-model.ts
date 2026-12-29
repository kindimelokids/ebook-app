import { LANGS, OFFERED, type Lang } from '../languages/index.ts';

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
  sensitive: boolean;
  type: BookType | null;
  language: Lang | null;
  tier: Tier | null;
  pages: string;
  level: Level | null;
  extras: Extra[];
};

export function emptyForm(): FormState {
  return { topic: '', sensitive: false, type: null, language: null, tier: null, pages: '', level: null, extras: [] };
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
