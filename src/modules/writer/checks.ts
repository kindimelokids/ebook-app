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

/** Text between “ ” is a quotation and is left out of the count. */
const outsideQuotes = (text: string): string => text.replace(/“[^”]*”/gu, ' ');

/**
 * A Devanagari book must be written in Devanagari: each group of texts (`groups` name them: "title", "extras.mcqs", ...)
 * is at least half Devanagari letters, out of all its letters. Only letters count: vowel signs, virama, anusvara and digits do not,
 * on either side. Text in brackets counts as written, so a few bracketed terms are allowed; text between “ ” is left out of the count,
 * so “quoted” English is allowed. A group written in English is not. Each group is judged alone, so English extras are not hidden by a Hindi body.
 */
export function languageProblem(profile: Profile, groups: Record<string, string[]>): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  for (const [name, texts] of Object.entries(groups)) {
    const letters = [...outsideQuotes(texts.join(' '))].filter((c) => /^\p{L}$/u.test(c));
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
