import { AiTextError, type AiText } from '../ai-text/index.ts';
import type { CostRef } from '../metering/index.ts';
import type { Part, PartRef, Profile } from '../book-model/index.ts';
import { chapterGroups, countWords, languageProblem, LENGTH_TOLERANCE, outlineGroups } from './checks.ts';
import { marksCode, unmarked } from './marked-code.ts';
import { backCoverPrompt } from './prompts/back-cover.ts';
import { chapterPrompt } from './prompts/chapter.ts';
import { outlinePrompt } from './prompts/outline.ts';
import { backCoverSchema, chapterSchema, outlineSchema } from './schemas.ts';

/** The Course book's outline: its title and its chapters' titles. */
export type Outline = { title: string; chapters: { title: string }[] };

/** What the writer needs of an order: `generation`'s job spec, its `costRef`, and once written, the outline (`writePart` reads it). */
export type WriterSpec = { profile: Profile; chapterCap: number; costRef: CostRef; outline?: Outline };
export type Feedback = { targetWords?: number };
/** A part as the schema holds it, and its words counted in code. A chapter has no pictures: `images` makes them. */
export type Written = { part: Part; words: number };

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

/** Writes a Course book's outline and parts through the text-AI port. Each answer is checked against the book schema's own rules. */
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

  const course = (spec: WriterSpec): void => {
    if (spec.profile.type !== 'course-workbook') throw new WriterError('unsupported', `the writer builds only a Course book here, not ${spec.profile.type}`);
    if (!Number.isInteger(spec.chapterCap) || spec.chapterCap < 1) throw new WriterError('unsupported', `the chapter cap must be 1 or more, not ${spec.chapterCap}`);
  };

  const outline = async (spec: WriterSpec): Promise<Outline> => {
    course(spec);
    return ask<Outline>(spec, 'outline', outlinePrompt(spec.profile, spec.chapterCap), outlineSchema(), (json) => {
      if (json.chapters.length > spec.chapterCap) {
        return { problem: `the outline had ${json.chapters.length} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      }
      const problem = languageProblem(spec.profile, outlineGroups(json));
      return problem ? { problem } : null;
    });
  };

  const writePart = async (spec: WriterSpec, ref: PartRef, feedback: Feedback = {}): Promise<Written> => {
    course(spec);
    const book = spec.outline;
    if (!book) throw new WriterError('unsupported', 'write the outline first: a part is written from it');
    const { profile } = spec;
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
