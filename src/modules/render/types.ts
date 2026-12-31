import type { PartRef } from '../book-model/index.ts';
import type { StoryPlace } from '../layout/index.ts';
import type { CostRef } from '../metering/index.ts';

/**
 * A text taller than its fixed box: what it needed and what the box holds, in points (ADR 0003 Decision 5). The text is clipped to its box.
 * A picture book's story page or part title is named by its place in the content, a string (`layout`'s `StoryPlace`).
 */
export type Overflow = { partRef: PartRef | StoryPlace; neededPt: number; boxPt: number };

/** A rendered file: its bytes, its page count read from the file itself (N3), and every fixed box that overflowed. */
export type Rendered = { bytes: Uint8Array; pages: number; overflows: Overflow[] };

/** Where the engine binary and the theme's font folder are on this host. Read from the environment by `settingsFromEnv`. */
export type RenderSettings = { binaryPath: string | undefined; fontDir: string | undefined };

/** An engine the start-up check passed. Only `checkEngine` makes one; `createRender` refuses any other. */
export type Engine = { readonly binaryPath: string; readonly fontDir: string };

/** What one render is for: the cost reference metering records it against, and the picture bytes by asset id. */
export type RenderRequest = { costRef: CostRef; pictures?: ReadonlyMap<string, Uint8Array> };

/** `metering.record`'s shape, so a test can stand in for it. */
export type RecordCost = (ref: CostRef, kind: string, units: object, costMinor: number | null, at?: Date) => Promise<void>;

export type RenderOptions = {
  engine: Engine;
  /** Whether the caller holds a `db.tx` open (`db.inTx`): a render never runs inside one (ADR 0002 Decision 5, map rule 9). */
  inTx: () => boolean;
  record?: RecordCost;
  now?: () => Date;
  /** How long one render may take, its engine runs together, before it is stopped; ADR 0002 allows no step over 300 s. */
  timeoutMs?: number;
  /**
   * Makes the render's one time limit from `timeoutMs`: a signal that aborts when it passes. `AbortSignal.timeout` by default;
   * a test passes its own, so that it, not the clock, decides when the limit passes (design-principles §Determinism).
   */
  timeLimit?: (timeoutMs: number) => AbortSignal;
};
