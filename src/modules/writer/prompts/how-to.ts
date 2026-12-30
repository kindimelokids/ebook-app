import type { Profile } from '../../book-model/index.ts';
import { stepsFor, STEP_WORDS } from '../howto-plan.ts';
import { marksCode } from '../marked-code.ts';
import { extrasOrdered } from '../schemas.ts';
import { asData, bookFacts, EXTRA_WORDS, markingLine } from './shared.ts';

type Outline = { title: string; chapters: { title: string }[] };

export const howToOutlinePrompt = (profile: Profile, chapters: number): string =>
  [
    'You plan a how-to guide: its title and the titles of its chapters, each one task the reader carries out, in the order they do them.',
    ...bookFacts(profile),
    `Plan exactly ${chapters} chapters. Each chapter is one task with its own steps, and builds on the one before.`,
    'Keep each chapter title short, at most about 30 characters: it is set large, in a band of two lines.',
    'Answer as json: {"title": <the book\'s title>, "chapters": [{"title": <the chapter\'s title>}, ...]}.',
  ].join('\n');

/**
 * Chapter `chapter` of a how-to: its title, its five parts under the template's headings (feature-05 AC14), each within the room the
 * theme gives it (style-spec §Fit rules for the generator), and its extras. `targetWords` is the chapter's target, its steps' count too.
 */
export const howToPrompt = (profile: Profile, outline: Outline, chapter: number, targetWords: number): string => {
  const extras = extrasOrdered(profile);
  return [
    'You write one chapter of a how-to guide, as structured content.',
    ...bookFacts(profile),
    ...(marksCode(profile) ? [markingLine(profile)] : []),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `Its chapters, as JSON strings, in order: ${outline.chapters.map((c, i) => `${i + 1}. ${asData(c.title)}`).join('; ')}.`,
    `Write chapter ${chapter + 1}, titled ${asData(outline.chapters[chapter].title)}. Do not repeat what the other chapters cover.`,
    'The chapter has its title and these five parts, in this order:',
    '- achieve, under the heading "What you will achieve": one short paragraph, about 30 words, on what the reader will have done by the end.',
    '- needs, under the heading "What you need": about 4 items, each one short line of about 30 characters.',
    `- steps, under the heading "Steps": about ${stepsFor(profile, targetWords)} steps, in the order the reader carries them out, each a title of one short line and text of 2 or 3 lines, about ${STEP_WORDS} words. Do not number the steps: the book numbers them. Give each step a figure description: one sentence in English that tells the picture maker what the step's picture shows, with no names and no words in the picture. It is not printed.`,
    '- mistakes, under the heading "Common mistakes": 3 items, each at most 2 lines.',
    '- check, under the heading "How to check it worked": one short paragraph of 2 or 3 lines.',
    extras.length > 0 ? `Then its extras, and only these: ${extras.map((e) => EXTRA_WORDS[e]).join('; ')}.` : 'It has no extras: extras is an empty object.',
    ...(profile.extrasOrdered.mcqs ? ['Give every multiple-choice question an explanation of its answer, one sentence. The answers and explanations are printed in the answer key, not beside the questions.'] : []),
    `Write about ${targetWords} words in all, counting every word of the chapter's title, its five parts and its extras; the figure descriptions do not count.`,
    'Answer as json in the shape of the schema.',
  ].join('\n');
};
