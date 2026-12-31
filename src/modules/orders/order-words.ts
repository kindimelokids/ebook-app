import type { AttemptFailure, JobStatus, Stage } from '../generation/index.ts';
import { t, type Key, type Lang } from '../languages/index.ts';

/** The stages of a book being made, in order (feature-03 AC1). */
export const STAGES: readonly Stage[] = ['contents', 'chapters', 'images', 'checking', 'files', 'ready'];

/** A stage as the order's page lists it: done, in progress or to come, and its count once its total is known. */
export type StageRow = { stage: Stage; mark: 'done' | 'now' | 'next'; count?: { done: number; total: number } };

/** Each stage of a job's latest attempt, marked against the stage it is at, with the chapter and picture counts `status` gives. */
export function stageRows(progress: Pick<JobStatus, 'stage' | 'chapters' | 'images'>): StageRow[] {
  const at = STAGES.indexOf(progress.stage);
  const counts: Partial<Record<Stage, { done: number; total: number }>> = { chapters: progress.chapters, images: progress.images };
  return STAGES.map((stage, i) => {
    const count = counts[stage];
    return { stage, mark: i < at ? 'done' : i === at ? 'now' : 'next', ...(count && count.total > 0 ? { count } : {}) };
  });
}

const CHECKS = ['judge', 'sensitive', 'schema', 'counts', 'page-count', 'overflow', 'image-missing', 'free-checks'] as const;

/** The part of the book a failure names, in words; none for the whole book or a part it does not name. */
function partWords(partRef: AttemptFailure['partRef'], lang: Lang): string | null {
  if (typeof partRef !== 'object' || partRef === null) return null;
  if (partRef.kind === 'chapter') return t('order.part.chapter', lang, { n: partRef.chapter + 1 });
  if (partRef.kind === 'back-cover') return t('order.part.backCover', lang);
  return null;
}

/**
 * Why a book could not be made, in plain words in the page's language, from the failure record alone (never the model's own text):
 * what failed, the stage it stopped at, and for a check the check and the part, one sentence each.
 */
export function failureWords(failure: AttemptFailure | undefined, lang: Lang): string[] {
  if (!failure) return [];
  const lines = [t(`order.failed.kind.${failure.kind}`, lang), t('order.failed.stage', lang, { stage: t(`order.stage.${failure.stage}`, lang) })];
  if (failure.kind === 'check') {
    const check: Key = CHECKS.some((c) => c === failure.check) ? (`order.check.${failure.check}` as Key) : 'order.check.other';
    lines.push(t('order.failed.check', lang, { check: t(check, lang) }));
  }
  const part = partWords(failure.partRef, lang);
  if (part !== null) lines.push(t('order.failed.part', lang, { part }));
  return lines;
}
