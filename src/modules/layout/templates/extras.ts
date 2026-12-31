import type { Key } from '../../languages/index.ts';
import type { Kit } from '../front-matter.ts';
import type { Callout, Extra, Part, Run, RunningHead, WorksheetItem } from '../types.ts';

type Json = Record<string, any>;

/**
 * A chapter's extras and the book's answer key, as every type with chapters composes them (feature-05 §F): the Course book's, the
 * case book's and the how-to's are the same parts, each in its own theme's styles of these names (the how-to restyles a few runs to
 * the sample's, `templates/how-to.ts`).
 */
export type ExtrasStyle =
  | 'calloutLabel' | 'calloutText' | 'body'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKey' | 'runningHead';
export type ExtrasKit = Kit<never, ExtrasStyle>;
/** What the contents' line of a chapter's extras is made with: its short names, in the style of a contents row under a chapter. */
type ExtrasLineKit = Kit<never, 'contentsSection'>;

/** The order a chapter's extras follow it in (feature-05 AC18). */
export const EXTRAS_ORDER = ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'] as const;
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

/** The kinds of extras a chapter has, in their order. */
const kindsOf = (extras: Json): ExtraKind[] => EXTRAS_ORDER.filter((kind) => extras[kind] !== undefined);

/** The short names of the extras a chapter has, in their order. */
export const shortNames = ({ fixed }: ExtrasLineKit, extras: Json): string[] => kindsOf(extras).map((kind) => fixed(SHORT_NAMES[kind], 'contentsSection').text);

/** A list of names as a line of its own: its first letter in capitals, as the sample sets it (a script without capitals is unchanged). */
export const extrasLine = ({ run }: ExtrasLineKit, code: string, text: string): Run => run(text.charAt(0).toLocaleUpperCase(code) + text.slice(1), 'contentsSection');

/** A chapter's extras, in AC18's order, only those it has; `n` is the chapter's number, which makes each extra's id. */
export function extrasOf(kit: ExtrasKit, n: number, extras: Json): Extra[] {
  const { run, fixed } = kit;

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

  return kindsOf(extras).map((kind) => extra(`chapter-${n}-extras-${kind}`, kind, extras[kind]));
}

/**
 * The answer key: only when the book has MCQs or QnA, after the last chapter, grouped under each chapter's heading, "Chapter N:
 * title" with N the chapter's own number (AC20). `runningHead` makes its pages' running head from its title's words.
 */
export function answerKeyOf(kit: ExtrasKit, chaptersIn: Json[], runningHead: (title: string) => RunningHead): Extract<Part, { kind: 'answer-key' }> | null {
  const { run, fixed } = kit;
  const answered = chaptersIn.flatMap((c, i) => (c.extras.mcqs !== undefined || c.extras.qna !== undefined ? [{ n: i + 1, c }] : []));
  if (answered.length === 0) return null;
  // The key's opening line: a sentence on quiz letters when a chapter has a quiz, one on model answers when one has questions.
  const keyNote = (['mcqs', 'qna'] as const).filter((kind) => answered.some(({ c }) => c.extras[kind] !== undefined)).map((kind) => fixed(`book.answerKey.note.${kind}`, 'answerKey').text);
  return {
    kind: 'answer-key',
    folio: true,
    id: 'answer-key',
    title: fixed('book.answerKey', 'answerKeyTitle'),
    runningHead: runningHead(fixed('book.answerKey', 'runningHead').text),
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
}
