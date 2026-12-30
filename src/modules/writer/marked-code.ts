import type { Profile } from '../book-model/index.ts';

/**
 * Code the model marks. For a book whose script is not Latin, the chapter prompt asks for every piece of code between single
 * backticks, so the language check can leave code out without guessing it from its shape: in a worksheet and in MCQs it drops what
 * is marked and counts every other word as written. Once the chapter is accepted the writer takes the marks off, so the book it
 * returns, and everything downstream, is as before.
 */

/** A marked span: text between two single backticks (a text holds no line break: the book schema refuses one). */
const MARKED = /`[^`]*`/gu;

/** Whether a book's model is asked to mark its code: its script is not Latin. */
export const marksCode = (profile: Profile): boolean => profile.language.script !== 'Latn';

/** What the re-ask for a worksheet or MCQs adds to the check's message: the rule a model can follow. */
export const MARKING_RULE = 'and put each piece of program code in single backticks, as in `print(x)`: only what is in backticks is left out';

/** A text with each marked span taken out. */
export const withoutMarked = (text: string): string => text.replace(MARKED, ' ');

/** A value with its marks taken off: each marked span keeps its text, without the backticks around it. */
export const unmarked = (value: unknown): unknown => {
  if (typeof value === 'string') return value.replace(MARKED, (span) => span.slice(1, -1));
  if (Array.isArray(value)) return value.map(unmarked);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, unmarked(v)]));
  return value;
};
