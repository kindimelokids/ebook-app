import { OFFERED, t, type Key } from '../../languages/index.ts';
import type { BookContent } from '../../book-model/index.ts';
import { colours, fontsFor, frames, page, px, spacingMm, stylesFor } from '../themes/course.ts';
import type { ContentsEntry, DisclaimerWording, Extra, ImageElement, Part, PlaceRef, RenderInput, Run, Section, StyleName, WorksheetItem } from '../types.ts';

type Json = Record<string, any>;
type Pictures = ReadonlyMap<string, Uint8Array>;

/** The order a chapter's extras follow it in (feature-05 AC18). */
const EXTRAS_ORDER = ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'] as const;
const OPTION_KEYS: Key[] = ['book.option.1', 'book.option.2', 'book.option.3', 'book.option.4'];
/** The order the disclaimer page sets its wordings in, whatever order the content holds them in (feature-04 AC26). */
const DISCLAIMER_ORDER: readonly DisclaimerWording['kind'][] = ['medical', 'legal', 'financial'];

/**
 * Lays a Course / workbook book out by its template (feature-05 §A, §B, §F, §G; `style-spec.md`). The content is taken as valid:
 * `book-model.validate` is what checks it.
 */
export function composeCourse(content: BookContent, format: 'screen', pictures: Pictures): RenderInput {
  const { code, script, direction: dir } = content.profile.language;
  const lang = OFFERED.find((l) => l === code);

  /** A fixed word of the template in the book's language; never another language's (AC5). */
  const word = (key: Key, params: Record<string, string | number> = {}): string => {
    if (lang === undefined) throw new Error(`no wording for "${key}" in language "${code}"`);
    return t(key, lang, params);
  };
  const run = (text: string, style: StyleName): Run => ({ text, style, lang: code, dir });
  const fixed = (key: Key, style: StyleName, params: Record<string, string | number> = {}): Run => run(word(key, params), style);
  const image = (placeRef: PlaceRef, asset: string): ImageElement => {
    const { widthMm, heightMm } = frames[placeRef];
    return { placeRef, asset, widthMm, heightMm, widthPx: px(widthMm), heightPx: px(heightMm), bytes: pictures.get(asset) ?? null };
  };

  const { cover } = content;
  const chaptersIn: Json[] = (content.body as Json).chapters;
  const subtitle = (style: StyleName) => (cover.subtitle === undefined ? null : run(cover.subtitle, style));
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
      extras: EXTRAS_ORDER.filter((kind) => chapter.extras[kind] !== undefined).map((kind) => extra(kind, chapter.extras[kind])),
    };
  });

  function extra(kind: (typeof EXTRAS_ORDER)[number], value: any): Extra {
    switch (kind) {
      case 'tips':
        return {
          kind,
          heading: fixed('book.extras.tips', 'extrasHeading'),
          tips: (value as Json[]).map((tip) => ({ heading: tip.heading === undefined ? null : run(tip.heading, 'question'), text: run(tip.text, 'body') })),
        };
      case 'worksheet':
        return {
          kind,
          heading: fixed('book.extras.worksheet', 'extrasHeading'),
          title: value.title === undefined ? null : run(value.title, 'extrasHeading'),
          instructions: value.instructions === undefined ? null : run(value.instructions, 'body'),
          items: (value.items as Json[]).map(worksheetItem),
        };
      case 'mcqs':
        return {
          kind,
          heading: fixed('book.extras.mcqs', 'extrasHeading'),
          questions: (value as Json[]).map((mcq, q) => ({
            number: q + 1,
            question: run(mcq.question, 'question'),
            options: (mcq.options as string[]).map((option, o) => ({ label: fixed(OPTION_KEYS[o], 'optionLetter'), text: run(option, 'option') })),
          })),
        };
      case 'qna':
        return { kind, heading: fixed('book.extras.qna', 'extrasHeading'), questions: (value as Json[]).map((q, k) => ({ number: k + 1, question: run(q.question, 'question') })) };
      case 'checklist':
        return {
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

  // The disclaimer page, when the book has one: each wording's heading and paragraphs, as stored, in the book's language (AC8).
  const disclaimerPage = content.disclaimerPage as { wordings: Json[] } | null;
  const disclaimer: Extract<Part, { kind: 'disclaimer' }> | null =
    disclaimerPage === null
      ? null
      : {
          kind: 'disclaimer',
          folio: false,
          wordings: DISCLAIMER_ORDER.flatMap((kind) => disclaimerPage.wordings.filter((w) => w.kind === kind)).map((w) => ({
            kind: w.kind,
            heading: run(w.heading, 'sectionHeading'),
            paragraphs: (w.paragraphs as string[]).map((p) => run(p, 'body')),
          })),
        };

  const entries: ContentsEntry[] = chapters.flatMap((chapter) => [
    { level: 'chapter' as const, number: String(chapter.number), text: run(chapter.title.text, 'contentsChapter'), target: chapter.id },
    ...chapter.sections.map((s) => ({ level: 'section' as const, number: s.number, text: run(s.heading.text, 'contentsSection'), target: s.id })),
  ]);
  if (answerKey) entries.push({ level: 'answer-key', number: null, text: run(answerKey.title.text, 'contentsChapter'), target: answerKey.id });

  const parts: Part[] = [
    { kind: 'cover', folio: false, title: run(cover.title, 'coverTitle'), subtitle: subtitle('coverSubtitle'), author: run(cover.author, 'coverAuthor'), image: image('cover', cover.image.asset) },
    { kind: 'title-page', folio: false, title: run(cover.title, 'titlePageTitle'), subtitle: subtitle('titlePageSubtitle'), author: run(cover.author, 'titlePageAuthor') },
    { kind: 'copyright', folio: false, line: fixed('book.copyright', 'copyright', { year: content.copyrightPage.year, author: cover.author }), title: run(cover.title, 'copyright') },
    ...(disclaimer ? [disclaimer] : []),
    { kind: 'contents', folio: false, title: fixed('book.contents', 'contentsTitle'), entries },
    ...chapters,
    ...(answerKey ? [answerKey] : []),
    { kind: 'back-cover', folio: false, title: run(cover.title, 'backCoverTitle'), description: content.backCover.description.map((p) => run(p, 'backCoverText')), author: run(cover.author, 'backCoverAuthor') },
  ];

  return {
    format,
    language: { code, dir },
    page: structuredClone(page),
    colours: structuredClone(colours),
    styles: stylesFor(script),
    fonts: fontsFor(script),
    spacingMm: { ...spacingMm, steps: [...spacingMm.steps] },
    parts,
  };
}
