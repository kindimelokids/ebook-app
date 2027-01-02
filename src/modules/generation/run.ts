import type { BookContent } from '../book-model/index.ts';
import { addVersion } from '../library/index.ts';
import type { FreeChecksReport, JudgeReport } from '../validator/index.ts';
import { partName, type Ref } from './failed.ts';
import { end, jobOf, succeed } from './job.ts';
import { advance, fail, latest, step } from './store.ts';
import type { AttemptFailure, AttemptJob, AttemptResult, GenerationDeps, JobSpec, Made, Rewrite, Verdict, Verify } from './types.ts';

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

/**
 * A failure's part as `validator` names it: a part as `book-model` names it; a picture book's story page's text box or part's title as
 * `render` names it (`body.parts[p].pages[q]`, `body.parts[p].title`, indexes from 0), or its Let's talk and play
 * (`lets-talk-and-play`); else a top-level part or `book`, which no writer call makes.
 */
type FailurePart = FreeChecksReport['failures'][number]['partRef'];
const STORY_PLACE = /^body\.parts\[(\d+)\]\.(?:pages\[\d+\]|title)$/;

/** The part the writer writes again for a failure, or `null` for one it makes no part of: a story place is its whole story part. */
function partOf(ref: FailurePart, content: BookContent): Ref | null {
  if (typeof ref === 'object' && ref !== null) return ref;
  if (ref === 'lets-talk-and-play') return { kind: 'lets-talk-and-play' };
  const story = STORY_PLACE.exec(ref);
  if (!story) return null;
  const part = Number(story[1]);
  const pages = (content.body as { parts?: { pages: unknown[] }[] }).parts?.[part]?.pages.length ?? 0;
  return { kind: 'story-part', part, pages };
}
const sameParts = (a: Ref, b: Ref): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The free checks' failure, named by `first` (the report's first failure, or the first on one part), with all the report's failures.
 * A report whose every failure is on a part the writer makes asks for each such part to be written again; any other report is final.
 */
export function freeVerdict(free: FreeChecksReport, content: BookContent): Verdict {
  const nameOf = (ref: FailurePart): string => {
    const part = partOf(ref, content);
    return part ? partName(part) : String(ref);
  };
  const failureOf = (first: FreeChecksReport['failures'][number] | undefined): AttemptFailure => ({
    stage: 'checking',
    kind: 'check',
    check: first?.check ?? 'free-checks',
    ...(first ? { partRef: first.partRef } : {}),
    failures: free.failures,
    reason: first
      ? `the ${first.check} check failed on ${nameOf(first.partRef)}${free.failures.length > 1 ? `, with ${free.failures.length - 1} more` : ''}`
      : 'a free check failed',
  });
  const final = free.failures.find((f) => !partOf(f.partRef, content));
  if (final || !free.failures.length) return { failure: failureOf(final ?? free.failures[0]), rewrite: [] };
  const rewrite: Rewrite[] = [];
  for (const f of free.failures) {
    const partRef = partOf(f.partRef, content)!;
    if (!rewrite.some((r) => sameParts(r.partRef, partRef))) rewrite.push({ partRef, failure: failureOf(f) });
  }
  return { failure: rewrite[0].failure, rewrite };
}

/** The judge's failure: unavailable or a sensitive kind is final; each failing chapter is asked to be written again. */
function judgeVerdict(report: JudgeReport): Verdict {
  if (report.unavailable) {
    return { failure: { stage: 'checking', kind: 'check', check: 'judge', reason: `the AI judge could not finish, so the book did not pass its checks: ${report.reason ?? 'no reason given'}` }, rewrite: [] };
  }
  const sensitive = report.chapters.find((c) => c.kinds.length > 0);
  if (sensitive) {
    const reason = `the AI judge found ${partName(sensitive.partRef)} to be ${sensitive.kinds.join(' and ')}: ${NOT_OFFERED}`;
    return { failure: { stage: 'checking', kind: 'check', check: 'sensitive', partRef: sensitive.partRef, reason }, rewrite: [] };
  }
  const rewrite: Rewrite[] = report.chapters
    .filter((c) => !c.passed)
    .map((c) => ({ partRef: c.partRef, failure: { stage: 'checking', kind: 'check', check: 'judge', partRef: c.partRef, reason: `the AI judge failed ${partName(c.partRef)}: ${c.reason}` } }));
  return { failure: rewrite[0]?.failure ?? { stage: 'checking', kind: 'check', check: 'judge', reason: 'the AI judge did not pass the book' }, rewrite };
}

/**
 * The queue's handler and its last step. The handler runs the entry's attempt, which checks each book it makes with the free checks
 * (with the version time as `createdAt`) and then the AI judge (with each picture's stand-in mark), each a step a crash retry does not run
 * again, and writes a failing part again within its regenerations; it keeps the passing book with `library.addVersion`, outside any
 * `db.tx`, and marks the job succeeded with it. A failure ends the job. Any other error is thrown: a crash, which the queue runs again,
 * and whose last retry used, the last step ends the job.
 */
export function createRun({ now, validator, freeChecks }: GenerationDeps, attempt: (job: AttemptJob, verify: Verify) => Promise<AttemptResult>) {
  /** The checks of round `round` (0, then one more after each rewrite): the first round's steps keep their names from before rewrites. */
  async function check(key: Entry, spec: JobSpec, made: Made, round: number): Promise<Verdict> {
    const named = (name: string) => (round === 0 ? name : `${name}:${round}`);
    const costRef = { bookId: spec.bookId, jobId: key.jobId, attempt: key.attempt };
    const checks = async () => ({ value: await freeChecks(made.content, { screen: made.rendered.pages }, made.rendered.overflows, { costRef, createdAt: made.createdAt }) });
    const free = (await step<FreeChecksReport>(key, named('free-checks'), checks)).value;
    if (!free.passed) return freeVerdict(free, made.content);

    const judged = async () => ({ value: await validator.judge(made.content, undefined, costRef, made.marks) });
    const report = (await step<JudgeReport>(key, named('judge'), judged)).value;
    if (report.unavailable || !report.passed || report.chapters.some((c) => c.kinds.length > 0)) return judgeVerdict(report);
    return { checkRecord: { passed: true, freeChecks: free, judge: report } };
  }

  async function run(key: Entry): Promise<void> {
    const job = await jobOf(key.jobId);
    if (!job || job.state !== 'running') return;
    const made = await attempt({ ...key, spec: job.spec }, (book, round) => check(key, job.spec, book, round));
    if (!made.ok) return end(key, made.failure, now());
    const { checkRecord } = made;
    if (!checkRecord) throw new Error('generation: an attempt given its checks answered a book without a check record');

    await advance(key, { stage: 'files' });
    // A makes no disclaimer page, and a book's revision starts at 0: one another job raised is refused, as `disclaimer`
    const saved = await addVersion(job.spec.bookId, made.content, { screenPdf: made.rendered.bytes }, 'order', null, 0, {
      originRef: key,
      createdAt: made.createdAt,
      checkRecord,
    });
    if ('versionId' in saved) return succeed(key, saved.versionId, now());
    // Sealed: the job ended while this run went on (its last step ran), and that end stands
    if ('sealed' in saved) return;
    // Recorded on the attempt first, so a last step after an `end` that crashes still names the save, not a crash
    const refused: AttemptFailure = { stage: 'files', kind: 'save', reason: `the library refused the book by its ${saved.rule} rule` };
    await fail(key, refused);
    return end(key, refused, now());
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
