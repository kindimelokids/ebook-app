import { schemaProblem, schemaProblems } from './schema-check.ts';
import bookSchemaFile from './book-schema.json' with { type: 'json' };
import type { CaseHeadingSet, Problem, SectionList, SectionsType, ValidateResult } from './types.ts';

export { versionTime } from './version-time.ts';
export { schemaProblem, schemaProblems, strictSchema, unsupportedKeyword } from './schema-check.ts';
export type { BookContent, BookType, CaseHeadingSet, ExamFormat, SectionsType, JsonSchema, Kind, Part, PartRef, Problem, Profile, ProfileType, SectionList, StoryRef, ValidateResult } from './types.ts';

type Json = Record<string, any>;

/** The book schema, schema 2.0, exactly as `book-schema.json` holds it. Read it; never change it. */
export const bookSchema: Readonly<Json> = bookSchemaFile;

/** One version's content alone is checked against `#/$defs/BookContent`, with the schema's `$defs` beside it so `$ref` still resolves. */
const contentSchema: Json = { $ref: '#/$defs/BookContent', $defs: bookSchema.$defs };

/**
 * A chapter's parts in the order the book shows them: a Course chapter's (feature-05 §B: opener, sections, summary, extras), a case
 * book's (§C, AC11: its title in a bar on the first case page, its cases, then its extras), and a how-to's (§D, AC14: its title, what you
 * will achieve, what you need, the numbered steps, common mistakes, how to check it worked, then its extras). `HowToBody`'s chapters hold
 * these keys, in this order. A picture book has no chapters: its body is its story parts, then "Let's talk and play" (§E, AC15-AC17), which
 * is `null` when no extras were ordered.
 */
const SECTIONS: Record<SectionsType, SectionList> = {
  course: ['title', 'intro', 'openerImage', 'sections', 'summary', 'extras'],
  'reference-case-book': ['titleBar', 'cases', 'extras'],
  'how-to-guide': ['title', 'achieve', 'needs', 'steps', 'mistakes', 'check', 'extras'],
  'picture-book': ['parts', 'letsTalkAndPlay'],
};

export const sectionsOf = (type: SectionsType): SectionList => SECTIONS[type];

/** A picture book's story part in the order the book shows it (feature-05 AC15): its title, on its first page, then its pages. */
export const storyPartSectionsOf = (): SectionList => ['title', 'pages'];

/**
 * A case's seven parts, by its book's heading set, in the order the case page shows them (feature-05 AC13): medical Complaints, Diagnosis,
 * Investigations, Treatment, Advice, Follow-up, Complications; general Situation, What it is, How to check, What to do, Advice, When to
 * review, What can go wrong. `CaseBody`'s `parts` holds them in this order; the heading words are the template's, in the book's language.
 */
const CASE_PARTS: Record<CaseHeadingSet, SectionList> = {
  medical: ['complaints', 'diagnosis', 'investigations', 'treatment', 'advice', 'followUp', 'complications'],
  general: ['situation', 'whatItIs', 'howToCheck', 'whatToDo', 'advice', 'whenToReview', 'whatCanGoWrong'],
};

export const casePartsOf = (set: CaseHeadingSet): SectionList => CASE_PARTS[set];

/** A case in the order its page shows it (feature-05 AC12): its title, its photo, then the set's seven parts. */
export const caseSectionsOf = (set: CaseHeadingSet): SectionList => ['title', 'photo', ...CASE_PARTS[set]];

/** Every file has N to N+2 pages (feature-05 AC2). */
export const pageRange = (pagesOrdered: number): [number, number] => [pagesOrdered, pagesOrdered + 2];

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The text of `schemaProblem`'s message, and the part it names: "the answer.body.chapters[0].title ..." is the part "body.chapters[0].title". */
const fromSchema = (message: string): Problem => {
  const path = /^(?:in the answer for \w+, )?the answer((?:\.[^\s.[]+|\[\d+\])*)/.exec(message)?.[1] ?? '';
  return { part: path.replace(/^\./, '') || 'content', problem: message };
};

/** Each table's rows have as many cells as its columns: the schema cannot compare two arrays' lengths. */
function tableProblems(node: unknown, at: string, found: Problem[]): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => tableProblems(item, `${at}[${i}]`, found));
  } else if (isObject(node)) {
    if (node.kind === 'table' && Array.isArray(node.columns) && Array.isArray(node.rows)) {
      node.rows.forEach((row: unknown, i: number) => {
        if (Array.isArray(row) && row.length !== node.columns.length) {
          found.push({ part: `${at}.rows[${i}]`, problem: `the table row has ${row.length} cells but the table has ${node.columns.length} columns` });
        }
      });
    }
    for (const [key, value] of Object.entries(node)) tableProblems(value, at ? `${at}.${key}` : key, found);
  }
}

/** A course chapter's `intro` is optional in the schema only so 1.0 documents stay valid; content of schema 1.1 and later has one in every chapter. */
function introProblems(content: Json, found: Problem[]): void {
  if (content.profile?.type !== 'course-workbook' || !Array.isArray(content.body?.chapters)) return;
  content.body.chapters.forEach((chapter: unknown, i: number) => {
    if (isObject(chapter) && chapter.intro === undefined) found.push({ part: `body.chapters[${i}].intro`, problem: `chapter ${i + 1} has no intro, which schema 1.1 requires` });
  });
}

/**
 * Whether `content` is a book's content under schema 2.0, the newest, which takes 1.x content too, with `createdAt` the version's
 * creation time. It finds what the schema says and the two rules it cannot (`book-schema.md` §What the schema does not check): a table row with as many cells as columns,
 * and `copyrightPage.year` the calendar year of `createdAt` **at the offset written in it**, the year the user who made the version saw
 * (`2027-01-01T02:00:00+05:30` is 2027 although it is still 2026 in UTC; `2026-12-31T23:30:00-05:00` is 2026). Every problem names the
 * part of the book it is in, and every problem is reported, not only the first: a schema defect in each part that has one.
 */
export function validate(content: unknown, createdAt: string): ValidateResult {
  const problems: Problem[] = [];
  for (const message of schemaProblems(content, contentSchema)) problems.push(fromSchema(message));
  if (isObject(content)) {
    introProblems(content, problems);
    tableProblems(content.body, 'body', problems);
    if (schemaProblem(createdAt, { type: 'string', format: 'date-time' })) {
      problems.push({ part: 'createdAt', problem: `createdAt "${createdAt}" is not a date-time` });
    } else if (isObject(content.copyrightPage) && Number.isInteger(content.copyrightPage.year)) {
      const year = Number(createdAt.slice(0, 4));
      if (content.copyrightPage.year !== year) {
        problems.push({ part: 'copyrightPage.year', problem: `the copyright year is ${content.copyrightPage.year} but the version was made in ${year}` });
      }
    }
  }
  return problems.length === 0 ? { valid: true } : { valid: false, problems };
}
