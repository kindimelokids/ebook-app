import type { JudgeAnswer, JudgeCriterion, JudgeKind } from '../judge.ts';
import type { Adapter, AdapterRequest } from '../types.ts';

/**
 * An adapter for tests: `answer` gets the request and returns the answer, an object (sent as JSON) or a string (sent as is).
 * It may throw or wait on `signal`. No network.
 */
export function fakeAdapter(answer: (request: AdapterRequest) => unknown): Adapter {
  return async (request) => {
    const value = await answer(request);
    return {
      raw: typeof value === 'string' ? value : JSON.stringify(value),
      usage: { input: { cacheHit: 0, cacheMiss: request.prompt.length }, output: 1, reasoning: 0, model: 'fake' },
    };
  };
}

export type FakeJudgeOptions = {
  /** Fails `chapter` (from 0) on the `call`th time (from 1) it is judged: `criterion` (default `simplicity`) scores 2, the others 5. */
  fail?: { chapter: number; call: number; criterion?: JudgeCriterion }[];
  /** The kinds every chapter is said to hold. */
  kinds?: JudgeKind[];
};

/**
 * A fake of the `judge` purpose, for tests: every chapter scores 5 on all four criteria, except where `fail` says otherwise.
 * The chapter is read from the prompt's `judgeChapterLine` (a line `Chapter to judge: <n>`), and each chapter's calls are counted on their own.
 */
export function fakeJudge({ fail = [], kinds = [] }: FakeJudgeOptions = {}): Adapter {
  const calls = new Map<number, number>();
  return fakeAdapter((request): JudgeAnswer => {
    const match = /^Chapter to judge: (\d+)$/m.exec(request.prompt);
    if (!match) {
      throw new Error('the judge fake needs the prompt to carry the line "Chapter to judge: <n>".');
    }
    const chapter = Number(match[1]);
    const call = (calls.get(chapter) ?? 0) + 1;
    calls.set(chapter, call);
    const failing = fail.find((f) => f.chapter === chapter && f.call === call);
    const answer: JudgeAnswer = { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5, kinds: [...kinds], reason: 'fake: no problem found' };
    if (failing) {
      const criterion = failing.criterion ?? 'simplicity';
      answer[criterion] = 2;
      answer.reason = `fake: chapter ${chapter} failed ${criterion} on call ${call}`;
    }
    return answer;
  });
}
