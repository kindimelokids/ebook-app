import type { Frame, FrontPlace, FrontStyle, Theme } from '../front-matter.ts';
import type { Colour, ColourName, FontFile, Page, TextStyle } from '../types.ts';

/**
 * The Course / workbook theme: `design/book-themes/course-workbook/tokens.md`, and for Devanagari
 * `design/book-themes/indian-languages/tokens.md` §Hindi. Every value is the token's; nothing here is measured or chosen anew.
 */

export const page: Page = {
  widthMm: 210,
  heightMm: 297,
  bleedMm: 0,
  margins: { topMm: 22, bottomMm: 24, innerMm: 20, outerMm: 15 },
  headFromEdgeMm: 13.5,
  columns: { mainMm: 118, sideMm: 50, gapMm: 7 },
};

/**
 * The CMYK values are the plain device conversion of the RGB value, black as K only. The colour-managed conversion waits for
 * the printers' profile (ADR 0003 Decision 4, E9 UNVERIFIED); these numbers are then replaced here.
 */
export const colours: Record<ColourName, Colour> = {
  ink: { rgb: '#000000', cmyk: [0, 0, 0, 100] },
  paper: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  accent: { rgb: '#0B5C63', cmyk: [89, 7, 0, 61] },
  accentTint: { rgb: '#E2F0F0', cmyk: [6, 0, 0, 6] },
  key: { rgb: '#F4B740', cmyk: [0, 25, 74, 4] },
  keyTint: { rgb: '#FDF1D8', cmyk: [0, 5, 15, 1] },
  write: { rgb: '#EBEBEB', cmyk: [0, 0, 0, 8] },
  rule: { rgb: '#7A7A7A', cmyk: [0, 0, 0, 52] },
};

/** The Course body's own places, besides the front matter's cover: no other type's theme carries them. */
type CoursePlace = 'chapter-opener' | 'section-figure';

/** The Course body's own styles, besides the front matter's: no other type's theme carries them. */
type CourseStyle =
  | 'contentsChapter' | 'contentsSection'
  | 'chapterNumeral' | 'chapterKicker' | 'chapterTitle' | 'lead'
  | 'caption' | 'calloutLabel' | 'calloutText' | 'summaryLabel'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKey'
  | 'openerNumber' | 'tipNumber' | 'quizNumber' | 'answerKeyNumber'
  | 'folio';

export const spacingMm = { steps: [1.5, 3, 4.5, 6, 9, 12, 18], radius: 2, ruleHair: 0.25, rule: 0.5, ruleBar: 1.5, writeLine: 8 } as const;

/** The theme's two font roles, per script. Latin is the course theme's; Devanagari the Indian-language tokens' Hindi row. */
const families: Record<'Latn' | 'Deva', { body: string[]; head: string[] }> = {
  Latn: { body: ['Charter'], head: ['Avenir Next'] },
  Deva: {
    body: ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Charter'],
    head: ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'],
  },
};

/** The files of each family. They are this Mac's system fonts, as the tokens say; the production fonts are a pre-launch item (f12 plan Risk 13). */
const fontFiles: Record<string, string> = {
  'Charter': '/System/Library/Fonts/Supplemental/Charter.ttc',
  'Avenir Next': '/System/Library/Fonts/Avenir Next.ttc',
  'Devanagari Sangam MN': '/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc',
  'Kohinoor Devanagari': '/System/Library/Fonts/Kohinoor.ttc',
};

const BOLD = 700;
/** `--fw-heavy` is 800 in CSS; Avenir Next's Heavy face is 900 (ADR 0003 Decision 3, E14). */
const HEAVY = 900;
const LH_BODY = 1.4;
const LH_TIGHT = 1.2;
const LH_SOLID = 1;

type Spec = { role: 'body' | 'head'; sizePt: number; lineHeight: number; weight?: number; italic?: boolean; colour?: ColourName; reversedOn?: ColourName };

/** Each style as `theme.css` sets it, a line height it does not set being the body's 1.4 it inherits (`style-spec.md` §Parts, sizes from tokens §Type). Text of 24 pt or below is ink; white text only on the covers' accent ground (G8). */
const specs: Record<FrontStyle | CourseStyle, Spec> = {
  coverTitle: { role: 'head', sizePt: 44, lineHeight: LH_TIGHT, weight: HEAVY, colour: 'paper', reversedOn: 'accent' },
  coverSubtitle: { role: 'head', sizePt: 17, lineHeight: LH_TIGHT, colour: 'paper', reversedOn: 'accent' },
  coverAuthor: { role: 'head', sizePt: 17, lineHeight: LH_BODY, weight: BOLD, colour: 'paper', reversedOn: 'accent' },
  titlePageTitle: { role: 'head', sizePt: 30, lineHeight: LH_TIGHT, weight: HEAVY, colour: 'accent' },
  titlePageSubtitle: { role: 'head', sizePt: 17, lineHeight: LH_BODY },
  titlePageAuthor: { role: 'head', sizePt: 12.5, lineHeight: LH_BODY, weight: BOLD },
  copyright: { role: 'head', sizePt: 10, lineHeight: LH_BODY },
  contentsTitle: { role: 'head', sizePt: 17, lineHeight: LH_TIGHT, weight: HEAVY },
  contentsChapter: { role: 'head', sizePt: 14, lineHeight: LH_BODY, weight: HEAVY },
  contentsSection: { role: 'head', sizePt: 11, lineHeight: LH_BODY },
  chapterNumeral: { role: 'head', sizePt: 96, lineHeight: LH_SOLID, weight: HEAVY, colour: 'accent' },
  chapterKicker: { role: 'head', sizePt: 14, lineHeight: LH_BODY, weight: HEAVY },
  chapterTitle: { role: 'head', sizePt: 30, lineHeight: LH_TIGHT, weight: HEAVY, colour: 'accent' },
  lead: { role: 'body', sizePt: 12.5, lineHeight: LH_BODY },
  sectionHeading: { role: 'head', sizePt: 14, lineHeight: LH_TIGHT, weight: HEAVY },
  body: { role: 'body', sizePt: 11, lineHeight: LH_BODY },
  caption: { role: 'head', sizePt: 9, lineHeight: LH_TIGHT, italic: true },
  calloutLabel: { role: 'head', sizePt: 10, lineHeight: LH_BODY, weight: HEAVY },
  calloutText: { role: 'head', sizePt: 10, lineHeight: LH_BODY },
  summaryLabel: { role: 'head', sizePt: 14, lineHeight: LH_BODY, weight: HEAVY },
  extrasHeading: { role: 'head', sizePt: 17, lineHeight: LH_TIGHT, weight: HEAVY },
  question: { role: 'body', sizePt: 11, lineHeight: LH_BODY, weight: BOLD },
  option: { role: 'head', sizePt: 10, lineHeight: LH_TIGHT },
  optionLetter: { role: 'head', sizePt: 10, lineHeight: LH_TIGHT, weight: BOLD },
  tableText: { role: 'head', sizePt: 10, lineHeight: LH_BODY },
  tableHeader: { role: 'head', sizePt: 10, lineHeight: LH_BODY, weight: HEAVY },
  fieldLabel: { role: 'head', sizePt: 10, lineHeight: LH_BODY, weight: BOLD },
  checkStatement: { role: 'head', sizePt: 10, lineHeight: LH_BODY },
  answerKeyTitle: { role: 'head', sizePt: 17, lineHeight: LH_TIGHT, weight: HEAVY },
  answerKeyHeading: { role: 'head', sizePt: 11, lineHeight: LH_TIGHT, weight: HEAVY },
  answerKey: { role: 'head', sizePt: 10, lineHeight: LH_BODY },
  // `.inthis b`, `.mcq .q span.n` and `.key2 p b`: bold in the face and size of the line they start. `.tips li::before`: Heavy at
  // the body size; the CSS centres it in its disc with a line height of s5, which `render` does by aligning it in the disc.
  openerNumber: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: BOLD },
  tipNumber: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: HEAVY },
  quizNumber: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: BOLD },
  answerKeyNumber: { role: 'head', sizePt: 10, lineHeight: LH_BODY, weight: BOLD },
  runningHead: { role: 'head', sizePt: 9, lineHeight: LH_SOLID },
  folio: { role: 'head', sizePt: 9, lineHeight: LH_SOLID, weight: BOLD },
  backCoverTitle: { role: 'head', sizePt: 30, lineHeight: LH_TIGHT, weight: HEAVY, colour: 'paper', reversedOn: 'accent' },
  backCoverText: { role: 'head', sizePt: 12.5, lineHeight: LH_BODY, colour: 'paper', reversedOn: 'accent' },
  backCoverAuthor: { role: 'head', sizePt: 17, lineHeight: LH_BODY, weight: BOLD, colour: 'paper', reversedOn: 'accent' },
};

/** The scripts the theme has faces for. A book in another script fails here, naming it, rather than drawing missing letters. */
function familiesFor(script: string): { body: string[]; head: string[] } {
  if (script !== 'Latn' && script !== 'Deva') throw new Error(`the course theme has no fonts for the script "${script}"`);
  return families[script];
}

/** Every style, resolved for the script; Devanagari has no italic, so its captions are upright (indian-languages tokens, `.cap`). */
export function stylesFor(script: string): Record<FrontStyle | CourseStyle, TextStyle> {
  const roles = familiesFor(script);
  const styles = {} as Record<FrontStyle | CourseStyle, TextStyle>;
  for (const [name, spec] of Object.entries(specs) as [FrontStyle | CourseStyle, Spec][]) {
    styles[name] = {
      family: [...roles[spec.role]],
      sizePt: spec.sizePt,
      lineHeight: spec.lineHeight,
      weight: spec.weight ?? 400,
      italic: (spec.italic ?? false) && script !== 'Deva',
      colour: structuredClone(colours[spec.colour ?? 'ink']),
      ...(spec.reversedOn ? { reversedOn: structuredClone(colours[spec.reversedOn]) } : {}),
    };
  }
  return styles;
}

export function fontsFor(script: string): FontFile[] {
  const roles = familiesFor(script);
  const names = [...new Set([...roles.body, ...roles.head])];
  return names.map((family) => ({ family, path: fontFiles[family] }));
}

/** Each image place's frame (tokens.md §Image frames). */
export const frames: Record<FrontPlace | CoursePlace, Frame> = {
  'cover': { widthMm: 160, heightMm: 120 },
  'chapter-opener': { widthMm: 175, heightMm: 105 },
  'section-figure': { widthMm: 118, heightMm: 56 },
};

/** The Course / workbook theme as the front matter and the Course template take it. */
export const course: Theme<CoursePlace, CourseStyle> = { page, colours, spacingMm, frames, stylesFor, fontsFor };
