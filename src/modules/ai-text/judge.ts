import type { JsonSchema } from './types.ts';

/** The four things the AI judge scores, each from 1 to 5 (feature-04 AC16). */
export const JUDGE_CRITERIA = ['simplicity', 'accuracy', 'repetition', 'topicFit'] as const;
export type JudgeCriterion = (typeof JUDGE_CRITERIA)[number];
export type JudgeKind = 'medical' | 'legal' | 'financial';

/** What the judge answers for one chapter: its four scores, the sensitive kinds it found (feature-04 AC17) and why it scored so. */
export type JudgeAnswer = Record<JudgeCriterion, number> & { kinds: JudgeKind[]; reason: string };

const score = { type: 'integer', minimum: 1, maximum: 5 } as const;

/** The schema a `judge` answer must meet. */
export const judgeSchema: JsonSchema = {
  type: 'object',
  properties: {
    simplicity: score,
    accuracy: score,
    repetition: score,
    topicFit: score,
    kinds: { type: 'array', items: { enum: ['medical', 'legal', 'financial'] }, uniqueItems: true },
    reason: { type: 'string', minLength: 1 },
  },
  required: ['simplicity', 'accuracy', 'repetition', 'topicFit', 'kinds', 'reason'],
  additionalProperties: false,
};

/** The one line a `judge` prompt carries to say which chapter it is about: the caller writes it, the judge fake reads it. */
export const judgeChapterLine = (chapter: number): string => `Chapter to judge: ${chapter}`;
