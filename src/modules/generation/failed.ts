import type { PartRef, StoryRef } from '../book-model/index.ts';
import type { AttemptFailure } from './types.ts';

/** A part the writer is asked for: a `book-model` `PartRef`, or a picture book's story part or Let's talk and play. */
export type Ref = PartRef | StoryRef;

/** A typed failure of a step: it ends the attempt, unlike any other error, which is a crash the queue runs again. */
export class AttemptFailed extends Error {
  readonly failure: AttemptFailure;
  constructor(failure: AttemptFailure) {
    super(failure.reason);
    this.failure = failure;
  }
}

/**
 * A part as a failure reason names it, counting from 1 as the book does: "chapter 2", "case 3 of chapter 2", "the extras of chapter 2",
 * "story part 1", "Let's talk and play", "the back cover".
 */
export function partName(ref: Ref): string {
  switch (ref.kind) {
    case 'chapter':
    case 'howto-chapter':
      return `chapter ${ref.chapter + 1}`;
    case 'case':
      return `case ${ref.case + 1} of chapter ${ref.chapter + 1}`;
    case 'extras':
      return `the extras of chapter ${ref.chapter + 1}`;
    case 'story-part':
      return `story part ${ref.part + 1}`;
    case 'lets-talk-and-play':
      return "Let's talk and play";
    case 'back-cover':
      return 'the back cover';
  }
}
