import type { Key } from '../../languages/index.ts';
import type { BookContent, CaseHeadingSet } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { casePage, caseTheme } from '../themes/case.ts';
import type { Case, CaseBlock, CaseExtra, ContentsEntry, Part, RenderInput } from '../types.ts';
import { answerKeyOf, extrasLine, extrasOf, shortNames } from './extras.ts';

type Json = Record<string, any>;

/**
 * The words of each heading set, in the order a case's parts hold them (feature-05 AC13; `book-model.casePartsOf`). The last part
 * of each set, Complications or What can go wrong, is set on the alert ground (style-spec §Case page, row 7).
 */
const HEADINGS: Record<CaseHeadingSet, Key[]> = {
  medical: ['complaints', 'diagnosis', 'investigations', 'treatment', 'advice', 'followUp', 'complications'].map((k) => `case.heading.medical.${k}` as Key),
  general: ['situation', 'whatItIs', 'howToCheck', 'whatToDo', 'advice', 'whenToReview', 'whatCanGoWrong'].map((k) => `case.heading.general.${k}` as Key),
};
const ALERT_PART = 6;

/** A column's name as written, without its outer white space or the marks at its end: colons, full stops, the visarga (ः) typed as a colon. */
const shownName = (name: string): string => name.trim().replace(/[\s:.\u0903]+$/u, '');
/** A column's name as names are compared: NFC (so ख़ is one spelling), runs of white space as one, lower case. */
const nameKey = (name: string): string => shownName(name).normalize('NFC').replace(/\s+/gu, ' ').toLowerCase();

/**
 * The usual names of a Treatment table's second and third columns, the dose and the note, in English and Hindi
 * (owner-delegated 2026-12-31: recommended option). A cell under one of them prints bare, as the approved row draws it; under any
 * other name, or a usual name in the other place, its column's name prints before it. The writer asks for "Dose" and "Note" in the
 * book's language (`writer` case prompt).
 */
const USUAL_NAMES: Record<number, Set<string>> = {
  1: new Set(['dose', 'dosage', 'खुराक', 'ख़ुराक', 'मात्रा', 'डोज़', 'डोज'].map(nameKey)),
  2: new Set(['note', 'notes', 'टिप्पणी', 'नोट'].map(nameKey)),
};

/**
 * Lays a reference / case book out by its template (feature-05 §A, §C, §F, §G; the case theme's `style-spec.md`): the front pages
 * every type shares, in the case theme, with the case body. The content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeCase(content: BookContent, format: 'screen', pictures: ReadonlyMap<string, Uint8Array>): RenderInput {
  return composeBook(content, format, caseTheme, pictures, (kit) => caseBody(content, kit));
}

/**
 * The case body: its chapters by category, each with its cases and then its extras, then the answer key; and what the contents
 * list: every chapter, every case under it with the number its page shows, the chapter's extras, and the answer key (D9).
 */
function caseBody(content: BookContent, kit: KitOf<typeof caseTheme>): Body {
  const { run, fixed, image } = kit;
  const { cover } = content;
  const { code } = content.profile.language;
  const set = content.profile.caseHeadingSet;
  if (set === undefined) throw new Error('a case book has no caseHeadingSet in its profile');
  // The headings first: a language with no words for them fails naming a heading key (AC13 in the book's language).
  const headings = HEADINGS[set].map((key) => fixed(key, 'casePartHeading'));
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const bookTitleHead = run(cover.title, 'runningHead');

  const block = (b: Json): CaseBlock => {
    switch (b.kind) {
      case 'paragraph':
        return { kind: 'paragraph', text: run(b.text, 'body') };
      case 'list':
        return { kind: 'list', items: (b.items as string[]).map((item) => run(item, 'body')) };
      // The Treatment row's numbered lines (style-spec §Case page, row 4): a row a line, the dose (its second cell) bold, no header
      // line, so a short row costs a line of the row's five, as a bullet does (round 1, High 1). A cell whose column is not the dose
      // or the note by a usual name has that name before it, small, as a part heading is (f1 round 1, High 1); its labels can make a
      // row wrap (an English two-dose row measured two lines), and a part over its room is reported as overflow, never cut unseen.
      case 'table': {
        const labels = (b.columns as string[]).map((name, k) => (k === 0 || USUAL_NAMES[k]?.has(nameKey(name)) || nameKey(name) === '' ? null : run(`${shownName(name)}:`, 'casePartHeading')));
        const labelled = labels.some((label) => label !== null);
        return {
          kind: 'numbered',
          lines: (b.rows as string[][]).map((row, n) => ({
            number: run(`${n + 1}.`, 'body'),
            cells: row.map((cell, k) => run(cell, k === 1 ? 'caseDose' : 'body')),
            ...(labelled ? { labels: labels.map((label) => (label === null ? null : { ...label })) } : {}),
          })),
        };
      }
      default:
        throw new Error(`a case block of kind "${b.kind}" is not in the schema`);
    }
  };

  /** Cases are numbered through the book ("Case 5"), as each page and the contents show them. */
  let caseNumber = 0;
  const numbers = new Map<string, number>();
  const chapters = chaptersIn.map((chapter, i): Extract<Part, { kind: 'case-chapter' }> => {
    const n = i + 1;
    const cases = (chapter.cases as Json[]).map((c, j): Case => {
      caseNumber += 1;
      const id = `case-${n}-${j + 1}`;
      numbers.set(id, caseNumber);
      return {
        id,
        partRef: { kind: 'case', chapter: i, case: j },
        number: fixed('case.number', 'caseNumber', { n: caseNumber }),
        title: run(c.title, 'caseTitle'),
        photo: image('case-photo', c.photo.asset),
        parts: (c.parts as Json[][]).map((blocks, k) => ({ heading: { ...headings[k] }, blocks: blocks.map(block), alert: k === ALERT_PART })),
      };
    });
    return {
      kind: 'case-chapter',
      folio: true,
      id: `chapter-${n}`,
      number: n,
      kicker: fixed('book.chapter', 'chapterKicker', { n }),
      title: run(chapter.title, 'chapterTitle'),
      titleLong: run(chapter.title, 'chapterTitleLong'),
      band: { kicker: fixed('book.chapter', 'bandKicker', { n }), title: run(chapter.title, 'bandTitle'), titleLong: run(chapter.title, 'bandTitleLong') },
      extrasBand: { kicker: fixed('book.chapter', 'bandKicker', { n }), title: fixed('case.extras', 'bandTitle'), titleLong: fixed('case.extras', 'bandTitleLong') },
      runningHead: { left: bookTitleHead, right: run(chapter.title, 'runningHead') },
      frame: structuredClone(casePage),
      cases,
      // Only the worksheet keeps its note, its line of use (`.ws-intro`); the case sample sets none for the other extras.
      extras: extrasOf(kit, n, chapter.extras).map((e): CaseExtra => (e.kind === 'worksheet' ? e : { ...e, note: null })),
    };
  });

  const answerKey = answerKeyOf(kit, chaptersIn, (title) => ({ left: bookTitleHead, right: run(title, 'runningHead') }));

  const entries: ContentsEntry[] = chapters.flatMap((chapter, i) => [
    {
      level: 'chapter' as const,
      number: String(chapter.number),
      text: run(chapter.title.text, 'contentsChapter'),
      target: chapter.id,
      extras: chapter.extras.length === 0 ? null : { text: extrasLine(kit, code, shortNames(kit, chaptersIn[i].extras).join(', ')), target: chapter.extras[0].id },
    },
    ...chapter.cases.map((c): ContentsEntry => ({ level: 'section', number: String(numbers.get(c.id)), text: run(c.title.text, 'contentsSection'), target: c.id })),
  ]);
  if (answerKey) entries.push({ level: 'answer-key', number: null, text: run(answerKey.title.text, 'contentsChapter'), target: answerKey.id });

  return { parts: [...chapters, ...(answerKey ? [answerKey] : [])], entries };
}
