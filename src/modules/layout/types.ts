import type { PartRef } from '../book-model/index.ts';

/**
 * The engine-neutral `RenderInput` (ADR 0003 Decision 2): what `render` draws, with every theme value resolved. Nothing here
 * names an engine: no engine string, type or file name. Text is plain, as the book holds it; whoever draws it escapes it.
 */

/** The file formats `layout` composes. The print interior, wrap cover and EPUB are feature 08's. */
export type Format = 'screen';

/** One colour, with the RGB value the screen PDF uses and the CMYK value the print files use (ADR 0003 Decisions 2, 4). */
export type Colour = { rgb: string; cmyk: readonly [c: number, m: number, y: number, k: number] };

/** A text style, resolved for the book's script: the font families in order of preference, size, leading and colour. */
export type TextStyle = {
  family: readonly string[];
  sizePt: number;
  /** Line height as a multiple of the size. */
  lineHeight: number;
  /** The face's own weight (ADR 0003 Decision 3: Avenir Next Heavy is 900). */
  weight: number;
  italic: boolean;
  colour: Colour;
  /** Set when the text is reversed out of a coloured ground (a cover): no ink on the text itself (owner G8). */
  reversedOn?: Colour;
  /** Set in capitals, as CSS's `text-transform: uppercase` (a script without capitals is unchanged). */
  upper?: true;
  /** Letter spacing as a multiple of the size (CSS's `letter-spacing` in em). */
  trackingEm?: number;
};

export type StyleName =
  | 'coverTitle' | 'coverSubtitle' | 'coverAuthor'
  | 'titlePageTitle' | 'titlePageSubtitle' | 'titlePageAuthor'
  | 'copyright'
  | 'contentsTitle' | 'contentsChapter' | 'contentsSection'
  | 'chapterNumeral' | 'chapterKicker' | 'chapterTitle' | 'lead'
  | 'sectionHeading' | 'body' | 'caption' | 'calloutLabel' | 'calloutText' | 'summaryLabel'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKey'
  /** The numbers the sample sets in a weight of their own: an opener list's, a tip's disc, a quiz question's, a model answer's. */
  | 'openerNumber' | 'tipNumber' | 'quizNumber' | 'answerKeyNumber'
  | 'runningHead' | 'folio'
  | 'backCoverTitle' | 'backCoverText' | 'backCoverAuthor'
  /**
   * A case book's: the band on a chapter's later case pages and on its extras, a case's number, title and part headings, and the
   * dose of a Treatment line. A `…Long` title is the band's or the bar's title in two lines, for a title one line cannot hold.
   */
  | 'bandKicker' | 'bandTitle' | 'chapterTitleLong' | 'bandTitleLong' | 'caseNumber' | 'caseTitle' | 'casePartHeading' | 'caseDose';

export type ColourName = 'ink' | 'paper' | 'accent' | 'accentTint' | 'key' | 'keyTint' | 'write' | 'rule';
/** A colour only some types' themes carry: a case book's alert, the complications part's rule. */
export type TypeColourName = 'alert';
/** A theme's colours: every type's, and those of its own type. */
export type Colours = Record<ColourName, Colour> & Partial<Record<TypeColourName, Colour>>;

/** A font file the styles' families are drawn from, by absolute path (ADR 0003 Decision 3: fonts come only from the theme). */
export type FontFile = { family: string; path: string };

/** A piece of text with its style, language and direction. */
export type Run = { text: string; style: StyleName; lang: string; dir: 'ltr' | 'rtl' };

/** A template's image place, as `imagePlaces` names it. */
export type PlaceRef = 'cover' | 'chapter-opener' | 'section-figure' | 'case-photo';

/** A picture in its place. `bytes` is null for a picture not given yet: the place is drawn as an empty frame of its size. */
export type ImageElement = {
  placeRef: PlaceRef;
  asset: string;
  widthMm: number;
  heightMm: number;
  widthPx: number;
  heightPx: number;
  bytes: Uint8Array | null;
};

export type Callout = { variant: 'tip' | 'key-point'; label: Run; text: Run };

export type Section = {
  id: string;
  /** "1.2": digits 0-9 in every language (feature-12 AC9). */
  number: string;
  heading: Run;
  paragraphs: Run[];
  figure: { image: ImageElement; caption: Run } | null;
  callouts: Callout[];
};

export type WorksheetItem =
  | { kind: 'write'; label: Run }
  | { kind: 'choose'; label: Run; options: Run[] }
  | { kind: 'table'; columns: Run[]; rows: Run[][]; blankRows: number }
  | { kind: 'draw'; label: Run };

/**
 * A chapter's extras, in feature-05 AC18's order, only those ordered. No answer is printed with its question (AC20). Each carries
 * an `id` (unique in the book) that the contents' extras row can point at, and its note for the side column (style-spec §Parts,
 * Extras: one short instruction note per extra); a worksheet's note holds its instructions.
 */
export type Extra = { id: string; note: Callout } & ExtraBody;

/** A case book's extra: the same, with a note only where the case sample sets one, the worksheet's line of use (style-spec §Page templates, Extras page 1). */
export type CaseExtra = { id: string; note: Callout | null } & ExtraBody;

/** What an extra holds, by its kind. */
export type ExtraBody =
  | { kind: 'tips'; heading: Run; tips: { heading: Run | null; text: Run }[] }
  | { kind: 'worksheet'; heading: Run; title: Run | null; items: WorksheetItem[] }
  | { kind: 'mcqs'; heading: Run; questions: { number: number; question: Run; options: { label: Run; text: Run }[] }[] }
  | { kind: 'qna'; heading: Run; questions: { number: number; question: Run }[] }
  | { kind: 'checklist'; heading: Run; columns: Run[]; statements: Run[] };

/** A disclaimer wording on the disclaimer page: its kind's heading, then its paragraphs (feature-04 AC26). */
export type DisclaimerWording = { kind: 'medical' | 'legal' | 'financial'; heading: Run; paragraphs: Run[] };

/**
 * A row of the contents. A chapter's entry carries its extras row when the chapter has extras (style-spec §Parts, Contents): the
 * row is drawn after that chapter's sections, names the extras by their short names in the book's language, and points at the
 * first extra's id.
 */
export type ContentsEntry =
  | { level: 'chapter'; number: string; text: Run; target: string; extras: { text: Run; target: string } | null }
  | { level: 'section' | 'answer-key'; number: string | null; text: Run; target: string };

/**
 * Running heads: on odd pages and even pages, on the outer side (the course style-spec §Running heads); or the same on every page, one
 * at the left and one at the right (the case style-spec §Running heads).
 */
export type RunningHead = { odd: Run; even: Run } | { left: Run; right: Run };

/**
 * A block of a case's part: a paragraph, a bulleted list, or a table such as doses set as the Treatment row's numbered lines
 * (style-spec §Case page, row 4: "drug, dose in orange bold, short note"), one line a row, its cells in order, with no header line.
 * A line has `labels` only when a cell's column is not the dose or the note by a usual name: `labels[k]` is drawn before cell `k`
 * (null: nothing), so a dose is never told from another by a column name the page does not show.
 */
export type CaseBlock =
  | { kind: 'paragraph'; text: Run }
  | { kind: 'list'; items: Run[] }
  | { kind: 'numbered'; lines: { number: Run; cells: Run[]; labels?: (Run | null)[] }[] };

/** What a chapter's band shows: its kicker, and its title in one line or, when one cannot hold it, in two. */
export type BandWords = { kicker: Run; title: Run; titleLong: Run };

/** One of a case's seven parts: its heading in the book's set and language, and its blocks. `alert` sets it on the alert ground. */
export type CaseSection = { heading: Run; blocks: CaseBlock[]; alert: boolean };

/**
 * One case, on one page (feature-05 AC12): its number and title, its photo, its seven parts. `partRef` is the place in the book an
 * overflow of its title or of a part names (ADR 0003 Decision 5).
 */
export type Case = { id: string; partRef: PartRef; number: Run; title: Run; photo: ImageElement; parts: CaseSection[] };

/**
 * A case page's fixed boxes, the same on every case page (the case style-spec §Case page): the band's height, the part headings'
 * column, the box the case's number and title are set in, and the seven rows' heights as shares of what the band, title and photo
 * leave (`--case-rows`).
 */
export type CaseFrame = { bandMm: number; labelMm: number; titleMm: number; rowShares: number[] };

/**
 * One part of the book, in book order. Each starts on a new page (feature-05 AC3); `folio` says whether its pages show a page
 * number and running head (AC7: none on the cover, title, copyright and contents pages, nor the back cover).
 */
export type Part =
  | { kind: 'cover'; folio: false; title: Run; subtitle: Run | null; author: Run; image: ImageElement }
  | { kind: 'title-page'; folio: false; title: Run; subtitle: Run | null; author: Run }
  | { kind: 'copyright'; folio: false; line: Run; title: Run }
  /** Its own page after the copyright page, running onto more pages when it needs them (feature-05 AC8; ADR 0003 Decision 5). */
  | { kind: 'disclaimer'; folio: false; wordings: DisclaimerWording[] }
  | { kind: 'contents'; folio: false; title: Run; entries: ContentsEntry[] }
  | {
      kind: 'chapter'; folio: true; id: string; number: number;
      /** The opener's numeral alone ("1") and its kicker ("Chapter 1"), two pieces of the template (`theme.css` `.opener-num`, `.opener-kicker`). */
      numeral: Run; kicker: Run; title: Run; intro: Run | null; image: ImageElement;
      runningHead: RunningHead; sections: Section[]; summary: { label: Run; paragraphs: Run[] }; extras: Extra[];
      /** The last row of the opener's list, naming the extras by their short names; null when the chapter has none. */
      openerExtras: Run | null;
    }
  /**
   * A case book's chapter (feature-05 AC11): no opener page; its kicker and title in a bar on its first case page, the `band` in the
   * same place on its later case pages and `extrasBand` over its extras, then its cases, a page each, then its extras. Each title
   * comes twice: `titleLong` is the same words in the style that holds two lines in the band, for a title one line cannot hold.
   */
  | {
      kind: 'case-chapter'; folio: true; id: string; number: number; kicker: Run; title: Run; titleLong: Run;
      band: BandWords; extrasBand: BandWords;
      runningHead: RunningHead; frame: CaseFrame; cases: Case[]; extras: CaseExtra[];
    }
  | {
      kind: 'answer-key'; folio: true; id: string; title: Run; runningHead: RunningHead;
      /** The line under the title: one sentence for each kind of answer the key holds, quiz letters and model answers. */
      note: Run;
      chapters: { title: Run; mcqs: { number: number; answer: Run | null; explanation: Run | null }[]; qna: { number: number; modelAnswer: Run }[] }[];
    }
  | { kind: 'back-cover'; folio: false; title: Run; description: Run[]; author: Run };

export type Page = {
  widthMm: number;
  heightMm: number;
  bleedMm: number;
  margins: { topMm: number; bottomMm: number; innerMm: number; outerMm: number };
  /** The running head's and the folio's distance from the page edge. */
  headFromEdgeMm: number;
  /** The folio's own distance from the page edge, when it is not the running head's. */
  folioFromEdgeMm?: number;
  /** Where the folio stands: centred under the text, or by default on the outer side. */
  folioAt?: 'centre';
  columns: { mainMm: number; sideMm: number; gapMm: number };
};

export type RenderInput = {
  format: Format;
  /** The book's language and direction, for the whole document (known-issues-adr §ADR 0003 round 2, finding 1). */
  language: { code: string; dir: 'ltr' | 'rtl' };
  page: Page;
  colours: Colours;
  styles: Record<StyleName, TextStyle>;
  fonts: FontFile[];
  spacingMm: { steps: readonly number[]; radius: number; ruleHair: number; rule: number; ruleBar: number; writeLine: number };
  parts: Part[];
};

/** A place's pixel size at 300 ppi, the size generation asks pictures for (f03 plan Risk 7). */
export type ImagePlace = { placeRef: PlaceRef; widthPx: number; heightPx: number };
