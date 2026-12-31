import type { BookContent } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { course } from '../themes/course.ts';
import type { ContentsEntry, Part, RenderInput, Section } from '../types.ts';
import { answerKeyOf, extrasLine, extrasOf, shortNames } from './extras.ts';

type Json = Record<string, any>;

/**
 * Lays a Course / workbook book out by its template (feature-05 §A, §B, §F, §G; `style-spec.md`): the front pages every type
 * shares, in the course theme, with the Course body. The content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeCourse(content: BookContent, format: 'screen', pictures: ReadonlyMap<string, Uint8Array>): RenderInput {
  return composeBook(content, format, course, pictures, (kit) => courseBody(content, kit));
}

/** The Course body: its chapters, each with its sections, summary and extras, then the answer key; and what the contents list. */
function courseBody(content: BookContent, kit: KitOf<typeof course>): Body {
  const { run, fixed, image } = kit;
  const { cover } = content;
  const { code } = content.profile.language;
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const bookTitleHead = run(cover.title, 'runningHead');

  /** The contents' row lists the extras with commas; the opener's joins the last one with "and", in the book's language. */
  const contentsExtras = (names: string[]) => extrasLine(kit, code, names.join(', '));
  const openerExtras = (names: string[]) =>
    extrasLine(kit, code, names.length === 1 ? names[0] : fixed('book.list.and', 'contentsSection', { first: names.slice(0, -1).join(', '), last: names.at(-1)! }).text);

  const chapters = chaptersIn.map((chapter, i): Extract<Part, { kind: 'chapter' }> => {
    const n = i + 1;
    const sections = (chapter.sections as Json[]).map((section, j): Section => ({
      id: `section-${n}-${j + 1}`,
      number: `${n}.${j + 1}`,
      heading: run(section.heading, 'sectionHeading'),
      paragraphs: (section.paragraphs as string[]).map((p) => run(p, 'body')),
      figure: section.figure === null ? null : { image: image('section-figure', section.figure.image.asset), caption: run(section.figure.caption, 'caption') },
      callouts: (section.callouts as Json[]).map((c) => ({
        variant: c.kind,
        label: fixed(c.kind === 'tip' ? 'book.callout.tip' : 'book.callout.keyPoint', 'calloutLabel'),
        text: run(c.text, 'calloutText'),
      })),
    }));
    return {
      kind: 'chapter',
      folio: true,
      id: `chapter-${n}`,
      number: n,
      numeral: run(String(n), 'chapterNumeral'),
      kicker: fixed('book.chapter', 'chapterKicker', { n }),
      title: run(chapter.title, 'chapterTitle'),
      intro: chapter.intro === undefined ? null : run(chapter.intro, 'lead'),
      image: image('chapter-opener', chapter.openerImage.asset),
      runningHead: { odd: fixed('book.chapter.runningHead', 'runningHead', { n, title: chapter.title }), even: bookTitleHead },
      sections,
      summary: { label: fixed('book.summary', 'summaryLabel'), paragraphs: (chapter.summary as string[]).map((p) => run(p, 'body')) },
      extras: extrasOf(kit, n, chapter.extras),
      openerExtras: shortNames(kit, chapter.extras).length === 0 ? null : openerExtras(shortNames(kit, chapter.extras)),
    };
  });

  const answerKey = answerKeyOf(kit, chaptersIn, (title) => ({ odd: run(title, 'runningHead'), even: run(title, 'runningHead') }));

  const entries: ContentsEntry[] = chapters.flatMap((chapter, i) => [
    {
      level: 'chapter' as const,
      number: String(chapter.number),
      text: run(chapter.title.text, 'contentsChapter'),
      target: chapter.id,
      extras: chapter.extras.length === 0 ? null : { text: contentsExtras(shortNames(kit, chaptersIn[i].extras)), target: chapter.extras[0].id },
    },
    ...chapter.sections.map((s) => ({ level: 'section' as const, number: s.number, text: run(s.heading.text, 'contentsSection'), target: s.id })),
  ]);
  if (answerKey) entries.push({ level: 'answer-key', number: null, text: run(answerKey.title.text, 'contentsChapter'), target: answerKey.id });

  return { parts: [...chapters, ...(answerKey ? [answerKey] : [])], entries };
}
