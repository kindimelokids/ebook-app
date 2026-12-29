import type { Profile } from '../../book-model/index.ts';
import { extrasOrdered } from '../schemas.ts';
import { asData, bookFacts } from './shared.ts';

type Outline = { title: string; chapters: { title: string }[] };

const EXTRA_WORDS: Record<string, string> = {
  tips: 'tips: exactly 3 short tips',
  worksheet: 'worksheet: exactly 1 worksheet with a title, instructions and its items (write, choose, table or draw)',
  mcqs: 'mcqs: exactly 5 multiple-choice questions, each with 2 to 4 options and the index (from 0) of the one right option as answer',
  qna: 'qna: exactly 3 questions, each with a model answer',
  checklist: 'checklist: exactly 4 statements the reader ticks to show how much they learned',
};

export const chapterPrompt = (profile: Profile, outline: Outline, chapter: number, targetWords?: number): string => {
  const extras = extrasOrdered(profile);
  return [
    'You write one chapter of a course book, as structured content.',
    ...bookFacts(profile),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `Its chapters, as JSON strings, in order: ${outline.chapters.map((c, i) => `${i + 1}. ${asData(c.title)}`).join('; ')}.`,
    `Write chapter ${chapter + 1}, titled ${asData(outline.chapters[chapter].title)}. Do not repeat what the other chapters cover.`,
    'The chapter has: a title; a one-line intro; one or more sections, each with a heading, 2 or 3 short paragraphs and any number of callouts (a "tip" or a "key-point", one sentence each); a short summary of 1 or 2 paragraphs; and its extras.',
    extras.length > 0
      ? `Its extras, and only these: ${extras.map((e) => EXTRA_WORDS[e]).join('; ')}.`
      : 'It has no extras: extras is an empty object.',
    ...(targetWords !== undefined ? [`Write about ${targetWords} words in all, counting every word of the chapter.`] : []),
    'Answer as json in the shape of the schema.',
  ].join('\n');
};
