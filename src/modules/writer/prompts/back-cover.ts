import type { Profile } from '../../book-model/index.ts';
import { readerLine } from './picture.ts';
import { asData, bookFacts } from './shared.ts';

/** A book's outline as the back cover reads it: a picture book's story is in its parts, every other book's in its chapters. */
type Outline = { title: string; chapters: { title: string }[]; parts?: { title: string }[] };

/** The book as the back cover's prompt names it. */
const NAMES: Partial<Record<Profile['type'], string>> = {
  'reference-case-book': 'a reference / case book',
  'how-to-guide': 'a how-to guide',
  'picture-book': "a children's picture book",
};
const bookName = (profile: Profile): string => NAMES[profile.type] ?? 'a course book';

export const backCoverPrompt = (profile: Profile, outline: Outline): string =>
  [
    `You write the text for the back cover of ${bookName(profile)}: 3 or 4 short paragraphs that tell a reader what the book is, who it is for and what they will be able to do after it.`,
    ...bookFacts(profile),
    ...(outline.parts ? [readerLine(profile)] : []),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    outline.parts
      ? `Its story's parts, as JSON strings, in order: ${outline.parts.map((p) => asData(p.title)).join('; ')}.`
      : `Its chapters, as JSON strings, in order: ${outline.chapters.map((c) => asData(c.title)).join('; ')}.`,
    'Answer as json: {"description": [<paragraph>, ...]}.',
  ].join('\n');
