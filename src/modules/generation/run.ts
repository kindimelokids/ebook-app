import { addVersion, type CheckRecord } from '../library/index.ts';
import type { FreeChecksReport, JudgeReport } from '../validator/index.ts';
import { end, jobOf, succeed } from './job.ts';
import { advance, latest, step } from './store.ts';
import type { AttemptFailure, AttemptJob, AttemptResult, GenerationDeps, JobSpec, Made } from './types.ts';

/** The queue every attempt runs on (map row `generation`). */
export const QUEUE = 'generation.attempts';

/**
 * ADR 0002 §Queues: 2 crash retries, at once, each resuming the same attempt from its last finished step; an attempt that runs an hour
 * has crashed; two books at once. Attempts beyond the first are the caller's policy (map A4), never a retry of this queue.
 */
export const QUEUE_SETTINGS = { retryLimit: 2, retryDelaySeconds: 0, expireSeconds: 3600, concurrency: 2 } as const;

/** A queue entry: ids only, never content. */
export type Entry = { jobId: string; attempt: number };

/** Books on these topics need a disclaimer page, which milestone A does not make (`p6-f04-05` replaces this refusal). */
const NOT_OFFERED = 'books on medical, legal or financial topics are not offered yet';

const chapterName = (partRef: unknown): string =>
  typeof partRef === 'object' && partRef !== null && 'chapter' in partRef ? `chapter ${Number((partRef as { chapter: number }).chapter) + 1}` : 'a part';

/** A failing check of the book, or the check record a passing book is kept with. */
type Checked = { failure: AttemptFailure } | { checkRecord: CheckRecord };

/**
 * The queue's handler and its last step. The handler runs the entry's attempt, then the free checks (with the version time as
 * `createdAt`) and the AI judge (with each picture's stand-in mark), each a step a crash retry does not run again; it keeps a passing
 * book with `library.addVersion`, outside any `db.tx`, and marks the job succeeded with it. A failure ends the job. Any other error is
 * thrown: a crash, which the queue runs again, and whose last retry used, the last step ends the job.
 */
export function createRun({ now, validator, freeChecks }: GenerationDeps, attempt: (job: AttemptJob) => Promise<AttemptResult>) {
  async function check(key: Entry, spec: JobSpec, made: Made): Promise<Checked> {
    const costRef = { bookId: spec.bookId, jobId: key.jobId, attempt: key.attempt };
    const checks = async () => ({ value: await freeChecks(made.content, { screen: made.rendered.pages }, made.rendered.overflows, { costRef, createdAt: made.createdAt }) });
    const free = (await step<FreeChecksReport>(key, 'free-checks', checks)).value;
    if (!free.passed) {
      const [first] = free.failures;
      const named = first ? `the ${first.check} check failed${typeof first.partRef === 'object' ? ` on ${chapterName(first.partRef)}` : ` on ${first.partRef}`}` : 'a free check failed';
      return {
        failure: {
          stage: 'checking',
          kind: 'check',
          check: first?.check ?? 'free-checks',
          ...(first ? { partRef: first.partRef } : {}),
          failures: free.failures,
          reason: `${named}${free.failures.length > 1 ? `, with ${free.failures.length - 1} more` : ''}`,
        },
      };
    }

    const judged = async () => ({ value: await validator.judge(made.content, undefined, costRef, made.marks) });
    const report = (await step<JudgeReport>(key, 'judge', judged)).value;
    if (report.unavailable) {
      return { failure: { stage: 'checking', kind: 'check', check: 'judge', reason: `the AI judge could not finish, so the book did not pass its checks: ${report.reason ?? 'no reason given'}` } };
    }
    const sensitive = report.chapters.find((c) => c.kinds.length > 0);
    if (sensitive) {
      return {
        failure: {
          stage: 'checking',
          kind: 'check',
          check: 'sensitive',
          partRef: sensitive.partRef,
          reason: `the AI judge found ${chapterName(sensitive.partRef)} to be ${sensitive.kinds.join(' and ')}: ${NOT_OFFERED}`,
        },
      };
    }
    if (!report.passed) {
      const failing = report.chapters.find((c) => !c.passed);
      return {
        failure: {
          stage: 'checking',
          kind: 'check',
          check: 'judge',
          ...(failing ? { partRef: failing.partRef } : {}),
          reason: failing ? `the AI judge failed ${chapterName(failing.partRef)}: ${failing.reason}` : 'the AI judge did not pass the book',
        },
      };
    }
    return { checkRecord: { passed: true, freeChecks: free, judge: report } };
  }

  async function run(key: Entry): Promise<void> {
    const job = await jobOf(key.jobId);
    if (!job || job.state !== 'running') return;
    const made = await attempt({ ...key, spec: job.spec });
    if (!made.ok) return end(key, made.failure, now());
    const checked = await check(key, job.spec, made);
    if ('failure' in checked) return end(key, checked.failure, now());

    await advance(key, { stage: 'files' });
    // A makes no disclaimer page, and a book's revision starts at 0: one another job raised is refused, as `disclaimer`
    const saved = await addVersion(job.spec.bookId, made.content, { screenPdf: made.rendered.bytes }, 'order', null, 0, {
      originRef: key,
      createdAt: made.createdAt,
      checkRecord: checked.checkRecord,
    });
    if ('versionId' in saved) return succeed(key, saved.versionId, now());
    // Sealed: the job ended while this run went on (its last step ran), and that end stands
    if ('sealed' in saved) return;
    return end(key, { stage: 'files', kind: 'save', reason: `the library refused the book by its ${saved.rule} rule` }, now());
  }

  /** The last step, once the last crash retry is used: the failure the attempt recorded, or a crash at the stage it reached. */
  async function giveUp(key: Entry): Promise<void> {
    const progress = await latest(key.jobId);
    const failure: AttemptFailure = progress?.failure ?? {
      stage: progress?.stage ?? 'contents',
      kind: 'crash',
      reason: `the attempt stopped on an error at every try, and its ${QUEUE_SETTINGS.retryLimit} crash retries are used`,
    };
    await end(key, failure, now());
  }

  return { run, giveUp };
}
