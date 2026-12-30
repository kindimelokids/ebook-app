import type { BookContent, BookType, PartRef, Profile } from '../book-model/index.ts';
import type { MakeAnswer, MakeRequest, StyleGuide } from '../images/index.ts';
import type { Format, ImagePlace } from '../layout/index.ts';
import type { CostRef } from '../metering/index.ts';
import type { Rendered, RenderRequest } from '../render/index.ts';
import type { Writer } from '../writer/index.ts';

/** An order job's spec (plan §Generation interface): `imageCount` is the tier's T and `chapterCap` its K, both admin-set catalog data. */
export type JobSpec = {
  owner: 'orders';
  ownerRef: string;
  userId: string;
  bookId: string;
  profile: Profile;
  imageCount: number;
  chapterCap: number;
  presetId?: string | null;
};

/** One attempt of a job, as the queue's handler runs it. */
export type AttemptJob = { jobId: string; attempt: number; spec: JobSpec };

export type Stage = 'contents' | 'chapters' | 'images' | 'checking' | 'files' | 'ready';

/** Why an attempt failed: the stage it was at, what failed, and the part or the picture place it failed on. */
export type AttemptFailure = {
  stage: Stage;
  kind: 'writer' | 'picture' | 'page-fit';
  reason: string;
  partRef?: PartRef;
  placeRef?: string;
};

/**
 * A book an attempt made, within N to N+2 pages, not yet checked or saved: its content, the version time stamped on it, the screen
 * PDF, each picture's stand-in mark by place, the regenerations each part has used (`chapter:<index>`), and the renders it took.
 */
export type Made = {
  ok: true;
  content: BookContent;
  createdAt: string;
  rendered: Rendered;
  marks: Record<string, { standIn: boolean }>;
  regenerations: Record<string, number>;
  renders: number;
};

export type AttemptResult = Made | { ok: false; failure: AttemptFailure };

/** An attempt's progress: `chapters.total` is n from the outline, `images.total` is m, both fixed once the outline is written. */
export type AttemptStatus = {
  attempt: number;
  stage: Stage;
  chapters: { done: number; total: number };
  images: { done: number; total: number };
  failure?: AttemptFailure;
};

/** What an attempt calls, injected (A16): the modules' instances and the clock its version time is read from. */
export type GenerationDeps = {
  now: () => number;
  writer: Writer;
  images: {
    styleGuide: (bookId: string, presetId?: string | null) => Promise<StyleGuide>;
    make: (guide: StyleGuide, request: MakeRequest, costRef: CostRef) => Promise<MakeAnswer>;
  };
  layout: { imagePlaces: (type: BookType, format: Format) => ImagePlace[] };
  render: (content: BookContent, format: Format, request: RenderRequest) => Promise<Rendered>;
};
