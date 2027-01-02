import { AiTextError, type AiText } from '../ai-text/index.ts';
import type { CostRef } from '../metering/index.ts';
import { casePartsOf, type CaseHeadingSet, type Part, type PartRef, type Profile, type StoryRef } from '../book-model/index.ts';
import { casePlan } from './case-plan.ts';
import { asciiDigits } from './digits.ts';
import { caseChapterTitleProblem, caseGroups, caseOutlineGroups, caseTableProblem, chapterGroups, countWords, extrasGroups, howToGroups, languageProblem, LENGTH_TOLERANCE, numberedStep, outlineGroups, pictureOutlineGroups, sentencesIn, storyGroups, titleKey } from './checks.ts';
import { howToPlan } from './howto-plan.ts';
import { marksCode, unmarked } from './marked-code.ts';
import { backCoverPrompt } from './prompts/back-cover.ts';
import { caseOutlinePrompt, casePrompt, extrasPrompt } from './prompts/case.ts';
import { chapterPrompt } from './prompts/chapter.ts';
import { howToOutlinePrompt, howToPrompt } from './prompts/how-to.ts';
import { outlinePrompt } from './prompts/outline.ts';
import { letsTalkAndPlayPrompt, pictureOutlinePrompt, storyPartPrompt } from './prompts/picture.ts';
import { picturePlan } from './picture-plan.ts';
import { backCoverSchema, caseOutlineSchema, caseSchema, chapterSchema, extrasOrdered, extrasSchema, howToSchema, letsTalkAndPlaySchema, outlineSchema, pictureOutlineSchema, storyPartSchema } from './schemas.ts';

/**
 * A book's outline: its title and its chapters' titles. A case book's chapters are categories, each with its cases' titles in `cases`;
 * a how-to's chapters each carry the words planned for them in `targetWords` (`howToPlan`); a Course book's chapters have neither. A
 * picture book has no chapters (`chapters` is empty): its story's `parts`, each with its title and its planned pages (`picturePlan`), and
 * `letsTalkAndPlay`, whether it has the section, that is whether any extra was ordered.
 */
export type Outline = {
  title: string;
  chapters: { title: string; cases?: { title: string }[]; targetWords?: number }[];
  parts?: { title: string; pages: number }[];
  letsTalkAndPlay?: boolean;
};
type PictureOutline = { title: string; parts: { title: string; pages: number }[]; letsTalkAndPlay: boolean };
type CaseOutline = { title: string; chapters: { title: string; cases: { title: string }[] }[] };

/** What the writer needs of an order: `generation`'s job spec, its `costRef`, and once written, the outline (`writePart` reads it). */
export type WriterSpec = { profile: Profile; chapterCap: number; costRef: CostRef; outline?: Outline };
export type Feedback = { targetWords?: number };
/**
 * A part as the schema holds it, and its words counted in code. A chapter has no pictures, a case no photo, a how-to step no figure
 * (its place is `null`) and a story page no picture: `images` makes them, a case's from its `photoDescription`, a how-to chapter's steps'
 * from its `figureDescriptions`, one a step in the steps' order, and a story part's pages' from its `pictureDescriptions`, one a page in
 * the pages' order (each one sentence in English, not printed and not counted).
 */
export type Written = { part: Part; words: number; photoDescription?: string; figureDescriptions?: string[]; pictureDescriptions?: string[] };

export type WriterFailure = 'failed' | 'timeout' | 'invalid-answer' | 'too-many-chapters' | 'unsupported';

/** The one error the writer throws: `kind` says what, the message says why (never a key). */
export class WriterError extends Error {
  readonly kind: WriterFailure;
  constructor(kind: WriterFailure, message: string) {
    super(message);
    this.name = 'WriterError';
    this.kind = kind;
  }
}

/** A part is asked for at most this many times more after the first call (ADR 0004 B2). */
const MORE_CALLS = 2;

type Verdict = { problem: string; kind?: WriterFailure } | { miss: string; distance: number } | null;

export type Writer = {
  outline: (spec: WriterSpec) => Promise<Outline>;
  writePart: (spec: WriterSpec, ref: PartRef | StoryRef, feedback?: Feedback) => Promise<Written>;
};

/**
 * Writes a Course book's, a reference / case book's, a how-to's or a children's picture book's outline and parts through the text-AI
 * port. Each answer is checked against the book schema's own rules.
 */
export function createWriter({ ai }: { ai: AiText }): Writer {
  /**
   * Asks until an answer is good: an invalid one is asked for again with the check's own message, a valid one off its target is
   * asked for again with its words counted, and the valid answer nearest the target is kept. A typed failure only when none is valid.
   */
  const ask = async <T>(
    spec: WriterSpec,
    purpose: 'outline' | 'write',
    prompt: string,
    schema: Record<string, unknown>,
    judge: (json: T) => Verdict,
  ): Promise<T> => {
    let best: { json: T; distance: number } | undefined;
    let refused: { message: string; kind: WriterFailure } | undefined;
    let retry = '';
    for (let call = 0; call <= MORE_CALLS; call++) {
      let json: T;
      try {
        const answer = await ai.complete({ purpose, tier: spec.profile.tier, prompt: prompt + retry, schema, costRef: spec.costRef });
        json = asciiDigits(answer.json) as T; // past the schema check, before any other: a script's own digits never refuse a part
      } catch (e) {
        if (!(e instanceof AiTextError)) throw e;
        if (e.kind !== 'invalid-answer') {
          if (best) break;
          throw new WriterError(e.kind, e.message);
        }
        refused = { message: e.message, kind: 'invalid-answer' };
        retry = `\n\nYour last answer was refused: ${e.message}. Answer again, in the same shape, and correct that.`;
        continue;
      }
      const verdict = judge(json);
      if (verdict === null) return json;
      if ('problem' in verdict) {
        refused = { message: verdict.problem, kind: verdict.kind ?? 'invalid-answer' };
        retry = `\n\nYour last answer was refused: ${verdict.problem}. Answer again, in the same shape, and correct that.`;
      } else {
        if (!best || verdict.distance < best.distance) best = { json, distance: verdict.distance };
        retry = `\n\nYour last answer was valid but not the length asked for: ${verdict.miss}. Answer again, in the same shape.`;
      }
    }
    if (best) return best.json;
    throw new WriterError(refused?.kind ?? 'invalid-answer', refused?.message ?? 'no valid answer');
  };

  /**
   * The book's type, once its spec is one the writer builds: a Course book, a how-to, a picture book ordered without the checklist (the
   * schema's `Profile` refuses one with it, feature-05 AC16), or a case book with its heading set.
   */
  const typeOf = (spec: WriterSpec): 'course' | 'case' | 'how-to' | 'picture' => {
    const { type, caseHeadingSet } = spec.profile;
    if (type !== 'course-workbook' && type !== 'reference-case-book' && type !== 'how-to-guide' && type !== 'picture-book') {
      throw new WriterError('unsupported', `the writer builds only a Course book, a case book, a how-to or a picture book here, not ${type}`);
    }
    if (!Number.isInteger(spec.chapterCap) || spec.chapterCap < 1) throw new WriterError('unsupported', `the chapter cap must be 1 or more, not ${spec.chapterCap}`);
    if (type === 'course-workbook') return 'course';
    if (type === 'how-to-guide') return 'how-to';
    if (type === 'picture-book') {
      if (spec.profile.extrasOrdered.checklist) throw new WriterError('unsupported', 'a picture book has no checklist: it cannot be ordered with one (feature-05 AC16)');
      return 'picture';
    }
    if (caseHeadingSet !== 'medical' && caseHeadingSet !== 'general') throw new WriterError('unsupported', 'a case book needs its heading set, medical or general');
    return 'case';
  };

  const outline = async (spec: WriterSpec): Promise<Outline> => {
    const type = typeOf(spec);
    if (type === 'case') return caseOutline(spec);
    if (type === 'how-to') return howToOutline(spec);
    if (type === 'picture') return pictureOutline(spec);
    return ask<Outline>(spec, 'outline', outlinePrompt(spec.profile, spec.chapterCap), outlineSchema(), (json) => {
      if (json.chapters.length > spec.chapterCap) {
        return { problem: `the outline had ${json.chapters.length} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      }
      const problem = languageProblem(spec.profile, outlineGroups(json));
      return problem ? { problem } : null;
    });
  };

  /** The case book's plan from its pages (`casePlan`), then its outline to that plan: K chapters at most, never a cap on cases. */
  const caseOutline = async (spec: WriterSpec): Promise<Outline> => {
    const counts = casePlan(spec.profile, spec.chapterCap);
    if (!counts) throw new WriterError('unsupported', `${spec.profile.pagesOrdered} pages cannot hold a case book`);
    const cases = counts.reduce((a, b) => a + b, 0);
    return ask<CaseOutline>(spec, 'outline', caseOutlinePrompt(spec.profile, counts), caseOutlineSchema(), (json) => {
      const n = json.chapters.length;
      if (n > spec.chapterCap) return { problem: `the outline had ${n} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      if (n !== counts.length) return { problem: `the outline had ${n} chapters but exactly ${counts.length} are planned` };
      const long = caseChapterTitleProblem(json);
      if (long) return { problem: long };
      const written = json.chapters.reduce((sum, c) => sum + c.cases.length, 0);
      if (written !== cases) return { problem: `the outline had ${written} cases but exactly ${cases} are planned, ${counts.join(', ')} by chapter` };
      const seen = new Set<string>();
      for (const c of json.chapters.flatMap((chapter) => chapter.cases)) {
        if (seen.has(titleKey(c.title))) return { problem: `the case title ${JSON.stringify(c.title)} is used twice; every case needs its own title` };
        seen.add(titleKey(c.title));
      }
      const problem = languageProblem(spec.profile, caseOutlineGroups(json));
      return problem ? { problem } : null;
    });
  };

  /** The how-to's plan from its pages (`howToPlan`), then its outline to that plan: exactly the chapters planned, each with its target. */
  const howToOutline = async (spec: WriterSpec): Promise<Outline> => {
    const targets = howToPlan(spec.profile, spec.chapterCap);
    if (!targets) throw new WriterError('unsupported', `${spec.profile.pagesOrdered} pages cannot hold a how-to guide`);
    const json = await ask<Outline>(spec, 'outline', howToOutlinePrompt(spec.profile, targets.length), outlineSchema(), (answer) => {
      const n = answer.chapters.length;
      if (n > spec.chapterCap) return { problem: `the outline had ${n} chapters but at most ${spec.chapterCap} are allowed`, kind: 'too-many-chapters' };
      if (n !== targets.length) return { problem: `the outline had ${n} chapters but exactly ${targets.length} are planned` };
      const problem = languageProblem(spec.profile, outlineGroups(answer));
      return problem ? { problem } : null;
    });
    return { title: json.title, chapters: json.chapters.map((c, i) => ({ title: c.title, targetWords: targets[i] })) };
  };

  /**
   * The picture book's plan from its pages (`picturePlan`), then its outline to that plan: exactly the parts planned, each with its pages,
   * never capped by K (f05 plan Risk 5), and Let's talk and play exactly when an extra was ordered.
   */
  const pictureOutline = async (spec: WriterSpec): Promise<Outline> => {
    const pages = picturePlan(spec.profile);
    if (!pages) throw new WriterError('unsupported', `${spec.profile.pagesOrdered} pages cannot hold a picture book`);
    const json = await ask<{ title: string; parts: { title: string }[] }>(spec, 'outline', pictureOutlinePrompt(spec.profile, pages), pictureOutlineSchema(), (answer) => {
      const n = answer.parts.length;
      if (n !== pages.length) return { problem: `the outline had ${n} parts but exactly ${pages.length} are planned` };
      const problem = languageProblem(spec.profile, pictureOutlineGroups(answer));
      return problem ? { problem } : null;
    });
    return {
      title: json.title,
      chapters: [],
      parts: json.parts.map((p, i) => ({ title: p.title, pages: pages[i] })),
      letsTalkAndPlay: extrasOrdered(spec.profile).length > 0,
    };
  };

  /** A picture book's outline, with its parts: the outline a picture book's parts are written from. */
  const pictureBook = (book: Outline): PictureOutline => {
    if (!Array.isArray(book.parts) || typeof book.letsTalkAndPlay !== 'boolean') {
      throw new WriterError('unsupported', 'a picture book is written from a picture-book outline, with its parts');
    }
    return book as PictureOutline;
  };

  /**
   * Story part `part` of a picture book, exactly `pages` pages: its outline title, then its pages, each its text of 1 to 3 sentences,
   * counted in code (feature-05 AC15), with no picture yet. A page outside 1 to 3 sentences, a page not in the book's language and an empty
   * picture description are refused and asked again. A story page is a fixed box: its words move no page, so no word target is asked.
   */
  const writeStoryPart = async (spec: WriterSpec, book: PictureOutline, part: number, pages: number): Promise<Written> => {
    if (!Number.isInteger(part) || part < 0 || part >= book.parts.length) throw new WriterError('unsupported', `the outline has no part ${part}`);
    if (!Number.isInteger(pages) || pages < 1) throw new WriterError('unsupported', `a story part has 1 page or more, not ${pages}`);
    const { profile } = spec;
    type Page = { text: string; pictureDescription: string };
    const json = await ask<{ pages: Page[] }>(spec, 'write', storyPartPrompt(profile, book, part, pages), storyPartSchema(pages), (answer) => {
      for (const [i, page] of answer.pages.entries()) {
        const n = sentencesIn(page.text, profile.language.script);
        if (n < 1 || n > 3) return { problem: `page ${i + 1} has ${n} sentences: a page holds 1 to 3 short sentences` };
        if (!page.pictureDescription.trim()) return { problem: `page ${i + 1}'s picture description is empty: write one sentence that says what its picture shows` };
      }
      const problem = languageProblem(profile, storyGroups(answer.pages));
      return problem ? { problem } : null;
    });
    const written: Part = { title: book.parts[part].title, pages: json.pages.map((p) => ({ text: p.text })) };
    return { part: written, words: countWords(written), pictureDescriptions: json.pages.map((p) => p.pictureDescription) };
  };

  /** Let's talk and play: the extras ordered, once for the book, in feature-05 AC18's order. A book with none ordered has no section. */
  const writeLetsTalkAndPlay = async (spec: WriterSpec, book: PictureOutline): Promise<Written> => {
    const { profile } = spec;
    const ordered = extrasOrdered(profile);
    if (!book.letsTalkAndPlay || ordered.length === 0) throw new WriterError('unsupported', 'the book has no extras ordered, so no Let\'s talk and play: it is null');
    const json = await ask<Part>(spec, 'write', letsTalkAndPlayPrompt(profile, book), letsTalkAndPlaySchema(profile), (answer) => {
      const problem = languageProblem(profile, extrasGroups(answer));
      return problem ? { problem } : null;
    });
    const part = Object.fromEntries(ordered.map((name) => [name, json[name]]));
    return { part, words: countWords(part) };
  };

  /** A case book's outline, with each chapter's cases: the outline a case book's parts are written from. */
  const caseBook = (book: Outline): CaseOutline => {
    if (!book.chapters.every((c) => Array.isArray(c.cases))) throw new WriterError('unsupported', 'a case book is written from a case outline, with each chapter\'s cases');
    return book as CaseOutline;
  };

  const chapterOf = (book: Outline, chapter: number): void => {
    if (!Number.isInteger(chapter) || chapter < 0 || chapter >= book.chapters.length) throw new WriterError('unsupported', `the outline has no chapter ${chapter}`);
  };

  /**
   * Case `index` of a chapter, or one more case for it (`index` equal to its case count); its seven parts come back in the heading set's
   * order. An existing case comes back with its outline title, whatever title the answer gives: the outline judge already held that
   * title to the book's language and to no other case's, so the answer's is set to it, not asked for again. One more case is titled
   * anew, refused if its title is any title in the outline. The outline is the book's written titles: once one more case is written,
   * `generation` adds `{title}` (the title written) to its chapter's `cases` in `spec.outline` before writing the next part (`p6-f05-09`),
   * and from then on it is an existing case, held to that title.
   */
  const writeCase = async (spec: WriterSpec, book: CaseOutline, chapter: number, index: number, targetWords?: number): Promise<Written> => {
    const set = spec.profile.caseHeadingSet as CaseHeadingSet;
    const { cases } = book.chapters[chapter];
    if (!Number.isInteger(index) || index < 0 || index > cases.length) throw new WriterError('unsupported', `chapter ${chapter} has no case ${index}`);
    const slots = casePartsOf(set);
    const own = index < cases.length ? cases[index].title : undefined;
    const taken = new Set(book.chapters.flatMap((c) => c.cases.map((x) => titleKey(x.title))));
    const asPart = (json: Record<string, any>) => ({ title: own ?? (json.title as string), parts: slots.map((slot) => json[slot]) });
    const json = await ask<Record<string, any>>(spec, 'write', casePrompt(spec.profile, set, book, chapter, index, targetWords), caseSchema(set), (answer) => {
      if (!String(answer.photoDescription).trim()) return { problem: 'the photo description is empty: write one sentence that says what the photo shows' };
      if (own === undefined && taken.has(titleKey(answer.title))) return { problem: `the title ${JSON.stringify(answer.title)} is already another case's; give this case a title of its own` };
      const part = asPart(answer);
      const shape = caseTableProblem(part, slots);
      if (shape) return { problem: shape };
      const problem = languageProblem(spec.profile, caseGroups(part, slots));
      if (problem) return { problem };
      return lengthVerdict(part, targetWords);
    });
    const part = asPart(json);
    return { part, words: countWords(part), photoDescription: json.photoDescription };
  };

  /** A chapter's extras: those ordered, in feature-05 AC18's order. None ordered is an empty part, with no call. */
  const writeExtras = async (spec: WriterSpec, book: CaseOutline, chapter: number, targetWords?: number): Promise<Written> => {
    const { profile } = spec;
    const ordered = extrasOrdered(profile);
    if (ordered.length === 0) return { part: {}, words: 0 };
    const json = await ask<Part>(spec, 'write', extrasPrompt(profile, book, chapter, targetWords), extrasSchema(profile), (answer) => {
      const problem = languageProblem(profile, extrasGroups(answer));
      if (problem) return { problem };
      return lengthVerdict(answer, targetWords);
    });
    const inOrder = Object.fromEntries(ordered.map((name) => [name, json[name]]));
    const part = marksCode(profile) ? (unmarked(inOrder) as Part) : inOrder; // the marks were for the check only
    return { part, words: countWords(part) };
  };

  /**
   * How-to chapter `chapter`, to `feedback.targetWords` or else the outline's target for it: its title and five parts in
   * `sectionsOf('how-to-guide')`'s order, each step's figure place `null`, and its extras. A step that numbers itself is refused.
   */
  const writeHowTo = async (spec: WriterSpec, book: Outline, chapter: number, feedback: Feedback): Promise<Written> => {
    const { profile } = spec;
    chapterOf(book, chapter);
    const targetWords = feedback.targetWords ?? book.chapters[chapter].targetWords;
    if (targetWords === undefined) throw new WriterError('unsupported', 'a how-to is written from a how-to outline, with each chapter\'s target');
    const asPart = (json: Record<string, any>): Part => ({
      title: json.title,
      achieve: json.achieve,
      needs: json.needs,
      steps: json.steps.map((s: Record<string, unknown>) => ({ title: s.title, text: s.text, figure: null })),
      mistakes: json.mistakes,
      check: json.check,
      extras: Object.fromEntries(extrasOrdered(profile).map((name) => [name, json.extras[name]])),
    });
    const json = await ask<Record<string, any>>(spec, 'write', howToPrompt(profile, book, chapter, targetWords), howToSchema(profile), (answer) => {
      const numbered = answer.steps.findIndex((s: Record<string, string>) => numberedStep(s.title));
      if (numbered >= 0) return { problem: `step ${numbered + 1}'s title ${JSON.stringify(answer.steps[numbered].title)} has a number: the book numbers the steps, so leave the number out` };
      const blank = answer.steps.findIndex((s: Record<string, string>) => !s.figureDescription.trim());
      if (blank >= 0) return { problem: `step ${blank + 1}'s figure description is empty: write one sentence that says what its picture shows` };
      const part = asPart(answer);
      const problem = languageProblem(profile, howToGroups(part));
      if (problem) return { problem };
      return lengthVerdict(part, targetWords);
    });
    const written = asPart(json);
    const part = marksCode(profile) ? (unmarked(written) as Part) : written; // the marks were for the check only
    return { part, words: countWords(part), figureDescriptions: json.steps.map((s: Record<string, string>) => s.figureDescription) };
  };

  const writePart = async (spec: WriterSpec, ref: PartRef | StoryRef, feedback: Feedback = {}): Promise<Written> => {
    const type = typeOf(spec);
    const book = spec.outline;
    if (!book) throw new WriterError('unsupported', 'write the outline first: a part is written from it');
    const { profile } = spec;
    if (type === 'picture' && ref.kind !== 'back-cover') {
      if (ref.kind !== 'story-part' && ref.kind !== 'lets-talk-and-play') throw new WriterError('unsupported', `a picture book has no part ${JSON.stringify(ref)}`);
      const picture = pictureBook(book);
      return ref.kind === 'story-part' ? writeStoryPart(spec, picture, ref.part, ref.pages) : writeLetsTalkAndPlay(spec, picture);
    }
    if (type === 'case' && ref.kind !== 'back-cover') {
      if (ref.kind !== 'case' && ref.kind !== 'extras') throw new WriterError('unsupported', `a case book has no part ${JSON.stringify(ref)}`);
      const cases = caseBook(book);
      chapterOf(book, ref.chapter);
      return ref.kind === 'case' ? writeCase(spec, cases, ref.chapter, ref.case, feedback.targetWords) : writeExtras(spec, cases, ref.chapter, feedback.targetWords);
    }
    if (type === 'how-to' && ref.kind !== 'back-cover') {
      if (ref.kind !== 'howto-chapter') throw new WriterError('unsupported', `a how-to has no part ${JSON.stringify(ref)}`);
      return writeHowTo(spec, book, ref.chapter, feedback);
    }
    if (ref.kind === 'chapter') {
      if (!Number.isInteger(ref.chapter) || ref.chapter < 0 || ref.chapter >= book.chapters.length) {
        throw new WriterError('unsupported', `the outline has no chapter ${ref.chapter}`);
      }
      const { targetWords } = feedback;
      const part = await ask<Part>(spec, 'write', chapterPrompt(profile, book, ref.chapter, targetWords), chapterSchema(profile), (json) => {
        const problem = languageProblem(profile, chapterGroups(json));
        if (problem) return { problem };
        return lengthVerdict(json, targetWords);
      });
      const returned = marksCode(profile) ? (unmarked(part) as Part) : part; // the marks were for the check only
      return { part: returned, words: countWords(returned) };
    }
    if (ref.kind === 'back-cover') {
      const part = await ask<Part>(spec, 'write', backCoverPrompt(profile, book), backCoverSchema(), (json) => {
        const problem = languageProblem(profile, { 'back cover': { titles: json.description as string[], bylines: true } });
        return problem ? { problem } : null;
      });
      return { part, words: countWords(part) };
    }
    throw new WriterError('unsupported', `a Course book has no part ${JSON.stringify(ref)}`);
  };

  return { outline, writePart };
}

const lengthVerdict = (json: unknown, targetWords: number | undefined): Verdict => {
  if (targetWords === undefined) return null;
  const words = countWords(json);
  const distance = Math.abs(words - targetWords) / targetWords;
  if (distance <= LENGTH_TOLERANCE) return null;
  return { miss: `it has ${words} words and about ${targetWords} are wanted`, distance };
};
