import type { Key } from '../../languages/index.ts';
import type { BookContent } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { howToTheme } from '../themes/how-to.ts';
import type { ContentsEntry, HowToExtra, HowToStep, Part, RenderInput, Run, StyleName } from '../types.ts';
import { answerKeyOf, extrasOf } from './extras.ts';

type Json = Record<string, any>;

/** The five part headings of a chapter, in feature-05 AC14's order. */
const PART_KEYS = {
  achieve: 'howto.part.achieve',
  needs: 'howto.part.needs',
  steps: 'howto.part.steps',
  mistakes: 'howto.part.mistakes',
  check: 'howto.part.check',
} as const satisfies Record<string, Key>;

/**
 * Lays a how-to / guide out by its template (feature-05 §A, §D, §F, §G; the how-to theme's `style-spec.md`): the front pages every
 * type shares, in the how-to theme, with the how-to body. The theme's page carries the how-to's own lengths, which also tell `render`
 * to draw its pages in the how-to sample's arrangement. The content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeHowTo(content: BookContent, format: 'screen', pictures: ReadonlyMap<string, Uint8Array>): RenderInput {
  return composeBook(content, format, howToTheme, pictures, (kit) => howToBody(content, kit));
}

/** The same run in another style of the theme. */
const restyled = (run: Run, style: StyleName): Run => ({ ...run, style });

/**
 * The how-to body: its chapters, each with its title, five parts and extras, then the answer key; and what the contents list: every
 * chapter with its number, and the answer key (style-spec §Front and back matter, Contents).
 */
function howToBody(content: BookContent, kit: KitOf<typeof howToTheme>): Body {
  const { run, fixed, image } = kit;
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const bookTitleHead = run(content.cover.title, 'runningHead');
  // The headings first: a language with no words for them fails naming a heading key (AC14 in the book's language).
  const headings = Object.fromEntries(Object.entries(PART_KEYS).map(([part, key]) => [part, fixed(key, 'partHeading')])) as Record<keyof typeof PART_KEYS, Run>;
  const body = (texts: string[]) => texts.map((text) => run(text, 'body'));

  /**
   * A chapter's extras, in AC18's order, only those ordered, as the how-to sample sets them: each under the template's heading (its
   * quiz's in its own words), with the line under it the sample sets (the tips' and the quiz's the template's, the worksheet's its
   * instructions, the checklist's the tick line); a tip's title and text in a tip card's styles, a worksheet's options and title in
   * its rows' and a step's, the checklist under a part heading with a tick box a statement.
   */
  const extras = (n: number, extrasIn: Json): HowToExtra[] =>
    extrasOf(kit, n, extrasIn).map((e): HowToExtra => {
      switch (e.kind) {
        case 'tips':
          return { ...e, note: fixed('howto.note.tips', 'body'), tips: e.tips.map((tip) => ({ heading: tip.heading && restyled(tip.heading, 'calloutLabel'), text: restyled(tip.text, 'calloutText') })) };
        case 'worksheet':
          return {
            ...e,
            note: run(extrasIn.worksheet.instructions, 'body'),
            title: e.title && restyled(e.title, 'stepTitle'),
            items: e.items.map((item) => (item.kind === 'choose' ? { ...item, options: item.options.map((o) => restyled(o, 'tableText')) } : item)),
          };
        case 'mcqs':
          return { ...e, note: fixed('howto.note.mcqs', 'body'), heading: fixed('howto.extras.mcqs', 'extrasHeading') };
        case 'qna':
          return { ...e, note: null };
        case 'checklist':
          return { ...e, note: fixed('howto.note.checklist', 'tableText'), heading: restyled(e.heading, 'partHeading'), columns: [] };
      }
    });

  const chapters = chaptersIn.map((chapter, i): Extract<Part, { kind: 'howto-chapter' }> => {
    const n = i + 1;
    return {
      kind: 'howto-chapter',
      folio: true,
      id: `chapter-${n}`,
      partRef: { kind: 'howto-chapter', chapter: i },
      number: n,
      numeral: run(String(n), 'chapterNumeral'),
      title: run(chapter.title, 'chapterTitle'),
      runningHead: { odd: run(chapter.title, 'runningHead'), even: bookTitleHead },
      achieve: { heading: { ...headings.achieve }, paragraphs: body(chapter.achieve) },
      needs: { heading: { ...headings.needs }, items: body(chapter.needs) },
      steps: {
        heading: { ...headings.steps },
        steps: (chapter.steps as Json[]).map((step, j): HowToStep => ({
          number: run(String(j + 1), 'stepNumber'),
          title: run(step.title, 'stepTitle'),
          paragraphs: body(step.text),
          // An unfilled place is no figure at all: nothing is drawn for it, and the text closes up (AC22).
          figure: step.figure === null ? null : { image: image('step-figure', step.figure.image.asset), caption: run(step.figure.caption, 'caption') },
        })),
      },
      mistakes: { heading: { ...headings.mistakes }, items: body(chapter.mistakes) },
      check: { heading: { ...headings.check }, paragraphs: body(chapter.check) },
      extras: extras(n, chapter.extras),
    };
  });

  const answerKey = answerKeyOf(kit, chaptersIn, (title) => ({ odd: run(title, 'runningHead'), even: bookTitleHead }));
  const key = answerKey && { ...answerKey, headings: { mcqs: fixed('howto.answerKey.mcqs', 'answerKeyLabel'), qna: fixed('howto.answerKey.qna', 'answerKeyLabel') } };

  const entries: ContentsEntry[] = chapters.map((chapter) => ({ level: 'chapter', number: String(chapter.number), text: run(chapter.title.text, 'contentsChapter'), target: chapter.id, extras: null }));
  if (key) entries.push({ level: 'answer-key', number: null, text: run(key.title.text, 'contentsChapter'), target: key.id });

  return { parts: [...chapters, ...(key ? [key] : [])], entries };
}
