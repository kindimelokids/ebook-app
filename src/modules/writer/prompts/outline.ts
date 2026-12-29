import type { Profile } from '../../book-model/index.ts';
import { bookFacts } from './shared.ts';

/** The chapter count asked for: a chapter to about every 7 pages (`p4-08`'s planned chapters), never over the cap. */
export const suggestedChapters = (profile: Profile, cap: number): number => Math.max(1, Math.min(cap, Math.round(profile.pagesOrdered / 7)));

export const outlinePrompt = (profile: Profile, cap: number): string =>
  [
    'You plan a course book: a title and the titles of its chapters, in the order a reader should take them.',
    ...bookFacts(profile),
    `Plan about ${suggestedChapters(profile, cap)} chapters, and at most ${cap}. Each chapter builds on the one before and covers one part of the topic.`,
    'Answer as json: {"title": <the book\'s title>, "chapters": [{"title": <the chapter\'s title>}, ...]}.',
  ].join('\n');
