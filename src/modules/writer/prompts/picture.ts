import type { Profile } from '../../book-model/index.ts';
import { extrasOrdered } from '../schemas.ts';
import { asData, bookFacts, EXTRA_WORDS } from './shared.ts';

type PictureOutline = { title: string; parts: { title: string }[] };

/** The words a picture book is written in: for a young child by default (R25), else for the level the profile names. */
export const readerLine = (profile: Profile): string =>
  profile.readerLevel === 'child'
    ? 'Write for a young child, to be read aloud by a grown-up: short, simple words a young child knows, and a warm, gentle tone.'
    : `Write for ${profile.readerLevel} readers, in words they read easily.`;

/** Each extra as Let's talk and play asks for it: feature-05 AC19's numbers, once for the book, for a child and a grown-up together. */
const PICTURE_EXTRA_WORDS: Record<string, string> = {
  ...EXTRA_WORDS,
  tips: 'tips: exactly 3 short tips for the grown-up reading the book with the child',
  worksheet: 'worksheet: exactly 1 activity sheet with a title, instructions and its items, things a child draws, colours, chooses or writes (write, choose, table or draw)',
  mcqs: 'mcqs: exactly 5 multiple-choice questions about the story, each with exactly 3 options and the index (from 0) of the one right option as answer',
  qna: 'qna: exactly 3 questions to talk about, each with a model answer',
};

export const pictureOutlinePrompt = (profile: Profile, parts: number[]): string =>
  [
    "You plan a children's picture book: its title, and the titles of the short parts its story is told in, in the order they happen.",
    ...bookFacts(profile),
    readerLine(profile),
    `Plan exactly ${parts.length} parts. The parts have these numbers of pages, in order: ${parts.join(', ')}. Each part is one step of the story, and the story ends in the last part.`,
    "Keep each part title short, at most about 25 characters: it is set on the part's first page.",
    'Answer as json: {"title": <the book\'s title>, "parts": [{"title": <the part\'s title>}, ...]}.',
  ].join('\n');

/**
 * Story part `part`, `pages` pages of it: on each page one picture and 1 to 3 short sentences (feature-05 AC15), within the text zone the
 * theme gives a page, 3 lines of about 40 characters (`STYLE.md` §Story page; page-fit: 24 English words stayed within them).
 */
export const storyPartPrompt = (profile: Profile, outline: PictureOutline, part: number, pages: number): string =>
  [
    "You write one part of a children's picture book's story, as structured content.",
    ...bookFacts(profile),
    readerLine(profile),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `Its parts, as JSON strings, in order: ${outline.parts.map((p, i) => `${i + 1}. ${asData(p.title)}`).join('; ')}.`,
    `Write part ${part + 1}, titled ${asData(outline.parts[part].title)}, going on from the part before it. Do not tell what the other parts tell.`,
    `Write exactly ${pages} pages. Each page shows one large picture and has 1 to 3 short sentences under it: at most about 110 characters, about 20 words, in all.`,
    "Give each page a picture description: one sentence in English that tells the picture maker what the page's picture shows, the same characters looking the same on every page, with no words in the picture. It is not printed.",
    'Answer as json in the shape of the schema.',
  ].join('\n');

/** "Let's talk and play": the extras ordered, once, after the story's last part (feature-05 AC17, AC19), never the checklist (AC16). */
export const letsTalkAndPlayPrompt = (profile: Profile, outline: PictureOutline): string => {
  const extras = extrasOrdered(profile);
  return [
    `You write "Let's talk and play", the one section that follows the story of a children's picture book, as structured content.`,
    ...bookFacts(profile),
    readerLine(profile),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `Its parts, as JSON strings, in order: ${outline.parts.map((p) => asData(p.title)).join('; ')}.`,
    'The section helps a child and a grown-up talk about the story and play with it, once for the whole book.',
    `Its extras, and only these: ${extras.map((e) => PICTURE_EXTRA_WORDS[e]).join('; ')}.`,
    ...(profile.extrasOrdered.mcqs ? ['Give every multiple-choice question an explanation of its answer, one short sentence. The answers and explanations are printed in the answer key, not beside the questions.'] : []),
    'Answer as json in the shape of the schema.',
  ].join('\n');
};
