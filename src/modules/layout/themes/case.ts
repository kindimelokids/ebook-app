import type { Frame, FrontPlace, FrontStyle, Theme } from '../front-matter.ts';
import type { CaseFrame, Colour, ColourName, FontFile, Page, TextStyle, TypeColourName } from '../types.ts';

/**
 * The reference / case book theme (approved 2026-12-24): `design/book-themes/reference-case-book/tokens.md` and `style-spec.md`, and
 * for Devanagari `design/book-themes/indian-languages/tokens.md` §Hindi. Every value is a token's, converted to millimetres; the few
 * that are not are named where they are set.
 */

const inch = (n: number): number => n * 25.4;
const pt = (n: number): number => (n * 25.4) / 72;

const margins = { topMm: inch(0.85), bottomMm: inch(0.8), innerMm: inch(0.8), outerMm: inch(0.8) };
/** The text width: the page less its two side margins (`--frame-case-h`'s width, the case photo's). */
const textWidthMm = 210 - margins.innerMm - margins.outerMm;

/**
 * A4 (feature-05 AC24, D5), single-sided: both side margins `--m-side`. The running head is `--rh-top` from the top edge, the page
 * number `--pn-bottom` from the foot, centred (style-spec §Running heads). No side column: the case pages and extras take the text
 * width, and the main column is `--measure`, the longest line of the covers' and the disclaimer's text blocks.
 */
export const page: Page = {
  widthMm: 210,
  heightMm: 297,
  bleedMm: 0,
  margins,
  headFromEdgeMm: inch(0.42),
  folioFromEdgeMm: inch(0.38),
  folioAt: 'centre',
  columns: { mainMm: inch(5.4), sideMm: 0, gapMm: 0 },
};

/**
 * The tokens' colours by the role each plays here: `--c-navy` carries structure (the covers' and the chapter bar's ground, rules,
 * bullets), `--c-tint` the bands, tip boxes and photo places, `--c-accent` the covers' rule and the extras headings' bar, the red
 * `--c-alert` and `--c-alert-tint` the Complications part, `--c-rule` the hairlines. A worksheet's writing room is the page itself,
 * ruled (`table.ws td`, `.lines i`). Text of 24 pt or below is ink, 100% black (owner G8; feature-05 D12): the tokens' navy, muted,
 * orange and red text colours are not used for it. The CMYK values are the plain device conversion of the RGB value, black as K
 * only; the colour-managed conversion waits for the printers' profile (ADR 0003 Decision 4).
 */
export const colours: Record<ColourName | Extract<TypeColourName, 'alert'>, Colour> = {
  ink: { rgb: '#000000', cmyk: [0, 0, 0, 100] },
  paper: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  accent: { rgb: '#14284B', cmyk: [73, 47, 0, 71] },
  accentTint: { rgb: '#E7EDF7', cmyk: [6, 4, 0, 3] },
  key: { rgb: '#F0A03C', cmyk: [0, 33, 75, 6] },
  keyTint: { rgb: '#FBEBE9', cmyk: [0, 6, 7, 2] },
  write: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  rule: { rgb: '#C5CEDD', cmyk: [11, 7, 0, 13] },
  alert: { rgb: '#A8201A', cmyk: [0, 81, 85, 34] },
};

/** `--s-1` to `--s-7`; the radius is the image radius `--r-2`; hairline, section rule and accent bar `--rule-1` to `-3`; a writing line `--s-4`. */
export const spacingMm = { steps: [3, 6, 9, 14, 22, 36, 64].map(pt), radius: pt(6), ruleHair: pt(0.75), rule: pt(2), ruleBar: pt(5), writeLine: pt(14) };

/** The case body's own places, besides the front matter's cover: no other type's theme carries them. */
type CasePlace = 'case-photo';

/** The case body's own styles, besides the front matter's: no other type's theme carries them all. */
type CaseStyle =
  | 'contentsChapter' | 'contentsSection'
  | 'chapterKicker' | 'chapterTitle' | 'chapterTitleLong' | 'bandKicker' | 'bandTitle' | 'bandTitleLong'
  | 'caseNumber' | 'caseTitle' | 'casePartHeading' | 'caseDose'
  | 'calloutLabel' | 'calloutText'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKey' | 'quizNumber' | 'answerKeyNumber'
  | 'folio';

/**
 * The theme's two font roles, per script: `--f-display` (titles and headings) and `--f-body` (all other text). For Devanagari the
 * Indian-language tokens' Hindi faces go before each, the serif's to the serif display face and the sans's to the sans text face, as
 * they go to the course theme's serif body and sans heading; the theme's own face stays behind them for Latin. No Hindi case book
 * has an approved sample yet (f05 plan Risk 10).
 */
const families: Record<'Latn' | 'Deva', { display: string[]; text: string[] }> = {
  Latn: { display: ['Georgia'], text: ['Avenir Next'] },
  Deva: {
    display: ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Georgia'],
    text: ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'],
  },
};

/** The files of each family: this Mac's system fonts, as the tokens say; the production fonts are a pre-launch item (f12 plan Risk 13). */
const fontFiles: Record<string, string[]> = {
  'Georgia': ['Georgia.ttf', 'Georgia Bold.ttf', 'Georgia Italic.ttf', 'Georgia Bold Italic.ttf'].map((f) => `/System/Library/Fonts/Supplemental/${f}`),
  'Avenir Next': ['/System/Library/Fonts/Avenir Next.ttc'],
  'Devanagari Sangam MN': ['/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc'],
  'Kohinoor Devanagari': ['/System/Library/Fonts/Kohinoor.ttc'],
};

const BOLD = 700;
const LH_BODY = 1.4;
const LH_TIGHT = 1.15;
/** `--ls-caps`: the capitals labels' letter spacing. */
const CAPS = 0.12;

type Spec = { role: 'display' | 'text'; sizePt: number; lineHeight: number; bold?: true; caps?: true; colour?: ColourName; reversedOn?: ColourName };
const reversed = { colour: 'paper', reversedOn: 'accent' } as const;

/**
 * Each style as the sample's CSS sets it (`sample-a4.html`, style-spec §Page templates, §Case page), sizes from tokens §Type scale; a
 * line height the CSS does not set is the body's 1.4 it inherits. Text in ink is black; text on the navy covers and chapter bar is
 * reversed out of it, white (D12), the soft white and the orange of the sample's labels there included.
 */
const specs: Record<FrontStyle | CaseStyle, Spec> = {
  coverTitle: { role: 'display', sizePt: 38, lineHeight: LH_TIGHT, bold: true, ...reversed },
  coverSubtitle: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, ...reversed },
  coverAuthor: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, bold: true, caps: true, ...reversed },
  titlePageTitle: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, bold: true, colour: 'accent' },
  titlePageSubtitle: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY },
  titlePageAuthor: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, bold: true, caps: true },
  copyright: { role: 'text', sizePt: 8, lineHeight: LH_BODY },
  // `.h-page`: the disclaimer's, the contents' and the answer key's page headings.
  sectionHeading: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true },
  body: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  contentsTitle: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true },
  contentsChapter: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, bold: true },
  contentsSection: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  // `.band.first .small`, `.band .big`: the chapter bar; `.band` alone: the tint band of the later pages.
  chapterKicker: { role: 'text', sizePt: 8.5, lineHeight: LH_BODY, bold: true, caps: true, ...reversed },
  chapterTitle: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true, ...reversed },
  bandKicker: { role: 'text', sizePt: 8.5, lineHeight: LH_BODY, bold: true, caps: true },
  bandTitle: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true },
  // A chapter title one line of the band cannot hold, in two lines at `--t-h2` (the case title's size): with the kicker they fill
  // the band's `--band-h` (11.9 + 2 x 19.55 = 51.0 pt of 51.8). A title two lines cannot hold is clipped and reported (round 1, High 2).
  chapterTitleLong: { role: 'display', sizePt: 17, lineHeight: LH_TIGHT, bold: true, ...reversed },
  bandTitleLong: { role: 'display', sizePt: 17, lineHeight: LH_TIGHT, bold: true },
  caseNumber: { role: 'text', sizePt: 8.5, lineHeight: LH_BODY, bold: true, caps: true },
  caseTitle: { role: 'display', sizePt: 17, lineHeight: LH_TIGHT, bold: true },
  casePartHeading: { role: 'text', sizePt: 8.5, lineHeight: LH_BODY, bold: true, caps: true },
  // `.rx b`: a Treatment line's dose, bold; the sample's orange is ink here (G8, D12), as the print interior's bold dose is.
  caseDose: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  // `.tip b` and the tip's text; `.ws-intro`.
  calloutLabel: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  calloutText: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  extrasHeading: { role: 'display', sizePt: 17, lineHeight: LH_TIGHT, bold: true },
  question: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  option: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  optionLetter: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  tableText: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  // `table.ws th`: small capitals, the print interior's black on a tint ground (tokens §Print rule), as G8 asks on screen too.
  tableHeader: { role: 'text', sizePt: 8.5, lineHeight: LH_BODY, bold: true, caps: true },
  fieldLabel: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  checkStatement: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  answerKeyTitle: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true },
  answerKeyHeading: { role: 'display', sizePt: 11.5, lineHeight: LH_TIGHT, bold: true },
  answerKey: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY },
  quizNumber: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  answerKeyNumber: { role: 'text', sizePt: 10.5, lineHeight: LH_BODY, bold: true },
  runningHead: { role: 'text', sizePt: 8, lineHeight: LH_BODY },
  folio: { role: 'text', sizePt: 8, lineHeight: LH_BODY },
  backCoverTitle: { role: 'display', sizePt: 22, lineHeight: LH_TIGHT, bold: true, ...reversed },
  backCoverText: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, ...reversed },
  backCoverAuthor: { role: 'text', sizePt: 11.5, lineHeight: LH_BODY, bold: true, caps: true, ...reversed },
};

/** The scripts the theme has faces for. A book in another script fails here, naming it, rather than drawing missing letters. */
function familiesFor(script: string): { display: string[]; text: string[] } {
  if (script !== 'Latn' && script !== 'Deva') throw new Error(`the case theme has no fonts for the script "${script}"`);
  return families[script];
}

/** Every style, resolved for the script. No case style is italic. */
export function stylesFor(script: string): Record<FrontStyle | CaseStyle, TextStyle> {
  const roles = familiesFor(script);
  const styles = {} as Record<FrontStyle | CaseStyle, TextStyle>;
  for (const [name, spec] of Object.entries(specs) as [FrontStyle | CaseStyle, Spec][]) {
    styles[name] = {
      family: [...roles[spec.role]],
      sizePt: spec.sizePt,
      lineHeight: spec.lineHeight,
      weight: spec.bold ? BOLD : 400,
      italic: false,
      colour: structuredClone(colours[spec.colour ?? 'ink']),
      ...(spec.reversedOn ? { reversedOn: structuredClone(colours[spec.reversedOn]) } : {}),
      ...(spec.caps ? { upper: true as const, trackingEm: CAPS } : {}),
    };
  }
  return styles;
}

export function fontsFor(script: string): FontFile[] {
  const roles = familiesFor(script);
  const names = [...new Set([...roles.display, ...roles.text])];
  return names.flatMap((family) => fontFiles[family].map((path) => ({ family, path })));
}

/** Each image place's frame: the cover's `--frame-cover-w` x `--frame-cover-h`, the case photo the text width x `--frame-case-h`. */
export const frames: Record<FrontPlace | CasePlace, Frame> = {
  'cover': { widthMm: inch(6.67), heightMm: inch(6) },
  'case-photo': { widthMm: textWidthMm, heightMm: inch(2) },
};

const lineMm = (style: Spec) => pt(style.sizePt * style.lineHeight);

/**
 * The case page's fixed boxes (style-spec §Case page): `--band-h`, `--label-w`, `--case-rows`. The title box holds the case's
 * number and one line of its title, as the sample's `.case-head` does, so each row holds what page-fit measured on that page
 * (Complaints 4 lines, Diagnosis 2, Investigations 3, Treatment 5, Advice 4, Follow-up 2, Complications 3: page-fit README §AC3);
 * a table's row is one of those lines, as a bullet is (`CaseBlock` `numbered`); a longer title is reported, not shrunk (feature-05
 * AC28).
 */
export const casePage: CaseFrame = {
  bandMm: inch(0.72),
  labelMm: inch(1.4),
  titleMm: lineMm(specs.caseNumber) + lineMm(specs.caseTitle),
  rowShares: [1.15, 0.8, 1, 1.3, 1.1, 0.7, 1],
};

/** The case theme as the front matter and the case template take it. */
export const caseTheme: Theme<CasePlace, CaseStyle> = { page, colours, spacingMm, frames, stylesFor, fontsFor };
