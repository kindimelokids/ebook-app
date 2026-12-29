/** A JSON Schema (draft 2020-12) as plain data. */
export type JsonSchema = Record<string, unknown>;

export type ProfileType = 'course-workbook' | 'reference-case-book' | 'how-to-guide' | 'picture-book';
/** The types `sectionsOf` knows. The other three come with feature 05's cards (`p5-04`). */
export type BookType = 'course';
export type Kind = 'medical' | 'legal' | 'financial';

/** Schema 1.1's `profile`: fixed at the order, the same in every version of a book. */
export type Profile = {
  type: ProfileType;
  language: { code: string; script: string; direction: 'ltr' | 'rtl' };
  pagesOrdered: number;
  tier: 'basic' | 'standard' | 'premium';
  readerLevel: 'child' | 'teen' | 'adult' | 'expert';
  extrasOrdered: { tips: boolean; worksheet: boolean; mcqs: boolean; qna: boolean; checklist: boolean };
  /** A case book only. */
  caseHeadingSet?: 'medical' | 'general';
  topic: string;
  orderedAt: string;
  sensitiveTick: boolean;
  confirmedNotSensitive: boolean;
  topicCheckKinds: Kind[];
};

/** A book's content as schema 1.1 holds it. `validate` is what says a value is one. */
export type BookContent = {
  profile: Profile;
  cover: { title: string; subtitle?: string; author: string; image: { asset: string; source: string } };
  backCover: { description: string[] };
  copyrightPage: { year: number };
  disclaimerPage: unknown;
  body: Record<string, unknown>;
};

/** The place in a book a writer is asked for. Indexes count from 0 into the outline. A Course book has these two. */
export type PartRef = { kind: 'chapter'; chapter: number } | { kind: 'back-cover' };
/** What one part holds, as the schema gives it. */
export type Part = Record<string, unknown>;
/** The names of what a unit of a book holds, in the order the book shows them. */
export type SectionList = readonly string[];

export type Problem = { part: string; problem: string };
export type ValidateResult = { valid: true } | { valid: false; problems: Problem[] };
