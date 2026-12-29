import type { Profile } from '../book-model/index.ts';
import { languageName } from './prompts/shared.ts';

/** How far from a target word count a part may be and still count as met, as a share of the target. */
export const LENGTH_TOLERANCE = 0.2;

/** The words of a part, counted in code: every string in it, split on white space. */
export function countWords(part: unknown): number {
  if (typeof part === 'string') return part.split(/\s+/).filter(Boolean).length;
  if (Array.isArray(part)) return part.reduce((n: number, item) => n + countWords(item), 0);
  if (part !== null && typeof part === 'object') return Object.values(part).reduce((n: number, item) => n + countWords(item), 0);
  return 0;
}

/** The scripts a book's language can be checked by; a script not here is not checked (the other seven languages come with feature 12). */
const SCRIPT_PATTERNS: Record<string, RegExp> = { Deva: /\p{Script=Devanagari}/u };

/** A Devanagari book's running text must be mostly Devanagari letters: terms in brackets and “quoted” English are allowed, a whole English answer is not. */
export function languageProblem(profile: Profile, running: string[]): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  const text = running.join(' ');
  const letters = [...text.matchAll(/\p{L}/gu)].length;
  const inScript = [...text].filter((c) => pattern.test(c)).length;
  if (letters === 0 || inScript / letters >= 0.5) return null;
  return `the running text is not in ${languageName(profile)}: write all of it in the ${profile.language.script === 'Deva' ? 'Devanagari' : profile.language.script} script`;
}

type Json = Record<string, any>;

/** What a chapter's reader reads as running text: its intro, paragraphs, callouts and summary. */
export const chapterRunningText = (chapter: Json): string[] => [
  chapter.intro,
  ...chapter.sections.flatMap((s: Json) => [...s.paragraphs, ...s.callouts.map((c: Json) => c.text)]),
  ...chapter.summary,
];
