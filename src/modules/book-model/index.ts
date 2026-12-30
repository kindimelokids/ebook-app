import { schemaProblem, schemaProblems } from './schema-check.ts';
import bookSchemaFile from './book-schema.json' with { type: 'json' };
import type { BookType, Problem, SectionList, ValidateResult } from './types.ts';

export { versionTime } from './version-time.ts';
export { schemaProblem, schemaProblems, strictSchema, unsupportedKeyword } from './schema-check.ts';
export type { BookContent, BookType, JsonSchema, Kind, Part, PartRef, Problem, Profile, ProfileType, SectionList, ValidateResult } from './types.ts';

type Json = Record<string, any>;

/** The book schema, schema 1.1, exactly as `book-schema.json` holds it. Read it; never change it. */
export const bookSchema: Readonly<Json> = bookSchemaFile;

/** One version's content alone is checked against `#/$defs/BookContent`, with the schema's `$defs` beside it so `$ref` still resolves. */
const contentSchema: Json = { $ref: '#/$defs/BookContent', $defs: bookSchema.$defs };

/** A unit's parts in the order the book shows them (feature-05 §B for a Course chapter: opener, sections, summary, extras). */
const SECTIONS: Record<BookType, SectionList> = {
  course: ['title', 'intro', 'openerImage', 'sections', 'summary', 'extras'],
};

export const sectionsOf = (type: BookType): SectionList => SECTIONS[type];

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

/** A course chapter's `intro` is optional in the schema only so 1.0 documents stay valid; schema 1.1 content has one in every chapter. */
function introProblems(content: Json, found: Problem[]): void {
  if (content.profile?.type !== 'course-workbook' || !Array.isArray(content.body?.chapters)) return;
  content.body.chapters.forEach((chapter: unknown, i: number) => {
    if (isObject(chapter) && chapter.intro === undefined) found.push({ part: `body.chapters[${i}].intro`, problem: `chapter ${i + 1} has no intro, which schema 1.1 requires` });
  });
}

/**
 * Whether `content` is a book's content under schema 1.1, with `createdAt` the version's creation time. It finds what the schema
 * says and the two rules it cannot (`book-schema.md` §What the schema does not check): a table row with as many cells as columns,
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
