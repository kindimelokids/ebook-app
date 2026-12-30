import type { Key } from '../../languages/index.ts';
import type { BookContent } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { course } from '../themes/course.ts';
import type { Callout, ContentsEntry, Extra, Part, RenderInput, Run, Section, WorksheetItem } from '../types.ts';

type Json = Record<string, any>;

/** The order a chapter's extras follow it in (feature-05 AC18). */
const EXTRAS_ORDER = ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'] as const;
type ExtraKind = (typeof EXTRAS_ORDER)[number];
/** Each extra's short name, for the line that lists a chapter's extras (the sample's "Tips, worksheet, quiz, questions, self check"). */
const SHORT_NAMES: Record<ExtraKind, Key> = {
  tips: 'book.extras.short.tips',
  worksheet: 'book.extras.short.worksheet',
  mcqs: 'book.extras.short.mcqs',
  qna: 'book.extras.short.qna',
  checklist: 'book.extras.short.checklist',
};
/**
 * Each extra's note in the side column (`sample-screen.html`): its label, its text, and its ground: the checklist's is a key point
 * (`.callout.key`), the others' a tip's. The worksheet's is labelled with its heading, and its instructions come before its text.
 */
const NOTES: Record<ExtraKind, { label: Key; text: Key; variant: Callout['variant'] }> = {
  tips: { label: 'book.note.tips.label', text: 'book.note.tips', variant: 'tip' },
  worksheet: { label: 'book.extras.worksheet', text: 'book.note.worksheet', variant: 'tip' },
  mcqs: { label: 'book.note.mcqs.label', text: 'book.note.mcqs', variant: 'tip' },
  qna: { label: 'book.note.qna.label', text: 'book.note.qna', variant: 'tip' },
  checklist: { label: 'book.note.checklist.label', text: 'book.note.checklist', variant: 'key-point' },
};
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
  const { code } = content.profile.language;
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const bookTitleHead = run(cover.title, 'runningHead');

  /** The short names of the extras a chapter has, in their order. */
  const shortNames = (chapter: Json) => EXTRAS_ORDER.filter((kind) => chapter.extras[kind] !== undefined).map((kind) => fixed(SHORT_NAMES[kind], 'contentsSection').text);
  /** A list of names as a line of its own: its first letter in capitals, as the sample sets it (a script without capitals is unchanged). */
  const line = (text: string): Run => run(text.charAt(0).toLocaleUpperCase(code) + text.slice(1), 'contentsSection');
  /** The contents' row lists the extras with commas; the opener's joins the last one with "and", in the book's language. */
  const contentsExtras = (names: string[]) => line(names.join(', '));
  const openerExtras = (names: string[]) =>
    line(names.length === 1 ? names[0] : fixed('book.list.and', 'contentsSection', { first: names.slice(0, -1).join(', '), last: names.at(-1)! }).text);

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
      openerExtras: shortNames(chapter).length === 0 ? null : openerExtras(shortNames(chapter)),
    };
  });

  /** An extra's note; `before` is the worksheet's instructions, which open its note. */
  function note(kind: ExtraKind, before?: string): Callout {
    const { label, text, variant } = NOTES[kind];
    const fixedText = fixed(text, 'calloutText').text;
    return { variant, label: fixed(label, 'calloutLabel'), text: run(before === undefined ? fixedText : `${before} ${fixedText}`, 'calloutText') };
  }

  function extra(id: string, kind: ExtraKind, value: any): Extra {
    switch (kind) {
      case 'tips':
        return {
          id,
          note: note(kind),
          kind,
          heading: fixed('book.extras.tips', 'extrasHeading'),
          tips: (value as Json[]).map((tip) => ({ heading: tip.heading === undefined ? null : run(tip.heading, 'question'), text: run(tip.text, 'body') })),
        };
      case 'worksheet':
        return {
          id,
          note: note(kind, value.instructions),
          kind,
          heading: fixed('book.extras.worksheet', 'extrasHeading'),
          title: value.title === undefined ? null : run(value.title, 'extrasHeading'),
          items: (value.items as Json[]).map(worksheetItem),
        };
      case 'mcqs':
        return {
          id,
          note: note(kind),
          kind,
          heading: fixed('book.extras.mcqs', 'extrasHeading'),
          questions: (value as Json[]).map((mcq, q) => ({
            number: q + 1,
            question: run(mcq.question, 'question'),
            options: (mcq.options as string[]).map((option, o) => ({ label: fixed(OPTION_KEYS[o], 'optionLetter'), text: run(option, 'option') })),
          })),
        };
      case 'qna':
        return { id, note: note(kind), kind, heading: fixed('book.extras.qna', 'extrasHeading'), questions: (value as Json[]).map((q, k) => ({ number: k + 1, question: run(q.question, 'question') })) };
      case 'checklist':
        return {
          id,
          note: note(kind),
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
  // The key's opening line: a sentence on quiz letters when a chapter has a quiz, one on model answers when one has questions.
  const keyNote = (['mcqs', 'qna'] as const).filter((kind) => answered.some(({ c }) => c.extras[kind] !== undefined)).map((kind) => fixed(`book.answerKey.note.${kind}`, 'answerKey').text);
  const answerKey: Extract<Part, { kind: 'answer-key' }> | null =
    answered.length === 0
      ? null
      : {
          kind: 'answer-key',
          folio: true,
          id: 'answer-key',
          title: fixed('book.answerKey', 'answerKeyTitle'),
          runningHead: { odd: fixed('book.answerKey', 'runningHead'), even: fixed('book.answerKey', 'runningHead') },
          note: run(keyNote.join(' '), 'answerKey'),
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

  const entries: ContentsEntry[] = chapters.flatMap((chapter, i) => [
    {
      level: 'chapter' as const,
      number: String(chapter.number),
      text: run(chapter.title.text, 'contentsChapter'),
      target: chapter.id,
      extras: chapter.extras.length === 0 ? null : { text: contentsExtras(shortNames(chaptersIn[i])), target: chapter.extras[0].id },
    },
    ...chapter.sections.map((s) => ({ level: 'section' as const, number: s.number, text: run(s.heading.text, 'contentsSection'), target: s.id })),
  ]);
  if (answerKey) entries.push({ level: 'answer-key', number: null, text: run(answerKey.title.text, 'contentsChapter'), target: answerKey.id });

  return { parts: [...chapters, ...(answerKey ? [answerKey] : [])], entries };
}
