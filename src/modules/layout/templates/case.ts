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
      case 'table':
        return { kind: 'table', columns: (b.columns as string[]).map((c) => run(c, 'tableHeader')), rows: (b.rows as string[][]).map((row) => row.map((cell) => run(cell, 'tableText'))) };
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
      band: { kicker: fixed('book.chapter', 'bandKicker', { n }), title: run(chapter.title, 'bandTitle') },
      extrasBand: { kicker: fixed('book.chapter', 'bandKicker', { n }), title: fixed('case.extras', 'bandTitle') },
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
