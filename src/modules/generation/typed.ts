import { pageRange, type BookContent, type Part } from '../book-model/index.ts';
import type { ImagePlace, LaidOutType } from '../layout/index.ts';
import type { CostRef } from '../metering/index.ts';
import type { Overflow } from '../render/index.ts';
import type { Feedback, Outline, Written } from '../writer/index.ts';
import { AttemptFailed, type Ref } from './failed.ts';
import { askFor, howToFit, MAX_RENDERS, REGENERATIONS, shortest, wordsPerPage, wordTargets, type Asked, type Measure } from './fit.ts';
import { atMost, runsOf } from './parallel.ts';
import { typedPlaces, type Place, type TypedBook } from './places.ts';
import { step, type Progress } from './store.ts';
import type { AttemptJob, AttemptResult, GenerationDeps, Made, Stage, Verdict, Verify } from './types.ts';

/** The types an attempt makes besides a Course book, and the template `layout` lays each out with. */
export type TypedKind = 'case' | 'how-to' | 'picture';
export const LAYOUT_TYPE: Record<TypedKind, LaidOutType> = { case: 'reference-case-book', 'how-to': 'how-to-guide', picture: 'picture-book' };

const FORMAT = 'screen';

/** A picture made: its asset, whether it is a stand-in, and its bytes, which the render is given. */
export type Picture = { assetId: string; standIn: boolean; bytes: Uint8Array };

/** What `attempt.ts` gives a case, how-to or picture book's attempt: the job, its written outline and the steps it shares with a Course book's. */
export type TypedContext = {
  kind: TypedKind;
  job: AttemptJob;
  key: { jobId: string; attempt: number };
  costRef: CostRef;
  k: number;
  createdAt: string;
  outline: Outline;
  deps: GenerationDeps;
  stage: () => Stage;
  moveTo: (next: Stage, counts?: Omit<Progress, 'stage'>) => Promise<void>;
  asWriter: <T>(partRef: Ref | undefined, call: () => Promise<T>) => Promise<T>;
  /** Makes the picture of `place` as the step `picture:<name>`, at its frame's size. */
  draw: (frames: ReadonlyMap<string, ImagePlace>, name: string, place: Place) => Promise<Picture>;
};

type Chapter = Part & { title: string };
type Step = { title: string; text: unknown; figure: unknown };
type StoryPage = { text: string };

/** A part's name in a step's name and in `Made.regenerations`: `case:<chapter>.<case>`, `howto-chapter:<chapter>`, `story-part:<part>`. */
function refName(ref: Ref): string {
  if (ref.kind === 'case') return `case:${ref.chapter}.${ref.case}`;
  if (ref.kind === 'extras' || ref.kind === 'howto-chapter' || ref.kind === 'chapter') return `${ref.kind}:${ref.chapter}`;
  if (ref.kind === 'story-part') return `story-part:${ref.part}`;
  return ref.kind;
}

/** Words as the writer counts them, for a how-to step's title and text. */
const wordsOf = (x: unknown): number =>
  typeof x === 'string' ? x.split(/\s+/).filter(Boolean).length : Array.isArray(x) ? x.reduce((n: number, v) => n + wordsOf(v), 0) : 0;

/**
 * One attempt of a case, how-to or picture book (f05 plan §Type interface), after its outline: writes every part (`k` at a time, the
 * back cover last), fits the book to N to N+2 pages on renders whose picture frames are empty (plan Risk 6), then makes its m pictures,
 * m = max(T, R) fixed from then on, the required places first and the optional ones in book order (feature-05 AC21, AC22, A5), and
 * renders the book with them. A case or picture book is fitted by whole cases or story pages: a case or story page added through
 * `writePart`, or the last ones removed; a how-to by words, f03-10's loop (per-chapter word targets, each change one of that chapter's 2
 * regenerations). At most `MAX_RENDERS` fit renders, else the attempt fails on the page fit before any picture is made. Given `verify`,
 * each book that fits is checked and a failing part written again within its regenerations; its pictures are kept, and a how-to chapter's
 * new steps get pictures of their own. Every call to another module is a step, which a run after a crash reads back.
 */
export async function runTyped(c: TypedContext, verify: Verify | undefined): Promise<AttemptResult> {
  const { kind, job, key, costRef, k, createdAt, deps } = c;
  const { spec } = job;
  // The book's written titles: a case added joins its chapter's cases here before the next part is written (`writeCase`'s JSDoc)
  const outline: Outline = structuredClone(c.outline);
  const writing = { profile: spec.profile, chapterCap: spec.chapterCap, costRef, outline };
  const range = pageRange(spec.profile.pagesOrdered);
  const fits = (pages: number) => pages >= range[0] && pages <= range[1];
  const pageFit = (reason: string): never => {
    throw new AttemptFailed({ stage: c.stage(), kind: 'page-fit', reason });
  };

  // Each part's writes so far, and its regenerations left: a write's step is named by its part and its count
  const writes = new Map<string, number>();
  const left = new Map<string, number>();
  const leftOf = (ref: Ref) => left.get(refName(ref)) ?? REGENERATIONS;
  const spend = (ref: Ref) => left.set(refName(ref), leftOf(ref) - 1);
  const write = async (ref: Ref, feedback?: Feedback): Promise<Written> => {
    const name = refName(ref);
    const n = writes.get(name) ?? 0;
    writes.set(name, n + 1);
    const call = () => c.asWriter(ref, () => deps.writer.writePart(writing, ref, feedback));
    return (await step(key, n === 0 ? `part:${name}` : `part:${name}:${n}`, async () => ({ value: await call() }))).value;
  };

  // The book being made
  const cases: Written[][] = outline.chapters.map(() => []);
  const extras: Part[] = [];
  const chapters: Written[] = [];
  const parts: Written[] = [];
  /** Each story part's pages in the book: the first of its last write. */
  const kept: number[] = [];
  let letsTalk: Part | null = null;
  let backCover: Part = {};
  const units = kind === 'picture' ? (outline.parts ?? []).length : outline.chapters.length;

  // ---- The parts, each first written ----
  const aims: number[] = outline.chapters.map((ch) => ch.targetWords ?? 0);
  const firsts: Ref[] =
    kind === 'case' ? outline.chapters.flatMap((ch, chapter): Ref[] => [...(ch.cases ?? []).map((_, index): Ref => ({ kind: 'case', chapter, case: index })), { kind: 'extras', chapter }])
    : kind === 'how-to' ? outline.chapters.map((_, chapter): Ref => ({ kind: 'howto-chapter', chapter }))
    : [...(outline.parts ?? []).map((p, part): Ref => ({ kind: 'story-part', part, pages: p.pages })), ...(outline.letsTalkAndPlay ? [{ kind: 'lets-talk-and-play' } as Ref] : [])];
  const unitOf = (ref: Ref): number => (ref.kind === 'story-part' ? ref.part : 'chapter' in ref ? ref.chapter : -1);
  const toWrite = Array.from({ length: units }, (_, unit) => firsts.filter((ref) => unitOf(ref) === unit).length);
  let unitsDone = 0;
  const written = await atMost(k, [...firsts, { kind: 'back-cover' } as Ref], async (ref) => {
    const feedback = ref.kind === 'howto-chapter' && aims[ref.chapter] > 0 ? { targetWords: aims[ref.chapter] } : undefined;
    const made = await write(ref, feedback);
    const unit = unitOf(ref);
    if (unit >= 0 && --toWrite[unit] === 0) await c.moveTo('chapters', { chaptersDone: ++unitsDone });
    return made;
  });
  firsts.forEach((ref, i) => {
    const made = written[i];
    if (ref.kind === 'case') cases[ref.chapter][ref.case] = made;
    else if (ref.kind === 'extras') extras[ref.chapter] = made.part;
    else if (ref.kind === 'howto-chapter') chapters[ref.chapter] = made;
    else if (ref.kind === 'story-part') {
      parts[ref.part] = made;
      kept[ref.part] = ref.pages;
    } else if (ref.kind === 'lets-talk-and-play') letsTalk = made.part;
  });
  backCover = written[firsts.length].part;

  // ---- Places and pictures ----
  const frames = new Map(deps.layout.imagePlaces(LAYOUT_TYPE[kind], FORMAT).map((frame) => [frame.placeRef as string, frame]));
  const book = (): TypedBook => {
    if (kind === 'case') {
      return { kind, title: outline.title, chapters: cases.map((list, i) => ({ title: outline.chapters[i].title, cases: list.map((w) => ({ title: String(w.part.title), description: w.photoDescription ?? '' })) })) };
    }
    if (kind === 'how-to') {
      return { kind, title: outline.title, chapters: chapters.map((w) => ({ title: String(w.part.title), steps: (w.part.steps as Step[]).map((s, j) => ({ title: s.title, description: w.figureDescriptions?.[j] ?? '' })) })) };
    }
    return { kind, title: outline.title, parts: parts.map((w, p) => ({ title: String(w.part.title), pages: (w.part.pages as StoryPage[]).slice(0, kept[p]).map((_, q) => w.pictureDescriptions?.[q] ?? '') })) };
  };
  const everyPlace = () => {
    const { required, optional } = typedPlaces(book());
    return { required, all: [...required, ...optional] };
  };
  /** m = max(T, R), R the required places; never more than the book has places (a book of fewer places than T fills them all). */
  const mOf = () => {
    const { required, all } = everyPlace();
    return Math.min(Math.max(spec.imageCount, required.length), all.length);
  };
  await c.moveTo('chapters', { chaptersTotal: units, imagesTotal: mOf() });
  let m = mOf();
  let placed = everyPlace().all.slice(0, m);
  /** A how-to step's picture belongs to the chapter's write it was drawn for; every other place keeps its picture. */
  const pictureKey = (place: Place) => (place.kind === 'step-figure' ? `${place.placeRef}@${(writes.get(`howto-chapter:${place.chapter! - 1}`) ?? 1) - 1}` : place.placeRef);
  const pictures = new Map<string, Picture>();
  const image = (asset: string) => ({ asset, source: 'generated' as const });

  /** The book with each place's picture from `assetOf`: a fit render's are empty frames (an asset no render is given). */
  const content = (assetOf: (place: Place) => string): BookContent => {
    const at = (placeRef: string) => {
      const place = placed.find((p) => p.placeRef === placeRef);
      return place ? assetOf(place) : undefined;
    };
    const body: Record<string, unknown> =
      kind === 'case' ? { chapters: cases.map((list, i) => ({ title: outline.chapters[i].title, cases: list.map((w, j) => ({ title: w.part.title, photo: image(at(`case-photo:${i + 1}.${j + 1}`)!), parts: w.part.parts })), extras: extras[i] })) }
      : kind === 'how-to' ? {
          chapters: chapters.map((w, i) => ({
            ...(w.part as Chapter),
            steps: (w.part.steps as Step[]).map((s, j) => {
              const asset = at(`step-figure:${i + 1}.${j + 1}`);
              return { ...s, figure: asset ? { image: image(asset), caption: s.title } : null };
            }),
          })),
        }
      : { parts: parts.map((w, p) => ({ title: w.part.title, pages: (w.part.pages as StoryPage[]).slice(0, kept[p]).map((g, q) => ({ text: g.text, picture: image(at(`story-picture:${p + 1}.${q + 1}`)!) })) })), letsTalkAndPlay: letsTalk };
    return {
      profile: spec.profile,
      cover: { title: outline.title, author: spec.author, image: image(at('cover')!) },
      backCover: backCover as BookContent['backCover'],
      copyrightPage: { year: Number(createdAt.slice(0, 4)) },
      disclaimerPage: null,
      body,
    };
  };
  const emptyFrame = (place: Place) => `empty:${place.placeRef}`;
  const pictureOf = (place: Place) => pictures.get(pictureKey(place))!;
  const makeMissing = async () => {
    await atMost(k, placed.filter((place) => !pictures.has(pictureKey(place))), async (place) => {
      pictures.set(pictureKey(place), await c.draw(frames, pictureKey(place), place));
      if (c.stage() === 'images') await c.moveTo('images', { imagesDone: pictures.size });
    });
  };

  // ---- A how-to's fit by words (f03-10 AC2's loop) ----
  const measures: Measure[] = [];
  const asked: Asked[] = [];
  const chapterRef = (chapter: number): Ref => ({ kind: 'howto-chapter', chapter });
  /** A how-to's theme: the least a chapter is asked for is the most words any chapter holds besides its steps, and one step. */
  const theme = () => howToFit(Math.max(...chapters.map((w) => w.words - wordsOf((w.part.steps as Step[]).map((s) => [s.title, s.text])))));
  /** Writes how-to chapters again, each to its target corrected by `askFor`, `k` at a time; the first alone until the writer's bias is known. */
  const writeAgain = async (targets: readonly { chapter: number; targetWords: number }[]) => {
    const first = asked.length === 0 && k > 1 && targets.length > 0;
    const runs = first ? [[targets[0]], ...runsOf(k, targets.slice(1))] : runsOf(k, targets);
    for (const run of runs) {
      const asks = run.map(({ chapter, targetWords }) => {
        spend(chapterRef(chapter));
        aims[chapter] = targetWords;
        return askFor(targetWords, asked);
      });
      const again = await atMost(k, run, ({ chapter }, i) => write(chapterRef(chapter), { targetWords: asks[i] }));
      run.forEach(({ chapter }, i) => {
        chapters[chapter] = again[i];
        asked.push({ words: asks[i], got: again[i].words });
      });
    }
  };
  const byWords = async (pages: number, outside: string) => {
    const words = chapters.map((w) => w.words);
    measures.push({ words: words.reduce((a, b) => a + b, 0), pages });
    const open = words.flatMap((_, chapter) => (leftOf(chapterRef(chapter)) > 0 ? [chapter] : []));
    if (!open.length) pageFit(`${outside}; no chapter has a regeneration left`);
    const t = theme();
    let targets: { chapter: number; targetWords: number }[];
    if (pages > range[1] && open.every((chapter) => aims[chapter] <= t.leastWords)) {
      // Too long with every chapter asked for its least words: those that wrote more are asked once more, and then it cannot be shorter
      const longer = open.filter((chapter) => !shortest(aims[chapter], words[chapter], (writes.get(refName(chapterRef(chapter))) ?? 1) > 1, t.leastWords));
      if (!longer.length) pageFit(`${outside}; the chapters with a regeneration left are as short as they can be`);
      targets = longer.map((chapter) => ({ chapter, targetWords: t.leastWords }));
    } else {
      const lefts = words.map((_, chapter) => leftOf(chapterRef(chapter)));
      targets = wordTargets(pages, range, wordsPerPage(measures, t.startWordsPerPage), words, lefts, t);
      if (!targets.length) pageFit(`${outside}; no chapter can be made shorter`);
    }
    await writeAgain(targets);
  };

  // ---- A case or picture book's fit by whole cases or story pages ----
  /** The index of the least (`sign` 1) or most (`sign` -1) of `counts` among `among`, the last of equals. */
  const pick = (counts: readonly number[], among: readonly number[], sign: 1 | -1) => among.reduce((best, i) => (sign * (counts[i] - counts[best]) <= 0 ? i : best));
  const byCases = async (pages: number, outside: string) => {
    const missing = range[0] + 1 - pages;
    const every = cases.map((_, i) => i);
    if (missing > 0) {
      // One at a time, each to the chapter with the fewest cases, its title in the outline before the next part is written (AC6)
      for (let i = 0; i < missing; i++) {
        const chapter = pick(cases.map((list) => list.length), every, 1);
        const made = await write({ kind: 'case', chapter, case: cases[chapter].length });
        cases[chapter].push(made);
        outline.chapters[chapter].cases!.push({ title: String(made.part.title) });
      }
      return;
    }
    const removable = cases.reduce((n, list) => n + list.length - 1, 0);
    if (removable < -missing) pageFit(`${outside}; ${-missing} cases would go, and only ${removable} can, each chapter keeping one`);
    for (let i = 0; i < -missing; i++) {
      const chapter = pick(cases.map((list) => list.length), every, -1);
      cases[chapter].pop();
      outline.chapters[chapter].cases!.pop();
    }
  };
  const byStoryPages = async (pages: number, outside: string) => {
    const missing = range[0] + 1 - pages;
    if (missing > 0) {
      // Spread over the parts with the fewest pages, each written again once with its pages and the ones it gains
      const open = parts.flatMap((_, part) => (leftOf({ kind: 'story-part', part, pages: 0 }) > 0 ? [part] : []));
      if (!open.length) pageFit(`${outside}; no story part has a regeneration left`);
      const more = parts.map(() => 0);
      for (let i = 0; i < missing; i++) more[pick(kept.map((n, p) => n + more[p]), open, 1)]++;
      const grown = open.filter((part) => more[part] > 0);
      const again = await atMost(k, grown, (part) => {
        const ref: Ref = { kind: 'story-part', part, pages: kept[part] + more[part] };
        spend(ref);
        return write(ref);
      });
      grown.forEach((part, i) => {
        parts[part] = again[i];
        kept[part] += more[part];
        outline.parts![part].pages = kept[part];
      });
      return;
    }
    const removable = kept.reduce((n, pagesKept) => n + pagesKept - 1, 0);
    if (removable < -missing) pageFit(`${outside}; ${-missing} story pages would go, and only ${removable} can, each part keeping one`);
    for (let i = 0; i < -missing; i++) kept[pick(kept, parts.map((_, p) => p), -1)]--;
  };
  const change = kind === 'case' ? byCases : kind === 'picture' ? byStoryPages : byWords;

  let renders = 0;
  const renderStep = (name: string, book: BookContent, shown: ReadonlyMap<string, Uint8Array>) =>
    step<{ pages: number; overflows: Overflow[] }>(key, name, async () => {
      const { bytes, pages, overflows } = await deps.render(book, FORMAT, { costRef, pictures: shown });
      return { value: { pages, overflows }, ...(fits(pages) ? { bytes } : {}) };
    });

  /**
   * A case book's fit leaves a page for the disclaimer page the AI judge may add after it (`p6-f04-05`; `writer`'s `casePlan` plans N+1
   * for the same reason): a fit render at N+2 is one page over while a chapter has a case to spare, and kept on the last fit render. A
   * how-to or picture book has no case, so none to spare: kept at N+2. The render measures the whole book, the answer key as the app sets
   * it (two columns, each chapter whole) among it, so a key that steps up to 2 pages from the plan's is met by whole cases: removed at N+3
   * and N+4, added at N-1 and N-2.
   */
  const settled = (pages: number, fitting: number) =>
    fits(pages) && (pages < range[1] || fitting === MAX_RENDERS || cases.every((list) => list.length <= 1));

  for (let fitting = 1; ; fitting++) {
    renders++;
    const { pages } = (await renderStep(`fit-render:${fitting}`, content(emptyFrame), new Map())).value;
    if (settled(pages, fitting)) break;
    const outside = `the book has ${pages} pages after ${fitting} fit renders, and must have ${range[0]} to ${range[1]}`;
    if (fitting === MAX_RENDERS) pageFit(outside);
    await change(pages, outside);
    m = mOf();
    placed = everyPlace().all.slice(0, m);
  }

  // ---- The pictures: m fixed from here ----
  await c.moveTo('images', { imagesTotal: m });
  await makeMissing();

  // ---- The book with its pictures, checked; a failing part written again ----
  await c.moveTo('checking');
  const known = (ref: Ref): boolean =>
    ref.kind === 'back-cover' ||
    (kind === 'case' && (ref.kind === 'case' ? ref.case < (cases[ref.chapter]?.length ?? 0) : ref.kind === 'extras' && ref.chapter < cases.length)) ||
    (kind === 'how-to' && ref.kind === 'howto-chapter' && ref.chapter < chapters.length) ||
    (kind === 'picture' && (ref.kind === 'story-part' ? ref.part < parts.length : ref.kind === 'lets-talk-and-play' && letsTalk !== null));
  const rewrite = async (verdict: Exclude<Verdict, { checkRecord: unknown }>): Promise<void> => {
    if (!verdict.rewrite.length || verdict.rewrite.some(({ partRef }) => !known(partRef))) throw new AttemptFailed(verdict.failure);
    const spent = verdict.rewrite.find(({ partRef }) => leftOf(partRef) <= 0);
    if (spent) throw new AttemptFailed({ ...spent.failure, reason: `${spent.failure.reason}; it has no regeneration left` });
    const refs = verdict.rewrite.map(({ partRef }) => partRef);
    const howTo = refs.flatMap((ref) => (ref.kind === 'howto-chapter' ? [{ chapter: ref.chapter, targetWords: aims[ref.chapter] }] : []));
    const others = refs.filter((ref) => ref.kind !== 'howto-chapter');
    const again = await atMost(k, others, (ref) => {
      const asked: Ref = ref.kind === 'story-part' ? { kind: 'story-part', part: ref.part, pages: kept[ref.part] } : ref;
      spend(asked);
      return write(asked);
    });
    others.forEach((ref, i) => {
      const made = again[i];
      if (ref.kind === 'case') cases[ref.chapter][ref.case] = made;
      else if (ref.kind === 'extras') extras[ref.chapter] = made.part;
      else if (ref.kind === 'story-part') parts[ref.part] = made;
      else if (ref.kind === 'lets-talk-and-play') letsTalk = made.part;
      else if (ref.kind === 'back-cover') backCover = made.part;
    });
    await writeAgain(howTo);
    placed = everyPlace().all.slice(0, m);
    await makeMissing();
  };
  // `fitting` counts a how-to's renders since its checks last wrote a part again: a rewritten book gets the fit's renders afresh
  for (let round = 0, fitting = 0; ; ) {
    renders++;
    const book = content((place) => pictureOf(place).assetId);
    const shown = new Map(placed.map((p) => [pictureOf(p).assetId, pictureOf(p).bytes]));
    const rendered = await renderStep(`render:${renders}`, book, shown);
    const { pages, overflows } = rendered.value;
    if (fits(pages)) {
      const made: Made = {
        ok: true,
        content: book,
        createdAt,
        rendered: { bytes: rendered.bytes!, pages, overflows },
        marks: Object.fromEntries(placed.map((p) => [p.placeRef, { standIn: pictureOf(p).standIn }])),
        regenerations: Object.fromEntries([...left].map(([name, l]) => [name, REGENERATIONS - l])),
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
    // A case or picture book keeps its cases and story pages once its pictures are made; a how-to is fitted by words again
    const outside = `the book has ${pages} pages with its pictures, and must have ${range[0]} to ${range[1]}`;
    if (kind !== 'how-to' || ++fitting >= MAX_RENDERS) pageFit(outside);
    await byWords(pages, outside);
    placed = everyPlace().all.slice(0, m);
    await makeMissing();
  }
}
