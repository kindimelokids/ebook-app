import type { Profile } from '../book-model/index.ts';
import { languageName } from './prompts/shared.ts';

/** How far from a target word count a part may be and still count as met, as a share of the target. */
export const LENGTH_TOLERANCE = 0.2;

/**
 * Every text in a value, in order. A `kind` is not text: in what the writer makes it is the name of a callout (`tip`, `key-point`) or of
 * a worksheet item (`write`, `choose`, `table`, `draw`), a value from the schema's list.
 */
export function prose(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(prose);
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, v]) => (key === 'kind' ? [] : prose(v)));
  return [];
}

/** The words of a part, counted in code: every text in it, split on white space. */
export const countWords = (part: unknown): number => prose(part).reduce((n, text) => n + text.split(/\s+/).filter(Boolean).length, 0);

/** The scripts a book's language can be checked by; a script not here is not checked (the other seven languages come with feature 12). */
const SCRIPT_PATTERNS: Record<string, RegExp> = { Deva: /^\p{Script=Devanagari}$/u };
const SCRIPT_NAMES: Record<string, string> = { Deva: 'Devanagari' };

const LETTER = /\p{L}/u;

/** Text between “ ” is a quotation. A quote is masked within its own text; an opener with no closer in that text masks nothing. */
const withoutQuotes = (text: string): string => text.replace(/“[^”]*”/gu, ' ');

/** A function call in a formula, from `=` to its closing bracket: three plain words in a row inside it make it prose, not arguments. */
const PROSE = /[A-Za-z]{2,}\s+[A-Za-z]{2,}\s+[A-Za-z]{2,}/u;
const withoutFormulas = (text: string): string =>
  text.replace(/=[A-Za-z][\w.]*\((?:[^()]|\([^()]*\))*\)|=\S+/gu, (found) => (found.includes('(') && found.endsWith(')') && PROSE.test(found) ? found.replace(/^=[A-Za-z][\w.]*/u, ' ') : ' '));

/**
 * What is left out of the count as not Hindi, apart from ALL-CAPS words: Latin text in round brackets right after Devanagari, at most
 * 60 characters ("सापेक्ष संदर्भ (Relative Reference)"), a formula from `=` to the end of its call or word, and a `#N/A`-style error.
 */
const withoutCode = (text: string): string =>
  withoutFormulas(text.replace(/(?<=\p{Script=Devanagari}\s*)\([^()\p{Script=Devanagari}]{0,58}\)/gu, ' ')).replace(/#[A-Z0-9/!?]+/gu, ' ');

/** An ALL-CAPS function name is left out; a run of three or more ALL-CAPS words in a row is an English phrase ("GUIDE FOR BEGINNERS") and stays. */
const withoutFunctionNames = (text: string): string =>
  text.replace(/\b[A-Z][A-Z0-9_.]+\b(?:[ \t]+\b[A-Z][A-Z0-9_.]+\b)*/gu, (run) => (run.split(/\s+/).length >= 3 ? run : ' '));

const hasLetter = (text: string): boolean => LETTER.test(text);

/**
 * The text of one text that counts. Quotes are left out, but a text with no letters outside them is quoted English (or Hindi) and
 * counts whole: only a quotation inside written text is allowed, not a text that is nothing else. The same holds for ALL-CAPS: a text
 * whose only letters are ALL-CAPS words is English in capitals and counts whole, where a function name beside Hindi is left out.
 * A text with no letters at all after the formulas and errors went (a formula alone) counts for nothing.
 */
const counted = (text: string): string => {
  const unquoted = withoutQuotes(text);
  for (const basis of unquoted === text ? [text] : [unquoted, text]) {
    const code = withoutCode(basis);
    const written = withoutFunctionNames(code);
    if (hasLetter(written)) return written;
    if (hasLetter(code)) return code;
  }
  return '';
};

/**
 * A Devanagari book must be written in Devanagari: each group of texts (`groups` name them: "title", "extras.mcqs", ...)
 * is at least half Devanagari letters, out of all its letters. Only letters count: vowel signs, virama, anusvara and digits do not,
 * on either side. Left out of the count, per text: “quoted” text (curly quotes only, each text alone, so an opener with no closer masks
 * nothing; a text that is quoted from end to end counts whole), short Latin text in brackets after Devanagari, and code-like tokens
 * (`=VLOOKUP(...)`, `#N/A`, a lone or paired `IFERROR`; a text of nothing else, or three ALL-CAPS words in a row, counts whole). A group written in English is not allowed. Each group is judged alone, so English extras are not hidden by a Hindi body.
 */
export function languageProblem(profile: Profile, groups: Record<string, string[]>): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  for (const [name, texts] of Object.entries(groups)) {
    const letters = texts.flatMap((text) => [...counted(text)].filter((c) => /^\p{L}$/u.test(c)));
    const inScript = letters.filter((c) => pattern.test(c)).length;
    if (letters.length > 0 && inScript / letters.length < 0.5) {
      return `the ${name} is not in ${languageName(profile)}: write all of it in the ${SCRIPT_NAMES[profile.language.script]} script`;
    }
  }
  return null;
}

type Json = Record<string, any>;

/** A chapter's texts in the groups `languageProblem` judges: its title, its section headings, its running text and each extra on its own. */
export const chapterGroups = (chapter: Json): Record<string, string[]> => ({
  title: [chapter.title],
  'section headings': chapter.sections.map((s: Json) => s.heading),
  'running text': [chapter.intro, ...chapter.sections.flatMap((s: Json) => [...s.paragraphs, ...s.callouts.map((c: Json) => c.text)]), ...chapter.summary],
  ...Object.fromEntries(Object.entries(chapter.extras).map(([name, extra]) => [`extras.${name}`, prose(extra)])),
});

/** The outline's book title and its chapter titles. */
export const outlineGroups = (outline: { title: string; chapters: { title: string }[] }): Record<string, string[]> => ({
  title: [outline.title],
  'chapter titles': outline.chapters.map((c) => c.title),
});
