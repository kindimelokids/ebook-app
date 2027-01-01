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
  | 'bandKicker' | 'bandTitle' | 'chapterTitleLong' | 'bandTitleLong' | 'caseNumber' | 'caseTitle' | 'casePartHeading' | 'caseDose'
  /**
   * A how-to's: a contents row's number and page, a chapter's five part headings (the sample's h2), a step's number in its badge and
   * its title (the h3), and the small capitals over each kind of answer in the answer key.
   */
  | 'contentsNumber' | 'contentsPage' | 'partHeading' | 'stepNumber' | 'stepTitle' | 'answerKeyLabel'
  /** A picture book's: a part's title on the tab over its first picture, and a story page's sentences. */
  | 'partTab' | 'storyText';

export type ColourName = 'ink' | 'paper' | 'accent' | 'accentTint' | 'key' | 'keyTint' | 'write' | 'rule';
/** A colour only some types' themes carry: a case book's alert, the complications part's rule; a how-to cover's subtitle; a picture book's sky, its covers' ground. */
export type TypeColourName = 'alert' | 'coverSub' | 'sky';
/** A theme's colours: every type's, and those of its own type. */
export type Colours = Record<ColourName, Colour> & Partial<Record<TypeColourName, Colour>>;

/** A font file the styles' families are drawn from, by absolute path (ADR 0003 Decision 3: fonts come only from the theme). */
export type FontFile = { family: string; path: string };

/** A piece of text with its style, language and direction. */
export type Run = { text: string; style: StyleName; lang: string; dir: 'ltr' | 'rtl' };

/** A template's image place, as `imagePlaces` names it. */
export type PlaceRef = 'cover' | 'chapter-opener' | 'section-figure' | 'case-photo' | 'step-figure' | 'story-picture';

/**
 * A place in a picture book's story that an overflow names, by its path in the content: a story page's text box, or a part's title on
 * its tab (both counted from 0). A string, as `validator` names Let's talk and play, until `p6-f05-09` folds `StoryRef` into `PartRef`:
 * an object would be read as a `PartRef` that `generation` sends to the writer.
 */
export type StoryPlace = `body.parts[${number}].pages[${number}]` | `body.parts[${number}].title`;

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
  /** `extras`: a picture book's "Let's talk and play", the one extras section it has. */
  | { level: 'section' | 'answer-key' | 'extras'; number: string | null; text: Run; target: string };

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

/**
 * A how-to's step (feature-05 AC14): its number for the badge, its title and text, and its one optional picture with its caption in
 * the book's language (AC23, D7); null when the place is not filled, so nothing is drawn for it and the text closes up (AC22).
 */
export type HowToStep = { number: Run; title: Run; paragraphs: Run[]; figure: { image: ImageElement; caption: Run } | null };

/**
 * A how-to's extra: the same as every type's, with the line the how-to sample sets under its heading (a worksheet's is its
 * instructions), or none. A how-to's checklist has no column heads: a tick box a statement (style-spec §Chapter pages).
 */
export type HowToExtra = { id: string; note: Run | null } & ExtraBody;

/**
 * The how-to's own lengths, beyond the page, spacing and frames every theme has (the how-to tokens §Spacing, §Image frames and
 * boxes, §Cover): the badge circle, the tick box, the worksheet's drawing box, the gap between two columns, the chapter band's
 * numeral column, the contents' number column, the cover's top band and its safe margin, a callout's bar and the small radius.
 */
export type HowToFrame = {
  badgeMm: number; tickBoxMm: number; sketchMm: number; columnGapMm: number; numeralMm: number; contentsNumberMm: number;
  coverBandMm: number; coverSafeMm: number; calloutBarMm: number; radiusSmallMm: number;
};

/**
 * A picture book's extra in "Let's talk and play": every type's extra, with the line the picture sample sets under its heading (the
 * quiz's and the questions'), or none.
 */
export type PictureExtra = { id: string; lead: Run | null } & ExtraBody;

/** A content page of a picture book (feature-05 AC15): one large picture and its sentences, which `ref` names for an overflow. */
export type StoryPage = { picture: ImageElement; text: Run; ref: StoryPlace };

/**
 * The picture book's own lengths, beyond the page, spacing and frames every theme has (the picture tokens §Image frame, §Page, §Other
 * tokens): the frame's border and corner, the tab's corner, the running head's and the folio's band, the covers' inset and the byline's
 * place, the small corner, the worksheet's drawing box, the contents' number column, the leaders' dot, the barcode area kept clear on the
 * back cover, and the story page's text box: the text block under the frame.
 */
export type PictureFrame = {
  frameBorderMm: number; frameRadiusMm: number; tabRadiusMm: number; bandMm: number; coverInsetMm: number; bylineTopMm: number;
  radiusSmallMm: number; sketchWidthMm: number; sketchHeightMm: number; contentsNumberMm: number; dotMm: number;
  barcodeHeightMm: number; barcodeInsetMm: number; storyBoxMm: number;
};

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
  /**
   * A how-to's chapter (feature-05 AC14): its numeral and title in a band on its first page, then its five parts under their
   * headings: what you will achieve, what you need, the numbered steps, common mistakes, how to check it worked; then its extras.
   * `partRef` is the place in the book an overflow of its band's title is reported against (ADR 0003 Decision 5).
   */
  | {
      kind: 'howto-chapter'; folio: true; id: string; partRef: PartRef; number: number; numeral: Run; title: Run; runningHead: RunningHead;
      achieve: { heading: Run; paragraphs: Run[] }; needs: { heading: Run; items: Run[] }; steps: { heading: Run; steps: HowToStep[] };
      mistakes: { heading: Run; items: Run[] }; check: { heading: Run; paragraphs: Run[] }; extras: HowToExtra[];
    }
  /**
   * A picture book's short titled part (feature-05 AC15): a page a picture and its sentences, its title on the tab over its first
   * picture. `tabRef` names the tab for an overflow.
   */
  | { kind: 'story-part'; folio: true; id: string; number: number; tab: Run; tabRef: StoryPlace; runningHead: RunningHead; pages: StoryPage[] }
  /** A picture book's extras, once, after its last part (feature-05 AC17): its heading, the line under it, the extras ordered. */
  | { kind: 'lets-talk-and-play'; folio: true; id: string; title: Run; lead: Run; runningHead: RunningHead; extras: PictureExtra[] }
  | {
      kind: 'answer-key'; folio: true; id: string; title: Run; runningHead: RunningHead;
      /** The line under the title: one sentence for each kind of answer the key holds, quiz letters and model answers. */
      note: Run;
      /**
       * A how-to's and a picture book's: the headings over each chapter's quiz letters and its model answers, which its key sets instead
       * of `note`; a picture book sets none over its model answers, each under its question (`question`).
       */
      headings?: { mcqs: Run; qna: Run | null };
      chapters: { title: Run; mcqs: { number: number; answer: Run | null; explanation: Run | null }[]; qna: { number: number; modelAnswer: Run; question?: Run }[] }[];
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
  /** Set on a how-to's page only: its own lengths, and the sign that its pages are drawn in the how-to sample's arrangement. */
  howTo?: HowToFrame;
  /** Set on a picture book's page only: its own lengths, and the sign that its pages are drawn in the picture sample's arrangement. */
  picture?: PictureFrame;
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
