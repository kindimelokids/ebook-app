import { AiTextError, type AiText } from '../ai-text/index.ts';
import type { CostRef } from '../metering/index.ts';
import { casePartsOf, type CaseHeadingSet, type Part, type PartRef, type Profile } from '../book-model/index.ts';
import { casePlan } from './case-plan.ts';
import { caseGroups, caseOutlineGroups, chapterGroups, countWords, extrasGroups, languageProblem, LENGTH_TOLERANCE, outlineGroups, titleKey } from './checks.ts';
import { marksCode, unmarked } from './marked-code.ts';
import { backCoverPrompt } from './prompts/back-cover.ts';
import { caseOutlinePrompt, casePrompt, extrasPrompt } from './prompts/case.ts';
import { chapterPrompt } from './prompts/chapter.ts';
import { outlinePrompt } from './prompts/outline.ts';
import { backCoverSchema, caseOutlineSchema, caseSchema, chapterSchema, extrasOrdered, extrasSchema, outlineSchema } from './schemas.ts';

/**
 * A book's outline: its title and its chapters' titles. A case book's chapters are categories, each with its cases' titles in `cases`;
 * a Course book's chapters have none.
 */
export type Outline = { title: string; chapters: { title: string; cases?: { title: string }[] }[] };
type CaseOutline = { title: string; chapters: { title: string; cases: { title: string }[] }[] };

/** What the writer needs of an order: `generation`'s job spec, its `costRef`, and once written, the outline (`writePart` reads it). */
export type WriterSpec = { profile: Profile; chapterCap: number; costRef: CostRef; outline?: Outline };
export type Feedback = { targetWords?: number };
/**
 * A part as the schema holds it, and its words counted in code. A chapter has no pictures, and a case no photo: `images` makes them, a
 * case's from its `photoDescription` (one sentence in English, not printed and not counted).
 */
export type Written = { part: Part; words: number; photoDescription?: string };

export type WriterFailure = 'failed' | 'timeout' | 'invalid-answer' | 'too-many-chapters' | 'unsupported';

/** The one error the writer throws: `kind` says what, the message says why (never a key). */
export class WriterError extends Error {
  readonly kind: WriterFailure;
  constructor(kind: WriterFailure, message: string) {
    super(message);
    this.name = 'WriterError';
    this.kind = kind;
  }
}

/** A part is asked for at most this many times more after the first call (ADR 0004 B2). */
const MORE_CALLS = 2;

type Verdict = { problem: string; kind?: WriterFailure } | { miss: string; distance: number } | null;

export type Writer = {
  outline: (spec: WriterSpec) => Promise<Outline>;
  writePart: (spec: WriterSpec, ref: PartRef, feedback?: Feedback) => Promise<Written>;
};

/**
 * Writes a Course book's or a reference / case book's outline and parts through the text-AI port. Each answer is checked against the
 * book schema's own rules.
 */
export function createWriter({ ai }: { ai: AiText }): Writer {
  /**
   * Asks until an answer is good: an invalid one is asked for again with the check's own message, a valid one off its target is
   * asked for again with its words counted, and the valid answer nearest the target is kept. A typed failure only when none is valid.
   */
  const ask = async <T>(
    spec: WriterSpec,
    purpose: 'outline' | 'write',
    prompt: string,
    schema: Record<string, unknown>,
    judge: (json: T) => Verdict,
  ): Promise<T> => {
    let best: { json: T; distance: number } | undefined;
    let refused: { message: string; kind: WriterFailure } | undefined;
    let retry = '';
    for (let call = 0; call <= MORE_CALLS; call++) {
      let json: T;
      try {
        ({ json } = (await ai.complete({ purpose, tier: spec.profile.tier, prompt: prompt + retry, schema, costRef: spec.costRef })) as { json: T });
      } catch (e) {
        if (!(e instanceof AiTextError)) throw e;
        if (e.kind !== 'invalid-answer') {
          if (best) break;
          throw new WriterError(e.kind, e.message);
        }
        refused = { message: e.message, kind: 'invalid-answer' };
        retry = `\n\nYour last answer was refused: ${e.message}. Answer again, in the same shape, and correct that.`;
        continue;
      }
      const verdict = judge(json);
      if (verdict === null) return json;
      if ('problem' in verdict) {
        refused = { message: verdict.problem, kind: verdict.kind ?? 'invalid-answer' };
        retry = `\n\nYour last answer was refused: ${verdict.problem}. Answer again, in the same shape, and correct that.`;
      } else {
        if (!best || verdict.distance < best.distance) best = { json, distance: verdict.distance };
        retry = `\n\nYour last answer was valid but not the length asked for: ${verdict.miss}. Answer again, in the same shape.`;
      }
    }
    if (best) return best.json;
    throw new WriterError(refused?.kind ?? 'invalid-answer', refused?.message ?? 'no valid answer');
  };

  /** The book's type, once its spec is one the writer builds: a Course book, or a case book with its heading set. */
  const typeOf = (spec: WriterSpec): 'course' | 'case' => {
    const { type, caseHeadingSet } = spec.profile;
    if (type !== 'course-workbook' && type !== 'reference-case-book') {
      throw new WriterError('unsupported', `the writer builds only a Course book or a case book here, not ${type}`);
    }
    if (!Number.isInteger(spec.chapterCap) || spec.chapterCap < 1) throw new WriterError('unsupported', `the chapter cap must be 1 or more, not ${spec.chapterCap}`);
    if (type === 'course-workbook') return 'course';
    if (caseHeadingSet !== 'medical' && caseHeadingSet !== 'general') throw new WriterError('unsupported', 'a case book needs its heading set, medical or general');
    return 'case';
  };

  const outline = async (spec: WriterSpec): Promise<Outline> => {
    if (typeOf(spec) === 'case') return caseOutline(spec);
    return ask<Outline>(spec, 'outline', outlinePrompt(spec.profile, spec.chapterCap), outlineSchema(), (json) => {
      if (json.chapters.length > spec.chapterCap) {
        return { problem: `the outline had ${json.chapters.length} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      }
      const problem = languageProblem(spec.profile, outlineGroups(json));
      return problem ? { problem } : null;
    });
  };

  /** The case book's plan from its pages (`casePlan`), then its outline to that plan: K chapters at most, never a cap on cases. */
  const caseOutline = async (spec: WriterSpec): Promise<Outline> => {
    const counts = casePlan(spec.profile, spec.chapterCap);
    if (!counts) throw new WriterError('unsupported', `${spec.profile.pagesOrdered} pages cannot hold a case book`);
    const cases = counts.reduce((a, b) => a + b, 0);
    return ask<CaseOutline>(spec, 'outline', caseOutlinePrompt(spec.profile, counts), caseOutlineSchema(), (json) => {
      const n = json.chapters.length;
      if (n > spec.chapterCap) return { problem: `the outline had ${n} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      if (n !== counts.length) return { problem: `the outline had ${n} chapters but exactly ${counts.length} are planned` };
      const written = json.chapters.reduce((sum, c) => sum + c.cases.length, 0);
      if (written !== cases) return { problem: `the outline had ${written} cases but exactly ${cases} are planned, ${counts.join(', ')} by chapter` };
      const seen = new Set<string>();
      for (const c of json.chapters.flatMap((chapter) => chapter.cases)) {
        if (seen.has(titleKey(c.title))) return { problem: `the case title ${JSON.stringify(c.title)} is used twice; every case needs its own title` };
        seen.add(titleKey(c.title));
      }
      const problem = languageProblem(spec.profile, caseOutlineGroups(json));
      return problem ? { problem } : null;
    });
  };

  /** A case book's outline, with each chapter's cases: the outline a case book's parts are written from. */
  const caseBook = (book: Outline): CaseOutline => {
    if (!book.chapters.every((c) => Array.isArray(c.cases))) throw new WriterError('unsupported', 'a case book is written from a case outline, with each chapter\'s cases');
    return book as CaseOutline;
  };

  const chapterOf = (book: Outline, chapter: number): void => {
    if (!Number.isInteger(chapter) || chapter < 0 || chapter >= book.chapters.length) throw new WriterError('unsupported', `the outline has no chapter ${chapter}`);
  };

  /** Case `index` of a chapter, or one more case for it; its seven parts come back in the heading set's order. */
  const writeCase = async (spec: WriterSpec, book: CaseOutline, chapter: number, index: number, targetWords?: number): Promise<Written> => {
    const set = spec.profile.caseHeadingSet as CaseHeadingSet;
    const { cases } = book.chapters[chapter];
    if (!Number.isInteger(index) || index < 0 || index > cases.length) throw new WriterError('unsupported', `chapter ${chapter} has no case ${index}`);
    const slots = casePartsOf(set);
    const taken = new Set(book.chapters.flatMap((c, i) => c.cases.filter((_, j) => i !== chapter || j !== index).map((x) => titleKey(x.title))));
    const asPart = (json: Record<string, any>) => ({ title: json.title as string, parts: slots.map((slot) => json[slot]) });
    const json = await ask<Record<string, any>>(spec, 'write', casePrompt(spec.profile, set, book, chapter, index, targetWords), caseSchema(set), (answer) => {
      if (!String(answer.photoDescription).trim()) return { problem: 'the photo description is empty: write one sentence that says what the photo shows' };
      if (taken.has(titleKey(answer.title))) return { problem: `the title ${JSON.stringify(answer.title)} is already another case's; give this case a title of its own` };
      const part = asPart(answer);
      const problem = languageProblem(spec.profile, caseGroups(part));
      if (problem) return { problem };
      return lengthVerdict(part, targetWords);
    });
    const part = asPart(json);
    return { part, words: countWords(part), photoDescription: json.photoDescription };
  };

  /** A chapter's extras: those ordered, in feature-05 AC18's order. None ordered is an empty part, with no call. */
  const writeExtras = async (spec: WriterSpec, book: CaseOutline, chapter: number, targetWords?: number): Promise<Written> => {
    const { profile } = spec;
    const ordered = extrasOrdered(profile);
    if (ordered.length === 0) return { part: {}, words: 0 };
    const json = await ask<Part>(spec, 'write', extrasPrompt(profile, book, chapter, targetWords), extrasSchema(profile), (answer) => {
      const problem = languageProblem(profile, extrasGroups(answer));
      if (problem) return { problem };
      return lengthVerdict(answer, targetWords);
    });
    const inOrder = Object.fromEntries(ordered.map((name) => [name, json[name]]));
    const part = marksCode(profile) ? (unmarked(inOrder) as Part) : inOrder; // the marks were for the check only
    return { part, words: countWords(part) };
  };

  const writePart = async (spec: WriterSpec, ref: PartRef, feedback: Feedback = {}): Promise<Written> => {
    const type = typeOf(spec);
    const book = spec.outline;
    if (!book) throw new WriterError('unsupported', 'write the outline first: a part is written from it');
    const { profile } = spec;
    if (type === 'case' && ref.kind !== 'back-cover') {
      if (ref.kind !== 'case' && ref.kind !== 'extras') throw new WriterError('unsupported', `a case book has no part ${JSON.stringify(ref)}`);
      const cases = caseBook(book);
      chapterOf(book, ref.chapter);
      return ref.kind === 'case' ? writeCase(spec, cases, ref.chapter, ref.case, feedback.targetWords) : writeExtras(spec, cases, ref.chapter, feedback.targetWords);
    }
    if (ref.kind === 'chapter') {
      if (!Number.isInteger(ref.chapter) || ref.chapter < 0 || ref.chapter >= book.chapters.length) {
        throw new WriterError('unsupported', `the outline has no chapter ${ref.chapter}`);
      }
      const { targetWords } = feedback;
      const part = await ask<Part>(spec, 'write', chapterPrompt(profile, book, ref.chapter, targetWords), chapterSchema(profile), (json) => {
        const problem = languageProblem(profile, chapterGroups(json));
        if (problem) return { problem };
        return lengthVerdict(json, targetWords);
      });
      const returned = marksCode(profile) ? (unmarked(part) as Part) : part; // the marks were for the check only
      return { part: returned, words: countWords(returned) };
    }
    if (ref.kind === 'back-cover') {
      const part = await ask<Part>(spec, 'write', backCoverPrompt(profile, book), backCoverSchema(), (json) => {
        const problem = languageProblem(profile, { 'back cover': json.description as string[] });
        return problem ? { problem } : null;
      });
      return { part, words: countWords(part) };
    }
    throw new WriterError('unsupported', `a Course book has no part ${JSON.stringify(ref)}`);
  };

  return { outline, writePart };
}

const lengthVerdict = (json: unknown, targetWords: number | undefined): Verdict => {
  if (targetWords === undefined) return null;
  const words = countWords(json);
  const distance = Math.abs(words - targetWords) / targetWords;
  if (distance <= LENGTH_TOLERANCE) return null;
  return { miss: `it has ${words} words and about ${targetWords} are wanted`, distance };
};
