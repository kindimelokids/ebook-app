import type { Frame, FrontPlace, FrontStyle, Theme } from '../front-matter.ts';
import type { Colour, ColourName, FontFile, HowToFrame, Page, TextStyle, TypeColourName } from '../types.ts';

/**
 * The how-to / guide theme (approved 2026-12-24): `design/book-themes/how-to-guide/tokens.md` and `style-spec.md`, and for Devanagari
 * `design/book-themes/indian-languages/tokens.md` §Hindi. Every value is a token's, converted to millimetres; the few that are not
 * are named where they are set.
 */

const inch = (n: number): number => n * 25.4;
const pt = (n: number): number => (n * 25.4) / 72;

/** The how-to's own lengths (tokens §Image frames and boxes, §Spacing, §Cover). */
export const howToFrame: HowToFrame = {
  badgeMm: inch(0.34),
  tickBoxMm: inch(0.16),
  sketchMm: inch(2.4),
  columnGapMm: inch(0.2),
  numeralMm: inch(0.7),
  contentsNumberMm: inch(0.4),
  coverBandMm: pt(9),
  coverSafeMm: inch(0.5),
  calloutBarMm: pt(4),
  radiusSmallMm: pt(3),
};

/** `--head-h`, `--foot-h`, `--band-gap`: the running head's and the folio's bands sit inside the margins, the text below a gap. */
const HEAD = inch(0.3);
const BAND_GAP = inch(0.12);
/** The running head's and the folio's line: 8.5 pt at 1.4. */
const SMALL_LINE = pt(8.5 * 1.4);

/**
 * 6 x 9 in (feature-05 AC24, D5). `--m-top` and `--m-bottom` are 0.5 in, and the running head and folio bands sit inside them
 * (`--head-h`, `--foot-h`), the text a `--band-gap` under the head: so the text area starts 0.92 in from the top and ends 0.8 in
 * from the foot, on pages with no head too (style-spec §Page frame). The head's hairline is at the band's foot, 0.8 in down: the
 * head's line, `--sp-1` and the hairline above it (`render`'s head box). The folio is centred in its band. `--m-inner` 0.8 in on the
 * gutter side, `--m-outer` 0.6 in. No side column: the text is 4.6 in wide. The page carries the how-to's own lengths, by which
 * `render` draws its pages in the how-to sample's arrangement.
 */
export const page: Page = {
  widthMm: inch(6),
  heightMm: inch(9),
  bleedMm: 0,
  margins: { topMm: inch(0.5) + HEAD + BAND_GAP, bottomMm: inch(0.5) + HEAD, innerMm: inch(0.8), outerMm: inch(0.6) },
  headFromEdgeMm: inch(0.5) + HEAD - (SMALL_LINE + pt(2) + pt(0.5)),
  folioFromEdgeMm: inch(0.5) + HEAD / 2 - SMALL_LINE / 2,
  columns: { mainMm: inch(4.6), sideMm: 0, gapMm: 0 },
  howTo: howToFrame,
};

/**
 * The tokens' colours by the role each plays: `--c-teal` carries structure (the covers' ground, the chapter band, the large
 * headings, the rules and outlines), `--c-teal-tint` the achieve box, tips, frames and table heads, `--c-orange` the rules over the
 * part headings, the step badges' rings, the bullets and the cover band, `--c-orange-tint` the mistakes box, the badges' fill and the
 * chapter numeral, `--c-rule` the hairlines and writing lines. A worksheet's writing room is the page itself. `--c-cover-sub` is the
 * cover's subtitle only, reversed out of the teal. Text of 24 pt or below is ink, 100% black (owner G8; feature-05 D12). The CMYK
 * values are the plain device conversion of the RGB value, black as K only; the colour-managed conversion waits for the printers'
 * profile (ADR 0003 Decision 4). `--c-teal-soft` colours placeholder art only, which `render` does not draw.
 */
export const colours: Record<ColourName | Extract<TypeColourName, 'coverSub'>, Colour> = {
  ink: { rgb: '#000000', cmyk: [0, 0, 0, 100] },
  paper: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  accent: { rgb: '#0E5A66', cmyk: [86, 12, 0, 60] },
  accentTint: { rgb: '#E4F0F1', cmyk: [5, 0, 0, 5] },
  key: { rgb: '#E8590C', cmyk: [0, 62, 95, 9] },
  keyTint: { rgb: '#FDEADB', cmyk: [0, 8, 13, 1] },
  write: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  rule: { rgb: '#B8C4C6', cmyk: [7, 1, 0, 22] },
  coverSub: { rgb: '#CFE6E8', cmyk: [11, 1, 0, 9] },
};

/**
 * `--sp-1` to `--sp-8`; the radius is `--r-2`; the hairline `--rule-1`, a line `--rule-2`, the heading rule `--rule-3`; a writing
 * line, and a worksheet table's row, `--line-h`.
 */
export const spacingMm = { steps: [2, 4, 6, 9, 12, 18, 24, 36].map(pt), radius: pt(6), ruleHair: pt(0.5), rule: pt(1), ruleBar: pt(2), writeLine: inch(0.3) };

/** The how-to body's own places, besides the front matter's cover: no other type's theme carries them. */
type HowToPlace = 'step-figure';

/**
 * The how-to body's own styles, besides the front matter's: every style its runs name, and every one `render` reads for a how-to by
 * name (the contents' number and page, the tips' and the quiz's badges, the answer key's numbers), so tsc fails a theme that lacks one.
 */
type HowToStyle =
  | 'contentsChapter' | 'contentsNumber' | 'contentsPage'
  | 'chapterNumeral' | 'chapterTitle' | 'partHeading' | 'stepNumber' | 'stepTitle' | 'caption'
  | 'calloutLabel' | 'calloutText'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKeyLabel' | 'answerKey' | 'tipNumber' | 'quizNumber' | 'answerKeyNumber'
  | 'folio';

/** The theme's two font roles, per script: `--f-head` and `--f-body`; for Devanagari, the Indian-language tokens' Hindi row. */
const families: Record<'Latn' | 'Deva', { head: string[]; body: string[] }> = {
  Latn: { head: ['Avenir Next'], body: ['Charter'] },
  Deva: {
    head: ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'],
    body: ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Charter'],
  },
};

/** The files of each family: this Mac's system fonts, as the tokens say; the production fonts are a pre-launch item (f12 plan Risk 13). */
const fontFiles: Record<string, string> = {
  'Avenir Next': '/System/Library/Fonts/Avenir Next.ttc',
  'Charter': '/System/Library/Fonts/Supplemental/Charter.ttc',
  'Devanagari Sangam MN': '/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc',
  'Kohinoor Devanagari': '/System/Library/Fonts/Kohinoor.ttc',
};

const BOLD = 700;
/** `--fw-heavy` is 800 in CSS; Avenir Next's Heavy face is 900 (ADR 0003 Decision 3, E14). */
const HEAVY = 900;
const LH_SOLID = 1;
const LH_BODY = 1.4;
const LH_HEAD = 1.15;
const LH_TIGHT = 1.25;
/** `--ls-caps`: the capitals' letter spacing. */
const CAPS = 0.08;

type Spec = {
  role: 'head' | 'body'; sizePt: number; lineHeight: number; weight?: number; italic?: true; caps?: true;
  colour?: ColourName | 'coverSub'; reversedOn?: ColourName;
};

/**
 * Each style as the sample's CSS sets it (`sample-screen.html`; style-spec §Chapter pages, §Front and back matter), sizes from tokens
 * §Type scale; a face, size or line height the CSS does not set is the one it inherits (`body`: the serif at 10.5 pt, 1.4). Text in
 * ink is black; the covers' text is reversed out of the teal ground (D12); above 24 pt the theme's teal and the numeral's orange tint
 * stay (AC9).
 */
const specs: Record<FrontStyle | HowToStyle, Spec> = {
  // `.cover h1`, `.cover .sub`, `.cover .au`.
  coverTitle: { role: 'head', sizePt: 40, lineHeight: LH_HEAD, weight: HEAVY, colour: 'paper', reversedOn: 'accent' },
  coverSubtitle: { role: 'head', sizePt: 15, lineHeight: LH_TIGHT, colour: 'coverSub', reversedOn: 'accent' },
  coverAuthor: { role: 'head', sizePt: 14, lineHeight: LH_BODY, weight: BOLD, caps: true, colour: 'paper', reversedOn: 'accent' },
  // `.titlepage h1`, `.sub`, `.au`.
  titlePageTitle: { role: 'head', sizePt: 40, lineHeight: LH_HEAD, weight: HEAVY, colour: 'accent' },
  titlePageSubtitle: { role: 'head', sizePt: 13, lineHeight: LH_TIGHT },
  titlePageAuthor: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: BOLD, caps: true },
  // `.copy .body`.
  copyright: { role: 'body', sizePt: 8.5, lineHeight: LH_BODY },
  // The disclaimer page, which the sample does not draw: its heading as the theme's page headings (`.xhead .t`), its text as body.
  sectionHeading: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'accent' },
  body: { role: 'body', sizePt: 10.5, lineHeight: LH_BODY },
  // `.toc h1`, `.toc .item`, its `.n` and `.p`.
  contentsTitle: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'accent' },
  contentsChapter: { role: 'head', sizePt: 11, lineHeight: LH_BODY },
  contentsNumber: { role: 'head', sizePt: 13, lineHeight: LH_BODY, weight: HEAVY },
  contentsPage: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: BOLD },
  // `.chead .num`, `.chead .ttl`: on the teal band.
  chapterNumeral: { role: 'head', sizePt: 44, lineHeight: LH_SOLID, weight: HEAVY, colour: 'keyTint' },
  chapterTitle: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'paper', reversedOn: 'accent' },
  // `h2`: the five parts' headings and the checklist's.
  partHeading: { role: 'head', sizePt: 13, lineHeight: LH_HEAD, weight: HEAVY, caps: true },
  // `.badge`: a step's, a tip's and a quiz question's number.
  stepNumber: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: HEAVY },
  tipNumber: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: HEAVY },
  quizNumber: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: HEAVY },
  // `h3`: a step's title; a tip's title and its 11 pt text (`.tip`); `figcaption`.
  stepTitle: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: BOLD },
  calloutLabel: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: BOLD },
  calloutText: { role: 'body', sizePt: 11, lineHeight: LH_BODY },
  caption: { role: 'body', sizePt: 8.5, lineHeight: LH_TIGHT, italic: true },
  // `.xhead .t`; `.mcq .q` and `.qna .q`; `.o span` and `.o b`; a worksheet's `.lab`, `.opt`, `th` and `td`; `.crow span`.
  extrasHeading: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'accent' },
  question: { role: 'body', sizePt: 10.5, lineHeight: LH_BODY, weight: BOLD },
  option: { role: 'body', sizePt: 8.5, lineHeight: LH_TIGHT },
  optionLetter: { role: 'head', sizePt: 8.5, lineHeight: LH_TIGHT, weight: BOLD },
  fieldLabel: { role: 'head', sizePt: 8.5, lineHeight: LH_BODY, weight: BOLD },
  tableText: { role: 'head', sizePt: 8.5, lineHeight: LH_BODY },
  tableHeader: { role: 'head', sizePt: 8.5, lineHeight: LH_BODY, weight: BOLD },
  checkStatement: { role: 'body', sizePt: 10.5, lineHeight: LH_BODY },
  // The answer key: its title (`.xhead .t`), a chapter's bar (`.kt`), the small capitals over each kind (`h3.sm`), an answer (`.ka`).
  answerKeyTitle: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'accent' },
  answerKeyHeading: { role: 'head', sizePt: 11, lineHeight: LH_HEAD, weight: HEAVY },
  answerKeyLabel: { role: 'head', sizePt: 8.5, lineHeight: LH_HEAD, weight: BOLD, caps: true },
  answerKey: { role: 'body', sizePt: 8.5, lineHeight: LH_TIGHT },
  answerKeyNumber: { role: 'head', sizePt: 8.5, lineHeight: LH_TIGHT, weight: BOLD },
  // `.head` and `.foot`.
  runningHead: { role: 'head', sizePt: 8.5, lineHeight: LH_BODY, caps: true },
  folio: { role: 'head', sizePt: 8.5, lineHeight: LH_BODY, weight: BOLD },
  // `.back h1`, `.back p`, `.back .au`.
  backCoverTitle: { role: 'head', sizePt: 26, lineHeight: LH_HEAD, weight: HEAVY, colour: 'paper', reversedOn: 'accent' },
  backCoverText: { role: 'body', sizePt: 10.5, lineHeight: LH_BODY, colour: 'paper', reversedOn: 'accent' },
  backCoverAuthor: { role: 'head', sizePt: 11, lineHeight: LH_BODY, weight: BOLD, caps: true, colour: 'paper', reversedOn: 'accent' },
};

/** The scripts the theme has faces for. A book in another script fails here, naming it, rather than drawing missing letters. */
function familiesFor(script: string): { head: string[]; body: string[] } {
  if (script !== 'Latn' && script !== 'Deva') throw new Error(`the how-to theme has no fonts for the script "${script}"`);
  return families[script];
}

/**
 * Every style, resolved for the script; Devanagari has no italic, so its captions are upright (indian-languages tokens, `.cap`), and
 * its caps styles carry no letter-spacing, which would break the headline (shirorekha) between letters (round 1, Medium 1).
 */
export function stylesFor(script: string): Record<FrontStyle | HowToStyle, TextStyle> {
  const roles = familiesFor(script);
  const styles = {} as Record<FrontStyle | HowToStyle, TextStyle>;
  for (const [name, spec] of Object.entries(specs) as [FrontStyle | HowToStyle, Spec][]) {
    styles[name] = {
      family: [...roles[spec.role]],
      sizePt: spec.sizePt,
      lineHeight: spec.lineHeight,
      weight: spec.weight ?? 400,
      italic: (spec.italic ?? false) && script !== 'Deva',
      colour: structuredClone(colours[spec.colour ?? 'ink']),
      ...(spec.reversedOn ? { reversedOn: structuredClone(colours[spec.reversedOn]) } : {}),
      ...(spec.caps ? { upper: true as const, ...(script === 'Deva' ? {} : { trackingEm: CAPS }) } : {}),
    };
  }
  return styles;
}

export function fontsFor(script: string): FontFile[] {
  const roles = familiesFor(script);
  const names = [...new Set([...roles.head, ...roles.body])];
  return names.map((family) => ({ family, path: fontFiles[family] }));
}

/** Each image place's frame: the cover's art the page's width x `--cover-art-h`, a step's `--frame-step-w` x `--frame-step-h`. */
export const frames: Record<FrontPlace | HowToPlace, Frame> = {
  'cover': { widthMm: inch(6), heightMm: inch(4.1) },
  'step-figure': { widthMm: inch(1.5), heightMm: inch(1.125) },
};

/** The how-to theme as the front matter and the how-to template take it. */
export const howToTheme: Theme<HowToPlace, HowToStyle> = { page, colours, spacingMm, frames, stylesFor, fontsFor };
