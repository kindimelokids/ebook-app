import { inTx } from '../db/index.ts';
import { pageRange, versionTime, type BookContent, type BookType, type Part, type PartRef, type ProfileType } from '../book-model/index.ts';
import type { StyleGuide } from '../images/index.ts';
import type { Overflow } from '../render/index.ts';
import { partName } from './failed.ts';
import { WriterError, type Feedback, type Outline, type Written } from '../writer/index.ts';
import { askFor, firstPlan, LEAST_CHAPTER_WORDS, MAX_RENDERS, REGENERATIONS, shortest, wordsPerPage, wordTargets, type Asked, type Measure } from './fit.ts';
import { atMost, runsOf } from './parallel.ts';
import { pictureCount, placesOf, type Place } from './places.ts';
import { concurrencyOf } from './settings.ts';
import { advance, begin, fail, step, type Progress } from './store.ts';
import { AttemptFailed, type Ref } from './failed.ts';
import { runTyped, type Picture, type TypedKind } from './typed.ts';
import type { AttemptJob, AttemptResult, GenerationDeps, Made, Stage, Verdict, Verify } from './types.ts';
import type { ImagePlace } from '../layout/index.ts';

export { partName } from './failed.ts';

/** A picture place that fails is made again this many times before the attempt fails (SPEC F6 failure modes). */
const REMAKES = 2;
const FORMAT = 'screen';
const TYPES: Record<ProfileType, BookType | TypedKind> = { 'course-workbook': 'course', 'reference-case-book': 'case', 'how-to-guide': 'how-to', 'picture-book': 'picture' };


type Chapter = Part & { title: string; sections: (Record<string, unknown> & { heading: string })[] };

const image = (picture: Picture) => ({ asset: picture.assetId, source: 'generated' as const });

/**
 * The book as schema 1.1 holds it: the writer's parts, each picture in its place (a section's with its heading as caption), the
 * copyright year read from the version time, and the order's author on the cover, which the title page, the copyright page (as holder)
 * and the back cover show (feature-05 AC4-AC6, D8).
 */
function assemble(job: AttemptJob, createdAt: string, outline: Outline, chapters: Chapter[], backCover: Part, placed: Place[], pictureOf: (place: Place) => Picture): BookContent {
  const at = (placeRef: string) => {
    const place = placed.find((p) => p.placeRef === placeRef);
    return place ? pictureOf(place) : undefined;
  };
  return {
    profile: job.spec.profile,
    cover: { title: outline.title, author: job.spec.author, image: image(at('cover')!) },
    backCover: backCover as BookContent['backCover'],
    copyrightPage: { year: Number(createdAt.slice(0, 4)) },
    disclaimerPage: null,
    body: {
      chapters: chapters.map((chapter, i) => ({
        ...chapter,
        openerImage: image(at(`chapter-opener:${i + 1}`)!),
        sections: chapter.sections.map((section, j) => {
          const picture = at(`section-figure:${i + 1}.${j + 1}`);
          return { ...section, figure: picture ? { image: image(picture), caption: section.heading } : null };
        }),
      })),
    },
  };
}

/**
 * One attempt of an order job. A case, how-to or picture book's, after its outline, is `runTyped`'s (`typed.ts`). A Course book's
 * writes the outline and every chapter, makes the book's m pictures in its one style guide, and renders the
 * screen PDF, fitted to N to N+2 pages. Given `verify`, it checks each book that fits: a part the checks fail is written again (the
 * writer's feedback its last word target), and the book fitted and checked again, while the part has a regeneration left, fit changes
 * among them (feature-04 AC18, AC19); a failure with no part to write again, or on a part with none left, ends the attempt. Each call to
 * another module is a step that a run after a crash does not run again. A typed failure ends the attempt and is recorded; any other error
 * is thrown, for the queue to run the attempt again. The chapters and the back cover are written, the pictures made, and a round of
 * rewrites written, `concurrency` at a time; each is kept in its place whatever order they finish in. A part that fails fails only
 * itself: the others under way finish and are kept, none begins after it, and its failure (the first in book order) is the attempt's.
 */
export function createAttempt(deps: GenerationDeps) {
  const { now, writer, images, layout, render, concurrency } = deps;
  const k = concurrencyOf(concurrency);
  return async function attempt(job: AttemptJob, verify?: Verify): Promise<AttemptResult> {
    if (inTx()) throw new Error('An attempt runs outside any db.tx (module map rule 9): call it from the queue, never inside a transaction.');
    const key = { jobId: job.jobId, attempt: job.attempt };
    const failed = await begin(key);
    if (failed) return { ok: false, failure: failed };
    try {
      return await run(job, verify);
    } catch (e) {
      if (e instanceof AttemptFailed) return { ok: false, failure: await fail(key, e.failure) };
      throw e;
    }
  };

  async function run(job: AttemptJob, verify: Verify | undefined): Promise<AttemptResult> {
    const { jobId, attempt, spec } = job;
    const key = { jobId, attempt };
    const costRef = { bookId: spec.bookId, jobId, attempt };
    let stage: Stage = 'contents';
    const moveTo = async (next: Stage, counts: Omit<Progress, 'stage'> = {}) => {
      stage = next;
      await advance(key, { stage, ...counts });
    };
    const asWriter = async <T>(partRef: Ref | undefined, call: () => Promise<T>): Promise<T> => {
      try {
        return await call();
      } catch (e) {
        if (!(e instanceof WriterError)) throw e;
        throw new AttemptFailed({ stage, kind: 'writer', reason: e.message, ...(partRef ? { partRef } : {}) });
      }
    };

    const { createdAt } = (await step(key, 'created-at', async () => ({ value: { createdAt: versionTime(now()) } }))).value;

    const outline = (await step(key, 'outline', async () => ({ value: await asWriter(undefined, () => writer.outline({ profile: spec.profile, chapterCap: spec.chapterCap, costRef })) }))).value;
    const n = outline.chapters.length;
    if (n > spec.chapterCap) {
      throw new AttemptFailed({ stage, kind: 'writer', reason: `the outline has ${n} chapters but at most ${spec.chapterCap} are allowed` });
    }
    // Asked once, by the first picture made, and shared by the pictures under way beside it
    let guide: Promise<StyleGuide> | undefined;
    /** The picture of `place` at its frame's size, made again up to `REMAKES` times, as the step `picture:<name>`. */
    const draw = async (frames: ReadonlyMap<string, ImagePlace>, name: string, place: Place): Promise<Picture> => {
      const made = await step<{ assetId: string; standIn: boolean }>(key, `picture:${name}`, async () => {
        const style = await (guide ??= images.styleGuide(spec.bookId, spec.presetId));
        const frame = frames.get(place.kind);
        if (!frame) throw new Error(`layout gives no frame for the place ${place.kind}`);
        let reason = '';
        for (let tries = 1; tries <= 1 + REMAKES; tries++) {
          const request = { placeRef: place.placeRef, widthPx: frame.widthPx, heightPx: frame.heightPx, description: place.description, attempt: tries, references: [] };
          const answer = await images.make(style, request, costRef);
          if (answer.ok) return { value: { assetId: answer.assetId, standIn: answer.standIn }, bytes: answer.bytes };
          reason = answer.failure.reason;
        }
        throw new AttemptFailed({ stage, kind: 'picture', placeRef: place.placeRef, reason: `the picture of ${place.placeRef} could not be made in ${1 + REMAKES} tries: ${reason}` });
      });
      return { ...made.value, bytes: made.bytes! };
    };

    const type = TYPES[spec.profile.type];
    if (!type) throw new Error(`generation makes no ${spec.profile.type} book`);
    if (type !== 'course') {
      return runTyped({ kind: type, job, key, costRef, k, createdAt, outline, deps, stage: () => stage, moveTo, asWriter, draw }, verify);
    }

    const m = pictureCount(spec.imageCount, n);
    await moveTo('chapters', { chaptersTotal: n, imagesTotal: m });

    const writing = { profile: spec.profile, chapterCap: spec.chapterCap, costRef, outline };
    const write = async (chapter: number, revision: number, feedback: Feedback): Promise<Written> => {
      const partRef: PartRef = { kind: 'chapter', chapter };
      return (await step(key, `chapter:${chapter}:${revision}`, async () => ({ value: await asWriter(partRef, () => writer.writePart(writing, partRef, feedback)) }))).value;
    };
    const planned = firstPlan(spec.profile.pagesOrdered, n);
    /** Each chapter's word target at its last write, before the writer's bias is allowed for. */
    const aims: number[] = [...planned];
    const backCoverRef: PartRef = { kind: 'back-cover' };
    let backLeft = REGENERATIONS;
    const writeBackCover = async (rewrites: number): Promise<Part> => {
      const name = rewrites === 0 ? 'back-cover' : `back-cover:${rewrites}`;
      return (await step(key, name, async () => ({ value: await asWriter(backCoverRef, () => writer.writePart(writing, backCoverRef)) }))).value.part;
    };
    // The back cover is the last part begun: one at a time, it is written after the chapters, as before
    let chaptersDone = 0;
    const firsts = await atMost(k, [...aims.keys(), null], async (chapter) => {
      if (chapter === null) return writeBackCover(0);
      const first = await write(chapter, 0, { targetWords: planned[chapter] });
      await moveTo('chapters', { chaptersDone: ++chaptersDone });
      return first;
    });
    const written = firsts.slice(0, n) as Written[];
    let backCover = firsts[n] as Part;
    const left = written.map(() => REGENERATIONS);
    /** A chapter's revision: 0 as first written, then one more at each regeneration. */
    const revision = (chapter: number) => REGENERATIONS - left[chapter];

    const frames = new Map(layout.imagePlaces(type, FORMAT).map((frame) => [frame.placeRef as string, frame]));
    // A section's picture belongs to the chapter's revision it was drawn for: a rewritten chapter's sections get pictures of their own
    const pictures = new Map<string, Picture>();
    const pictureKey = (place: Place) => (place.kind === 'section-figure' ? `${place.placeRef}@${revision(place.chapter! - 1)}` : place.placeRef);
    const pictureOf = (place: Place) => pictures.get(pictureKey(place))!;
    const makePicture = async (place: Place): Promise<void> => {
      pictures.set(pictureKey(place), await draw(frames, pictureKey(place), place));
    };
    const chapters = () => written.map((w) => w.part as Chapter);
    let placed = placesOf({ title: outline.title, chapters: chapters() }, m);
    const placeNew = async () => {
      placed = placesOf({ title: outline.title, chapters: chapters() }, m);
      await atMost(k, placed.filter((place) => !pictures.has(pictureKey(place))), makePicture);
    };
    await moveTo('images');
    await atMost(k, placed, async (place) => {
      await makePicture(place);
      await moveTo('images', { imagesDone: pictures.size });
    });

    await moveTo('checking');
    const range = pageRange(spec.profile.pagesOrdered);
    const fits = (pages: number) => pages >= range[0] && pages <= range[1];
    const measures: Measure[] = [];
    // Each fit change's word target and the words written for it, so a writer that writes long or short every time is asked accordingly
    const asked: Asked[] = [];
    const leftOf = (ref: Ref): number => (ref.kind === 'back-cover' ? backLeft : ref.kind === 'chapter' ? (left[ref.chapter] ?? 0) : 0);
    /**
     * Writes `parts` again, each spending a regeneration, `k` at a time: each run of `k` is asked its words (from `targetOf`, corrected
     * by `askFor`) from what the runs before it wrote, and kept in the order given, so no word target hangs on which call finishes first.
     * Before any rewrite has shown the writer's bias, the first chapter is written alone, so the others are asked with it. With `k` 1 each
     * chapter is asked from all the writes before it, one after another.
     */
    const writeAgain = async (parts: readonly PartRef[], targetOf: (chapter: number) => number): Promise<void> => {
      const first = asked.length === 0 && k > 1 ? parts.findIndex((ref) => ref.kind === 'chapter') : -1;
      const runs = first < 0 ? runsOf(k, parts) : [[parts[first]], ...runsOf(k, parts.filter((_, i) => i !== first))];
      for (const run of runs) {
        const asks = run.map((ref) => {
          if (ref.kind === 'back-cover') {
            backLeft--;
            return 0;
          }
          left[ref.chapter]--;
          aims[ref.chapter] = targetOf(ref.chapter);
          return askFor(aims[ref.chapter], asked);
        });
        const again = await atMost(k, run, (ref, i) => (ref.kind === 'back-cover' ? writeBackCover(REGENERATIONS - backLeft) : write(ref.chapter, revision(ref.chapter), { targetWords: asks[i] })));
        run.forEach((ref, i) => {
          if (ref.kind === 'back-cover') {
            backCover = again[i] as Part;
            return;
          }
          written[ref.chapter] = again[i] as Written;
          asked.push({ words: asks[i], got: written[ref.chapter].words });
        });
      }
    };
    /** Writes each failing part again, unless the verdict has none to write or one has no regeneration left: then the attempt fails. */
    const rewrite = async (verdict: Exclude<Verdict, { checkRecord: unknown }>): Promise<void> => {
      if (!verdict.rewrite.length) throw new AttemptFailed(verdict.failure);
      const spent = verdict.rewrite.find(({ partRef }) => leftOf(partRef) <= 0);
      if (spent) throw new AttemptFailed({ ...spent.failure, reason: `${spent.failure.reason}; ${partName(spent.partRef)} has no regeneration left` });
      await writeAgain(verdict.rewrite.map(({ partRef }) => partRef as PartRef), (chapter) => aims[chapter]);
      await placeNew();
    };
    // `fitting` counts the renders since a part was last written again for a check: a rewritten book gets the fit's renders afresh
    for (let renders = 1, fitting = 1, round = 0; ; renders++, fitting++) {
      const content = assemble(job, createdAt, outline, chapters(), backCover, placed, pictureOf);
      const shown = new Map(placed.map((p) => [pictureOf(p).assetId, pictureOf(p).bytes]));
      // Only a render that fits keeps its PDF (a step's bytes), and each one does: a book a check fails and that is written again keeps
      // one PDF per render that fit, and only the last, the book kept, is read back
      const rendered = await step<{ pages: number; overflows: Overflow[] }>(key, `render:${renders}`, async () => {
        const { bytes, pages, overflows } = await render(content, FORMAT, { costRef, pictures: shown });
        return { value: { pages, overflows }, ...(fits(pages) ? { bytes } : {}) };
      });
      const { pages, overflows } = rendered.value;
      if (fits(pages)) {
        const made: Made = {
          ok: true,
          content,
          createdAt,
          rendered: { bytes: rendered.bytes!, pages, overflows },
          marks: Object.fromEntries(placed.map((p) => [p.placeRef, { standIn: pictureOf(p).standIn }])),
          regenerations: Object.fromEntries([
            ...left.flatMap((l, i) => (l < REGENERATIONS ? [[`chapter:${i}`, REGENERATIONS - l]] : [])),
            ...(backLeft < REGENERATIONS ? [['back-cover', REGENERATIONS - backLeft]] : []),
          ]),
          renders,
        };
        if (!verify) return made;
        const verdict = await verify(made, round);
        if ('checkRecord' in verdict) return { ...made, checkRecord: verdict.checkRecord };
        await rewrite(verdict);
        round++;
        fitting = 0;
        continue;
      }
      const outside = `the book has ${pages} pages after ${fitting} renders, and must have ${range[0]} to ${range[1]}`;
      if (fitting === MAX_RENDERS) throw new AttemptFailed({ stage, kind: 'page-fit', reason: outside });
      const words = written.map((w) => w.words);
      measures.push({ words: words.reduce((a, b) => a + b, 0), pages });
      const open = words.flatMap((_, chapter) => (left[chapter] > 0 ? [chapter] : []));
      if (!open.length) throw new AttemptFailed({ stage, kind: 'page-fit', reason: `${outside}; no chapter has a regeneration left` });
      let targets: { chapter: number; targetWords: number }[];
      if (pages > range[1] && open.every((chapter) => aims[chapter] <= LEAST_CHAPTER_WORDS)) {
        // Too long with every chapter asked for its least words: those that wrote more are asked once more, and then it cannot be shorter
        const longer = open.filter((chapter) => !shortest(aims[chapter], words[chapter], revision(chapter) > 0));
        const which = open.length === n ? `its ${n} chapters are` : 'the chapters with a regeneration left are';
        if (!longer.length) throw new AttemptFailed({ stage, kind: 'page-fit', reason: `${outside}; ${which} as short as they can be` });
        targets = longer.map((chapter) => ({ chapter, targetWords: LEAST_CHAPTER_WORDS }));
      } else {
        targets = wordTargets(pages, range, wordsPerPage(measures), words, left);
        if (!targets.length) throw new AttemptFailed({ stage, kind: 'page-fit', reason: `${outside}; no chapter can be made shorter` });
      }
      const targetOf = new Map(targets.map(({ chapter, targetWords }) => [chapter, targetWords]));
      await writeAgain([...targetOf.keys()].map((chapter) => ({ kind: 'chapter', chapter })), (chapter) => targetOf.get(chapter)!);
      await placeNew();
      await moveTo('checking', { imagesDone: placed.length });
    }
  }
}
