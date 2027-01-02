import type { BookContent, BookType, PartRef, Profile } from '../book-model/index.ts';
import type { MakeAnswer, MakeRequest, StyleGuide } from '../images/index.ts';
import type { CheckRecord } from '../library/index.ts';
import type { Format, ImagePlace, LaidOutType } from '../layout/index.ts';
import type { CostRef } from '../metering/index.ts';
import type { Rendered, RenderRequest } from '../render/index.ts';
import type { FreeChecksContext, FreeChecksReport, JudgeReport, Marks, Overflow as CheckedOverflow, PageCounts } from '../validator/index.ts';
import type { Writer } from '../writer/index.ts';
import type { Ref } from './failed.ts';

/**
 * An order job's spec (plan §Generation interface): `imageCount` is the tier's T and `chapterCap` its K, both admin-set catalog data;
 * `author` the order's author name, required and not blank, put on the cover (feature-02 D4, feature-05 AC4-AC6, D8).
 */
export type JobSpec = {
  owner: 'orders';
  ownerRef: string;
  userId: string;
  bookId: string;
  profile: Profile;
  imageCount: number;
  chapterCap: number;
  presetId?: string | null;
  author: string;
};

/** The caller's retry and deadline policy (map A4). Kept with the job; one-attempt generation runs attempt 1 only and acts on no time. */
export type Policy = { maxAttempts: number; lateAt: Date; endAt: Date };

/** One attempt of a job, as the queue's handler runs it. */
export type AttemptJob = { jobId: string; attempt: number; spec: JobSpec };

export type Stage = 'contents' | 'chapters' | 'images' | 'checking' | 'files' | 'ready';

/**
 * Why an attempt failed: the stage it was at, what failed, and the part or the picture place it failed on. A check names the check
 * (a free check's name, `judge`, or `sensitive` for a kind the judge found) and keeps the free checks' failures; `crash` is an attempt
 * whose last crash retry was used; `save` one the library refused.
 */
export type AttemptFailure = {
  stage: Stage;
  kind: 'writer' | 'picture' | 'page-fit' | 'check' | 'crash' | 'save';
  reason: string;
  partRef?: Ref | string;
  placeRef?: string;
  check?: string;
  failures?: FreeChecksReport['failures'];
};

/**
 * A book an attempt made, within N to N+2 pages, not yet saved: its content, the version time stamped on it, the screen PDF, each
 * picture's stand-in mark by place, the regenerations each part has used (`chapter:<index>`, `back-cover`), the renders it took, and,
 * when the attempt was checked, the check record of the checks it passed.
 */
export type Made = {
  ok: true;
  content: BookContent;
  createdAt: string;
  rendered: Rendered;
  marks: Record<string, { standIn: boolean }>;
  regenerations: Record<string, number>;
  renders: number;
  checkRecord?: CheckRecord;
};

/** A part a check failed that writing it again may fix, and the failure the attempt ends with when it has no regeneration left. */
export type Rewrite = { partRef: Ref; failure: AttemptFailure };

/**
 * What the checks answer for a made book: the check record it is kept with, or the failure and the parts to write again. With no part
 * to write again (a sensitive kind, checks that cannot run, a part no writer call makes), the failure ends the attempt.
 */
export type Verdict = { checkRecord: CheckRecord } | { failure: AttemptFailure; rewrite: Rewrite[] };

/** The checks of the book an attempt made, at its `round` (0, then one more after each rewrite). */
export type Verify = (made: Made, round: number) => Promise<Verdict>;

export type AttemptResult = Made | { ok: false; failure: AttemptFailure };

/** An attempt's progress: `chapters.total` is n from the outline, `images.total` is m, both fixed once the outline is written. */
export type AttemptStatus = {
  attempt: number;
  stage: Stage;
  chapters: { done: number; total: number };
  images: { done: number; total: number };
  failure?: AttemptFailure;
};

/** A job's status (plan §Generation interface), with the failure that ended its latest attempt, once the job has ended with one (never while `state` is `running`). */
export type JobStatus = Omit<AttemptStatus, 'failure'> & {
  state: 'running' | 'succeeded' | 'ended';
  maxAttempts: number;
  late: boolean;
  endedReason?: 'attempts-failed';
  versionId?: string;
  failure?: AttemptFailure;
};

/** The job runner as `generation` uses it: its own queue, and an entry enqueued in the caller's `db.tx`. */
export type GenerationJobs = {
  defineQueue: (
    name: string,
    owner: string,
    handler: (payload: any) => Promise<void>,
    settings: { retryLimit: number; retryDelaySeconds: number; expireSeconds?: number; concurrency: number; giveUp?: (payload: any) => Promise<void> },
  ) => Promise<void>;
  enqueue: (name: string, payload: object, options?: { key?: string }) => Promise<void>;
};

/**
 * What `generation` calls, injected (A16): the clock its version time is read from, the job runner, the modules' instances an attempt
 * calls, the AI judge as `createValidator` returns it, and `validator`'s free checks, a plain function passed apart. `concurrency` is
 * how many chapters an attempt writes, pictures it makes and chapters it writes again at once (`settingsFromEnv`'s, default 6; 1 makes
 * them one after another), checked when `createGeneration` runs, at start-up.
 */
export type GenerationDeps = {
  concurrency?: number;
  now: () => number;
  jobs: GenerationJobs;
  validator: { judge: (content: BookContent, parts: readonly PartRef[] | undefined, costRef: CostRef, marks?: Marks) => Promise<JudgeReport> };
  freeChecks: (content: BookContent, pageCounts: PageCounts, overflows: readonly CheckedOverflow[], ctx: FreeChecksContext) => Promise<FreeChecksReport>;
  writer: Writer;
  images: {
    styleGuide: (bookId: string, presetId?: string | null) => Promise<StyleGuide>;
    make: (guide: StyleGuide, request: MakeRequest, costRef: CostRef) => Promise<MakeAnswer>;
  };
  layout: { imagePlaces: (type: LaidOutType, format: Format) => ImagePlace[] };
  render: (content: BookContent, format: Format, request: RenderRequest) => Promise<Rendered>;
};
