import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiText } from '../ai-text/index.ts';
import { migrate, query } from '../db/index.ts';
import type { CostRef } from '../metering/index.ts';
import { DEFAULT_JUDGE_CONCURRENCY, judge, type Marks, type JudgeReport } from './judge.ts';
import { pageRange, schemaProblem, validate, type BookContent, type PartRef } from '../book-model/index.ts';

/**
 * A part a failure names: a chapter or the back cover as `book-model` names them, else a top-level part (`cover`, `copyrightPage`, `createdAt`),
 * `book`, the whole book, or `lets-talk-and-play`, a picture book's extras (`StoryRef`'s kind, as a string: an object would be read as a `PartRef`
 * that `generation` sends to the writer).
 */
export type FailurePart = PartRef | string;

/** The one name a `counts` and a `schema` failure in a picture book's Let's talk and play share. */
const LETS_TALK_AND_PLAY = 'lets-talk-and-play';

/** One part that fails one free check, and what the check found there. */
export type Failure = { partRef: FailurePart; check: 'schema' | 'counts' | 'page-count' | 'overflow' | 'image-missing'; detail: Record<string, unknown> };

/** The answer: `passed` exactly when no check found a failure. */
export type FreeChecksReport = { passed: boolean; failures: Failure[] };

/** The page count of each file made so far. Only the screen PDF is checked here (feature-04 AC13). */
export type PageCounts = { screen: number };

/** A fixed box a text did not fit, as `render` lists it (ADR 0003 Decision 5). */
export type Overflow = { partRef: FailurePart; neededPt: number; boxPt: number };

/** `costRef` is `metering`'s: a report is kept for the book, job and attempt it names. `createdAt` is the `Version.createdAt` the version will carry; required, and a missing or malformed one fails the `schema` check (A24). */
export type FreeChecksContext = { costRef?: CostRef; createdAt: string };

// A path, not a `new URL` of the folder: the bundler reads a `new URL` as an asset to resolve, and a folder is none.
const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Creates this module's tables. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('validator', migrations);

type Json = Record<string, any>;

const isObject = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The part of a book a `book-model` problem's path is in: "body.chapters[2].extras" is chapter 2, "backCover.description" the back cover, "body.letsTalkAndPlay.tips" Let's talk and play. */
function partOf(path: string): FailurePart {
  const chapter = /^body\.chapters\[(\d+)\]/.exec(path);
  if (chapter) return { kind: 'chapter', chapter: Number(chapter[1]) };
  if (path === 'backCover' || path.startsWith('backCover.') || path.startsWith('backCover[')) return { kind: 'back-cover' };
  if (path === 'body.letsTalkAndPlay' || /^body\.letsTalkAndPlay[.[]/.test(path)) return LETS_TALK_AND_PLAY;
  return /^[^.[]+/.exec(path)?.[0] ?? 'content';
}

/** The content against `book-model`, and the `createdAt` its year rule reads: without a good one the check fails (A24). */
function schemaFailures(content: unknown, createdAt: unknown): Failure[] {
  const failures: Failure[] = [];
  const badTime = typeof createdAt !== 'string' || schemaProblem(createdAt, { type: 'string', format: 'date-time' }) !== null;
  if (badTime) {
    failures.push({ partRef: 'createdAt', check: 'schema', detail: { part: 'createdAt', problem: 'createdAt is missing or is not a date-time, so the content cannot be checked' } });
  }
  const result = validate(content, badTime ? '' : (createdAt as string));
  if (!result.valid) {
    // One failure for each part the problems name: two rules that find fault with one part (a year below the minimum and not the year made) read as one.
    const byPart = new Map<string, string[]>();
    for (const { part, problem } of result.problems) {
      if (part !== 'createdAt') byPart.set(part, [...(byPart.get(part) ?? []), problem]);
    }
    for (const [part, problems] of byPart) failures.push({ partRef: partOf(part), check: 'schema', detail: { part, problem: problems.join('; ') } });
  }
  return failures;
}

/** How many MCQs and QnA an ordered extra holds, until the practice validator card sets the counts per book (feature-05-practice AC32 to AC34). */
const WANTED = { mcqs: 5, qna: 3 } as const;

/**
 * Each ordered MCQ or QnA list that does not hold its number, in every chapter's extras or a picture book's Let's talk and play (feature-04 AC8):
 * schema 2.0 leaves the count to the validator. An extra not ordered, missing or not a list is the `schema` check's, not counted here. A book
 * with a curriculum is not counted: its MCQs (assertion-reason items among them) and exam-format items are counted per book by the practice
 * validator card (known-issues-f05 §7 bullet 1).
 */
function countsFailures(content: unknown): Failure[] {
  if (!isObject(content) || !isObject(content.profile) || !isObject(content.body) || content.profile.curriculum !== undefined) return [];
  const ordered = isObject(content.profile.extrasOrdered) ? content.profile.extrasOrdered : {};
  const body = content.body;
  const failures: Failure[] = [];
  const count = (extras: unknown, partRef: FailurePart, path: string): void => {
    if (!isObject(extras)) return;
    for (const extra of ['mcqs', 'qna'] as const) {
      const items = extras[extra];
      if (ordered[extra] !== true || !Array.isArray(items) || items.length === WANTED[extra]) continue;
      failures.push({ partRef, check: 'counts', detail: { part: `${path}.${extra}`, extra, found: items.length, wanted: WANTED[extra] } });
    }
  };
  const chapters = Array.isArray(body.chapters) ? body.chapters : [];
  chapters.forEach((chapter: unknown, i: number) => {
    if (isObject(chapter)) count(chapter.extras, { kind: 'chapter', chapter: i }, `body.chapters[${i}].extras`);
  });
  count(body.letsTalkAndPlay, LETS_TALK_AND_PLAY, 'body.letsTalkAndPlay');
  return failures;
}

/** The screen PDF has N to N+2 pages, N the pages ordered: a count of the whole book (N3). */
function pageCountFailures(content: unknown, pageCounts: unknown): Failure[] {
  const ordered = isObject(content) && isObject(content.profile) ? content.profile.pagesOrdered : undefined;
  if (!Number.isInteger(ordered) || ordered < 1) return [];
  const [min, max] = pageRange(ordered);
  const pages = isObject(pageCounts) ? pageCounts.screen : undefined;
  if (Number.isInteger(pages) && pages >= min && pages <= max) return [];
  return [{ partRef: 'book', check: 'page-count', detail: { pages, ordered, min, max } }];
}

/** Every text that did not fit its fixed box fails, each on its own part. */
const overflowFailures = (overflows: readonly Overflow[]): Failure[] =>
  overflows.map(({ partRef, neededPt, boxPt }) => ({ partRef, check: 'overflow', detail: { neededPt, boxPt } }));

/** A picture is there when its place holds an image with an asset: one that was never made, or could not be, has none. */
const hasPicture = (image: unknown): boolean => isObject(image) && typeof image.asset === 'string' && image.asset.trim() !== '';

/**
 * Each place the Course template fills holds a made picture; a figure left `null` is an unfilled optional place, not a missing picture.
 * Only the Course places are read (cover, chapter opener, section figure); another book type's places are added when that type is.
 */
function imageFailures(content: unknown): Failure[] {
  const failures: Failure[] = [];
  const miss = (partRef: FailurePart, place: string): void => {
    failures.push({ partRef, check: 'image-missing', detail: { place } });
  };
  if (!isObject(content)) return failures;
  if (!hasPicture(isObject(content.cover) ? content.cover.image : undefined)) miss('cover', 'cover.image');
  const chapters = isObject(content.body) && Array.isArray(content.body.chapters) ? content.body.chapters : [];
  chapters.forEach((chapter: unknown, i: number) => {
    if (!isObject(chapter)) return;
    const partRef: PartRef = { kind: 'chapter', chapter: i };
    if (!hasPicture(chapter.openerImage)) miss(partRef, `body.chapters[${i}].openerImage`);
    const sections = Array.isArray(chapter.sections) ? chapter.sections : [];
    sections.forEach((section: unknown, j: number) => {
      const figure = isObject(section) ? section.figure : undefined;
      if (figure !== null && figure !== undefined && !hasPicture(isObject(figure) ? figure.image : undefined)) miss(partRef, `body.chapters[${i}].sections[${j}].figure`);
    });
  });
  return failures;
}

/**
 * The free checks that decide whether a book can be delivered: the content against `book-model` (`schema`), each ordered MCQ and QnA
 * list's number (`counts`), the screen PDF's page count within N to N+2 (`page-count`), every overflowing fixed box (`overflow`) and every picture place left empty (`image-missing`).
 * Every failing part is named, so the caller can regenerate it. When `ctx.costRef` names a book, the report is kept in `validator_reports`
 * with that book, job and attempt.
 */
export async function freeChecks(content: BookContent, pageCounts: PageCounts, overflows: readonly Overflow[], ctx: FreeChecksContext): Promise<FreeChecksReport> {
  const failures = [
    ...schemaFailures(content, ctx?.createdAt),
    ...countsFailures(content),
    ...pageCountFailures(content, pageCounts),
    ...overflowFailures(overflows),
    ...imageFailures(content),
  ];
  const report: FreeChecksReport = { passed: failures.length === 0, failures };
  const ref = ctx?.costRef;
  if (ref?.bookId !== undefined) {
    await query('insert into validator_reports (book_id, job_id, attempt, passed, failures) values ($1, $2, $3, $4, $5)', [
      ref.bookId,
      ref.jobId ?? null,
      ref.attempt ?? null,
      report.passed,
      JSON.stringify(failures),
    ]);
  }
  return report;
}

export { PASS_SCORE } from './judge.ts';
export type { ChapterJudgement, ImageJudgement, JudgeReport, Marks } from './judge.ts';

export type Validator = {
  /** Judges each chapter of `content` (or only `parts`) with the AI judge; the report is kept when `costRef` names a book. */
  judge: (content: BookContent, parts: readonly PartRef[] | undefined, costRef: CostRef, marks?: Marks) => Promise<JudgeReport>;
};

/**
 * The validator's checks that call a model, on the text-AI port `ai`. `freeChecks` needs none, so it stays a function of its own.
 * `concurrency` is the chapters `judge` asks at once (default 6; 1 asks them one after another); anything but a whole number, 1 or more, throws here.
 */
export function createValidator({ ai, concurrency = DEFAULT_JUDGE_CONCURRENCY }: { ai: AiText; concurrency?: number }): Validator {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError(`validator: concurrency must be a whole number, 1 or more; got ${String(concurrency)}.`);
  return { judge: (content, parts, costRef, marks) => judge(ai, content, parts, costRef, marks, concurrency) };
}
