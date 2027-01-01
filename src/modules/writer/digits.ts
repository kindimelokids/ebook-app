/**
 * Digits the AI writes in a script's own form, as 0-9 (feature-12 AC9; f12 plan §Languages interface, row "writer rules" (c), Risk 3):
 * every decimal digit (`\p{Nd}`) outside 0-9 in a Text of an answer becomes the 0-9 digit of the same value, before any check reads
 * the answer, so no part is asked again for them. Only the AI's answers come here: what a user typed (the profile, its topic) never does.
 *
 * Unicode encodes each set of decimal digits as ten code points in a row, 0 to 9 (its stability policy for Numeric_Type=Decimal), and
 * sets that touch (the mathematical digits) each start on a 0. So a digit's value is its distance from the first code point of its run
 * of digits, modulo 10, for every set, including those `languages.digitsToAscii` does not list (Gujarati, Gurmukhi, Odia, full-width).
 *
 * Digits shown as the subject stay as written (known-issues-f12 §p6-f12-03 round 1, finding 1; owner-delegated 2027-01-02): those
 * inside “ ” (U+201C, U+201D) and those inside ⟦ ⟧ marked code (`marked-code.ts`), so a counting book's “१”, an MCQ option “२” and
 * `⟦int("४२")⟧` keep their digits. The pairing, per Text alone: a “ closes at the nearest ” after it, and a ⟦ at the nearest ⟧ after
 * it, whichever opens first; a “ or ⟦ with no closer after it in its Text keeps nothing, and a ” or ⟧ before any opener opens nothing.
 */

/** A span kept as written (the pairing above), else one digit outside 0-9. */
const KEPT_OR_DIGIT = /(“[^”]*”|⟦[^⟧]*⟧)|(?![0-9])\p{Nd}/gu;
const DIGIT = /^\p{Nd}$/u;

/** The value, 0 to 9, of a decimal digit's code point. */
const valueOf = (code: number): number => {
  let first = code;
  while (DIGIT.test(String.fromCodePoint(first - 1))) first--;
  return (code - first) % 10;
};

const asciiText = (text: string): string =>
  text.replace(KEPT_OR_DIGIT, (found, kept?: string) => kept ?? String(valueOf(found.codePointAt(0) as number)));

/** An answer with every Text's digits outside “ ” and ⟦ ⟧ as 0-9; the keys, numbers and every other character stay as they are. */
export const asciiDigits = (value: unknown): unknown => {
  if (typeof value === 'string') return asciiText(value);
  if (Array.isArray(value)) return value.map(asciiDigits);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, asciiDigits(v)]));
  return value;
};
