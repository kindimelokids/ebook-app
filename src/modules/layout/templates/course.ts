import type { Key } from '../../languages/index.ts';
import type { BookContent } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { course } from '../themes/course.ts';
import type { ContentsEntry, Extra, Part, RenderInput, Section, WorksheetItem } from '../types.ts';

type Json = Record<string, any>;

/** The order a chapter's extras follow it in (feature-05 AC18). */
const EXTRAS_ORDER = ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'] as const;
/** What joins the extras' headings on the contents' extras row (the render's own line on the chapter opener uses the same). */
const EXTRAS_JOIN = ' \u00b7 ';
const OPTION_KEYS: Key[] = ['book.option.1', 'book.option.2', 'book.option.3', 'book.option.4'];

/**
 * Lays a Course / workbook book out by its template (feature-05 §A, §B, §F, §G; `style-spec.md`): the front pages every type
 * shares, in the course theme, with the Course body. The content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeCourse(content: BookContent, format: 'screen', pictures: ReadonlyMap<string, Uint8Array>): RenderInput {
  return composeBook(content, format, course, pictures, (kit) => courseBody(content, kit));
}

/** The Course body: its chapters, each with its sections, summary and extras, then the answer key; and what the contents list. */
function courseBody(content: BookContent, { run, fixed, image }: KitOf<typeof course>): Body {
  const { cover } = content;
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const bookTitleHead = run(cover.title, 'runningHead');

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
      extras: EXTRAS_ORDER.filter((kind) => chapter.extras[kind] !== undefined).map((kind) => extra(`chapter-${n}-extras-${kind}`, kind, chapter.extras[kind])),
    };
  });

  function extra(id: string, kind: (typeof EXTRAS_ORDER)[number], value: any): Extra {
    switch (kind) {
      case 'tips':
        return {
          id,
          kind,
          heading: fixed('book.extras.tips', 'extrasHeading'),
          tips: (value as Json[]).map((tip) => ({ heading: tip.heading === undefined ? null : run(tip.heading, 'question'), text: run(tip.text, 'body') })),
        };
      case 'worksheet':
        return {
          id,
          kind,
          heading: fixed('book.extras.worksheet', 'extrasHeading'),
          title: value.title === undefined ? null : run(value.title, 'extrasHeading'),
          instructions: value.instructions === undefined ? null : run(value.instructions, 'body'),
          items: (value.items as Json[]).map(worksheetItem),
        };
      case 'mcqs':
        return {
          id,
          kind,
          heading: fixed('book.extras.mcqs', 'extrasHeading'),
          questions: (value as Json[]).map((mcq, q) => ({
            number: q + 1,
            question: run(mcq.question, 'question'),
            options: (mcq.options as string[]).map((option, o) => ({ label: fixed(OPTION_KEYS[o], 'optionLetter'), text: run(option, 'option') })),
          })),
        };
      case 'qna':
        return { id, kind, heading: fixed('book.extras.qna', 'extrasHeading'), questions: (value as Json[]).map((q, k) => ({ number: k + 1, question: run(q.question, 'question') })) };
      case 'checklist':
        return {
          id,
          kind,
          heading: fixed('book.extras.checklist', 'extrasHeading'),
          columns: (['book.checklist.statement', 'book.checklist.yes', 'book.checklist.partly', 'book.checklist.notYet'] as Key[]).map((k) => fixed(k, 'tableHeader')),
          statements: (value as string[]).map((s) => run(s, 'checkStatement')),
        };
    }
  }

  function worksheetItem(item: Json): WorksheetItem {
    switch (item.kind) {
      case 'choose':
        return { kind: 'choose', label: run(item.label, 'fieldLabel'), options: (item.options as string[]).map((o) => run(o, 'option')) };
      case 'table':
        return {
          kind: 'table',
          columns: (item.columns as string[]).map((c) => run(c, 'tableHeader')),
          rows: (item.rows as string[][]).map((row) => row.map((cell) => run(cell, 'tableText'))),
          blankRows: item.blankRows ?? 0,
        };
      case 'draw':
        return { kind: 'draw', label: run(item.label, 'fieldLabel') };
      case 'write':
        return { kind: 'write', label: run(item.label, 'fieldLabel') };
      default:
        throw new Error(`a worksheet item of kind "${item.kind}" is not in the schema`);
    }
  }

  // The answer key: only when the book has MCQs or QnA, after the last chapter, grouped under each chapter's heading, "Chapter N: title" with N the chapter's own number (AC20).
  const answered = chaptersIn.flatMap((c, i) => (c.extras.mcqs !== undefined || c.extras.qna !== undefined ? [{ n: i + 1, c }] : []));
  const answerKey: Extract<Part, { kind: 'answer-key' }> | null =
    answered.length === 0
      ? null
      : {
          kind: 'answer-key',
          folio: true,
          id: 'answer-key',
          title: fixed('book.answerKey', 'answerKeyTitle'),
          runningHead: { odd: fixed('book.answerKey', 'runningHead'), even: fixed('book.answerKey', 'runningHead') },
          chapters: answered.map(({ n, c }) => ({
            title: fixed('book.chapter.runningHead', 'answerKeyHeading', { n, title: c.title }),
            mcqs: ((c.extras.mcqs ?? []) as Json[]).map((mcq, q) => ({
              number: q + 1,
              answer: mcq.answer === null ? null : fixed(OPTION_KEYS[mcq.answer], 'answerKey'),
              explanation: mcq.explanation === undefined ? null : run(mcq.explanation, 'answerKey'),
            })),
            qna: ((c.extras.qna ?? []) as Json[]).map((q, k) => ({ number: k + 1, modelAnswer: run(q.modelAnswer, 'answerKey') })),
          })),
        };

  const entries: ContentsEntry[] = chapters.flatMap((chapter) => [
    {
      level: 'chapter' as const,
      number: String(chapter.number),
      text: run(chapter.title.text, 'contentsChapter'),
      target: chapter.id,
      extras: chapter.extras.length === 0 ? null : { text: run(chapter.extras.map((e) => e.heading.text).join(EXTRAS_JOIN), 'contentsSection'), target: chapter.extras[0].id },
    },
    ...chapter.sections.map((s) => ({ level: 'section' as const, number: s.number, text: run(s.heading.text, 'contentsSection'), target: s.id })),
  ]);
  if (answerKey) entries.push({ level: 'answer-key', number: null, text: run(answerKey.title.text, 'contentsChapter'), target: answerKey.id });

  return { parts: [...chapters, ...(answerKey ? [answerKey] : [])], entries };
}
