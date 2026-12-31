/** A JSON Schema (draft 2020-12) as plain data. */
export type JsonSchema = Record<string, unknown>;

export type ProfileType = 'course-workbook' | 'reference-case-book' | 'how-to-guide' | 'picture-book';
/**
 * The types a template is built for (`layout`'s image places, `generation`'s attempt). The case book, the how-to and the picture book
 * join when their layouts do (`p6-f05-04`, `-06`, `-07`); `sectionsOf` knows them already (`SectionsType`).
 */
export type BookType = 'course';
/** The types `sectionsOf` knows. */
export type SectionsType = BookType | 'reference-case-book' | 'how-to-guide' | 'picture-book';
export type Kind = 'medical' | 'legal' | 'financial';
/** Which seven headings a case book's cases use (feature-05 AC13, D6): medical exactly when the topic check found medical. */
export type CaseHeadingSet = 'medical' | 'general';

/** One exam format a curriculum book's syllabus list records, with its marks (schema 2.0's `ExamFormat`). */
export type ExamFormat = { format: 'mcq' | 'assertion-reason' | 'short-answer' | 'numerical' | 'case-based' | 'long-answer'; marks: number };

/** Schema 2.0's `profile`, which every 1.x profile fits: fixed at the order, the same in every version of a book. */
export type Profile = {
  type: ProfileType;
  language: { code: string; script: string; direction: 'ltr' | 'rtl' };
  pagesOrdered: number;
  tier: 'basic' | 'standard' | 'premium';
  readerLevel: 'child' | 'teen' | 'adult' | 'expert';
  extrasOrdered: { tips: boolean; worksheet: boolean; mcqs: boolean; qna: boolean; checklist: boolean };
  /** A case book only. */
  caseHeadingSet?: CaseHeadingSet;
  /** A curriculum book only (schema 2.0): a course / workbook ordered with a curriculum. Absent in every 1.x profile. */
  curriculum?: { examFormats: ExamFormat[] };
  topic: string;
  orderedAt: string;
  sensitiveTick: boolean;
  confirmedNotSensitive: boolean;
  topicCheckKinds: Kind[];
};

/**
 * A book's content as schema 2.0 holds it, which takes every 1.x document as stored. `validate` is what says a value is one. The writer
 * still writes 1.1-shaped content (`writer/schemas.ts`), until the practice put-back card.
 */
export type BookContent = {
  profile: Profile;
  cover: { title: string; subtitle?: string; author: string; image: { asset: string; source: string } };
  backCover: { description: string[] };
  copyrightPage: { year: number };
  disclaimerPage: unknown;
  body: Record<string, unknown>;
};

/**
 * The place in a book a writer is asked for. Indexes count from 0 into the outline. A Course book has a chapter and the back cover; a case
 * book has a case of a chapter (`case` equal to the chapter's case count is one more case), a chapter's extras and the back cover; a how-to
 * has a chapter, its five parts and its extras together (`howto-chapter`), and the back cover.
 */
export type PartRef =
  | { kind: 'chapter'; chapter: number }
  | { kind: 'case'; chapter: number; case: number }
  | { kind: 'extras'; chapter: number }
  | { kind: 'howto-chapter'; chapter: number }
  | { kind: 'back-cover' };
/**
 * The places of a picture book a writer is asked for: a story part, `part` counting from 0 into the outline's parts, written as exactly
 * `pages` pages (a whole-page fit may ask for more or fewer than the outline planned), and "Let's talk and play", the book's extras once.
 * Kept apart from `PartRef` until `generation` makes picture books (`p6-f05-09`): every `PartRef` but the back cover names a chapter there.
 */
export type StoryRef = { kind: 'story-part'; part: number; pages: number } | { kind: 'lets-talk-and-play' };
/** What one part holds, as the schema gives it. */
export type Part = Record<string, unknown>;
/** The names of what a unit of a book holds, in the order the book shows them. */
export type SectionList = readonly string[];

export type Problem = { part: string; problem: string };
export type ValidateResult = { valid: true } | { valid: false; problems: Problem[] };
