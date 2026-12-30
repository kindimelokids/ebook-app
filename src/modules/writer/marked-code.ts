import type { Profile } from '../book-model/index.ts';

/**
 * Code the model marks. For a book whose script is not Latin, the chapter prompt asks for every piece of code between ⟦ and ⟧
 * (U+27E6, U+27E7), so the language check can leave code out without guessing it from its shape: in a worksheet and in MCQs it drops
 * what is marked and counts every other word as written. The mark is one that neither code nor prose holds, so code with backticks
 * or quotes in it is marked whole (`⟦console.log(`नमस्ते ${नाम}`);⟧`). Once the chapter is accepted the writer takes off ⟦ and ⟧ and
 * nothing else, so the book it returns, and everything downstream, is as before.
 */

/** A marked span: from a ⟦ to the next ⟧. */
const MARKED = /⟦[^⟧]*⟧/gu;

/** The marks themselves: all the writer takes off. */
const MARKS = /[⟦⟧]/gu;

/** Whether a book's model is asked to mark its code: its script is not Latin. */
export const marksCode = (profile: Profile): boolean => profile.language.script !== 'Latn';

/** The rule, as the prompt and the re-ask for a worksheet or MCQs name it, for a book in `language`. */
export const markingRule = (language: string): string => `put each piece of program code in ⟦ ⟧; write everything else in ${language}`;

/** A text with each marked span taken out. */
export const withoutMarked = (text: string): string => text.replace(MARKED, ' ');

/** A value with its marks taken off: every ⟦ and ⟧ goes, and every other character, backticks included, stays as written. */
export const unmarked = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(MARKS, '');
  if (Array.isArray(value)) return value.map(unmarked);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, unmarked(v)]));
  return value;
};
