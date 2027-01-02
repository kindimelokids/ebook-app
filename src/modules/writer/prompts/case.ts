import { casePartsOf, type CaseHeadingSet, type Profile } from '../../book-model/index.ts';
import { CASE_CHAPTER_TITLE_MAX, CASE_TABLE_PART, CASE_TABLE_SHAPE } from '../checks.ts';
import { marksCode } from '../marked-code.ts';
import { extrasOrdered } from '../schemas.ts';
import { asData, bookFacts, EXTRA_WORDS, markingLine } from './shared.ts';

type CaseOutline = { title: string; chapters: { title: string; cases: { title: string }[] }[] };

/** Each slot as the prompt names it: the heading the page shows (feature-05 AC13), and what goes under it. */
const SLOTS: Record<string, { heading: string; holds: string }> = {
  complaints: { heading: 'Complaints', holds: 'what the person feels and notices, as they would say it' },
  diagnosis: { heading: 'Diagnosis', holds: 'the likely condition, and how it is told apart from others like it' },
  investigations: { heading: 'Investigations', holds: 'the tests that confirm it or rule out others' },
  treatment: { heading: 'Treatment', holds: 'medicines with their doses, and other measures; it may be a table, as said below' },
  advice: { heading: 'Advice', holds: 'what the reader does day to day' },
  followUp: { heading: 'Follow-up', holds: 'when to be seen again, and what is looked at then' },
  complications: { heading: 'Complications', holds: 'the danger signs, and what can follow if nothing is done' },
  situation: { heading: 'Situation', holds: 'what the reader meets or notices' },
  whatItIs: { heading: 'What it is', holds: 'what is behind it, in plain words' },
  howToCheck: { heading: 'How to check', holds: 'how to confirm it, step by step' },
  whatToDo: { heading: 'What to do', holds: 'the steps that put it right, as a "list", one step an item, in the order they are done' },
  whenToReview: { heading: 'When to review', holds: 'when to look at it again, and what to look for' },
  whatCanGoWrong: { heading: 'What can go wrong', holds: 'the warning signs, and when to call an expert' },
};

/**
 * Each part's room on the case page, in lines, by its place in the set (`prototypes/page-fit/README.md` §AC3: 4, 2, 3, 5, 4, 2, 3).
 * A line budget, not a word count: a part holds fewer words as a list than as a paragraph, since each list item starts a new line.
 */
const LINES = [4, 2, 3, 5, 4, 2, 3];
const WORDS_PER_LINE = 13;

/**
 * The one table a case may hold (`checks.ts` `CASE_TABLE_PART`): its page prints each row as a numbered line, the dose in bold, with no
 * header (style-spec §Case page, row 4). Columns named "Dose" and "Note" print bare; any other column's name is printed before each of
 * its cells (layout's case template), so a dose is never told from another by a name the page does not show.
 */
const TABLE_RULE = [
  `Only the ${SLOTS[CASE_TABLE_PART].heading} part may hold a "table", and then ${CASE_TABLE_SHAPE}. One row is one medicine or measure, with one dose.`,
  'Name the second column "Dose" and the third "Note", in the book\'s language.',
  "Those two names are not printed: each row prints as one numbered line, the dose in bold, so a dose or a note must make sense without its column's name.",
  'A column under any other name has its name printed before each of its cells.',
  'No two columns may hold doses (no "adult dose" and "child dose" columns, no "before" and "after" columns): give a child\'s dose a row of its own, its first cell saying so ("Paracetamol, child").',
].join(' ');

const quoted = (titles: string[]): string => titles.map(asData).join('; ');

export const caseOutlinePrompt = (profile: Profile, counts: number[]): string =>
  [
    'You plan a reference / case book: its title, and its chapters, each one category of cases, with the title of every case in it.',
    ...bookFacts(profile),
    `Plan exactly ${counts.length} chapters, each a category a reader would look a case up by, and ${counts.reduce((a, b) => a + b, 0)} cases in all, one case to a page. Give the chapters these numbers of cases, in order: ${counts.join(', ')}.`,
    'Each case is one condition, problem or situation within the topic. No two cases in the book have the same title.',
    `Each chapter's title is at most ${CASE_CHAPTER_TITLE_MAX} characters, spaces included: it is printed in a band at the top of each of its case pages.`,
    'Answer as json: {"title": <the book\'s title>, "chapters": [{"title": <the category\'s title>, "cases": [{"title": <the case\'s title>}, ...]}, ...]}.',
  ].join('\n');

/** Case `index` of chapter `chapter`, or, with `index` equal to the chapter's case count, one more case for it with a new title. */
export const casePrompt = (profile: Profile, set: CaseHeadingSet, outline: CaseOutline, chapter: number, index: number, targetWords?: number): string => {
  const category = outline.chapters[chapter];
  const isNew = index === category.cases.length;
  return [
    'You write one case of a reference / case book, as structured content. A case fills exactly one page.',
    ...bookFacts(profile),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `Its chapters are categories of cases. This case is in chapter ${chapter + 1}, ${asData(category.title)}, whose cases are, as JSON strings: ${quoted(category.cases.map((c) => c.title))}.`,
    isNew
      ? `Write one more case for this chapter. Give it a new title, none of the titles already in the book, which are, as JSON strings: ${quoted(outline.chapters.flatMap((c) => c.cases.map((x) => x.title)))}.`
      : `Write the case titled ${asData(category.cases[index].title)}. Do not repeat what the other cases cover.`,
    'The case has its title, a photo description, and seven parts, each one or more blocks: a "paragraph" or a "list" of short items.',
    `Keep each part within its lines. A full line holds about ${WORDS_PER_LINE} words, and each list item starts a new line. The parts, in this order:`,
    ...casePartsOf(set).map((slot, i) => `- ${slot}, under the heading "${SLOTS[slot].heading}": ${SLOTS[slot].holds}; at most ${LINES[i]} lines.`),
    ...(casePartsOf(set).includes(CASE_TABLE_PART) ? [TABLE_RULE] : []),
    "The photo description is one sentence that tells the picture maker what the case's photo shows. It is not printed in the book: write it in English, with no names and no words in the picture.",
    ...(targetWords !== undefined ? [`Write about ${targetWords} words in all, counting every word of the case's title and parts.`] : []),
    'Answer as json in the shape of the schema.',
  ].join('\n');
};

export const extrasPrompt = (profile: Profile, outline: CaseOutline, chapter: number, targetWords?: number): string => {
  const extras = extrasOrdered(profile);
  const category = outline.chapters[chapter];
  return [
    'You write the extras that close one chapter of a reference / case book, as structured content.',
    ...bookFacts(profile),
    ...(marksCode(profile) ? [markingLine(profile)] : []),
    `The book's title, as a JSON string: ${asData(outline.title)}.`,
    `This is chapter ${chapter + 1}, ${asData(category.title)}, a category whose cases are, as JSON strings: ${quoted(category.cases.map((c) => c.title))}.`,
    'The extras help the reader learn and test what these cases teach. Do not repeat what the other chapters cover.',
    `The extras, and only these: ${extras.map((e) => EXTRA_WORDS[e]).join('; ')}.`,
    ...(profile.extrasOrdered.mcqs ? ['Give every multiple-choice question an explanation of its answer, one sentence. The answers and explanations are printed in the answer key, not beside the questions.'] : []),
    ...(targetWords !== undefined ? [`Write about ${targetWords} words in all, counting every word of the extras.`] : []),
    'Answer as json in the shape of the schema.',
  ].join('\n');
};
