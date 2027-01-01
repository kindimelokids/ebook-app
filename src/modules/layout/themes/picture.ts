import type { Frame, FrontPlace, FrontStyle, Theme } from '../front-matter.ts';
import type { Colour, ColourName, FontFile, Page, PictureFrame, TextStyle } from '../types.ts';

/**
 * The children's picture-book theme (approved 2026-12-24): `design/book-themes/picture-book/tokens.md` and `STYLE.md`, and for
 * Devanagari `design/book-themes/indian-languages/tokens.md` §Hindi. Every value is a token's, converted to millimetres; the few that
 * are not are named where they are set.
 */

const inch = (n: number): number => n * 25.4;

/** `--m-edge`, `--band-h`, `--band-gap`: each band sits in its margin, the text block a gap away from it. */
const EDGE = inch(0.5);
const BAND = inch(0.2);
const BAND_GAP = inch(0.1);
/** `--sp-1` to `--sp-6`. */
const STEPS = [0.08, 0.16, 0.24, 0.4, 0.6, 0.9].map(inch);
/** `--frame-h`; the frame is the text block's width. */
const FRAME_H = inch(4.6);
const PAGE = inch(8.5);
const MARGIN = EDGE + BAND + BAND_GAP;

/**
 * The picture book's own lengths (tokens §Image frame, §Page, §Other tokens). The story page's text box is what the text block leaves
 * under the frame: the frame stands `--sp-2` below the block's top, the text `--sp-3` below the frame (`.frame`, `.story`), and the
 * box ends at the block's foot, 7.7 in down, so four lines of the story's 24 pt fit it (STYLE.md §Story page).
 */
export const pictureFrame: PictureFrame = {
  frameBorderMm: inch(0.07),
  frameRadiusMm: inch(0.3),
  tabRadiusMm: inch(0.2),
  bandMm: BAND,
  coverInsetMm: inch(0.7),
  bylineTopMm: inch(3.05),
  radiusSmallMm: inch(0.12),
  sketchWidthMm: inch(0.9),
  sketchHeightMm: inch(1.8),
  contentsNumberMm: inch(0.5),
  dotMm: inch(0.03),
  barcodeHeightMm: inch(1.2),
  barcodeInsetMm: inch(0.25),
  storyBoxMm: PAGE - 2 * MARGIN - STEPS[1] - FRAME_H - STEPS[2],
};

/**
 * 8.5 x 8.5 in (feature-05 AC24, D5). The margins are mirrored: `--m-inner` 0.8 in on the gutter side, `--m-outer` 0.6 in, `--m-top` and
 * `--m-bottom` 0.8 in, each `--m-edge` + `--band-h` + `--band-gap`; the running head fills the top band and the page number the foot band,
 * each starting `--m-edge` from the trim (STYLE.md §Running heads, page numbers, margins). No side column: the text block is 7.1 in wide.
 * The page carries the picture book's own lengths, by which `render` draws its pages in the picture sample's arrangement.
 */
export const page: Page = {
  widthMm: PAGE,
  heightMm: PAGE,
  bleedMm: 0,
  margins: { topMm: MARGIN, bottomMm: MARGIN, innerMm: inch(0.8), outerMm: inch(0.6) },
  headFromEdgeMm: EDGE,
  folioFromEdgeMm: EDGE,
  columns: { mainMm: inch(7.1), sideMm: 0, gapMm: 0 },
  picture: pictureFrame,
};

/**
 * The tokens' colours by the role each plays: `--c-accent` (= `--c-frame`) the picture frame and the number badges, `--c-accent-soft` the
 * part tab and the small badges, `--c-cover-title` the large headings and the cover title, `--c-card` the back cover's card and the
 * worksheet, `--c-rule` the rules, `--c-cover-bg` the sky of both covers and of a frame whose picture is not made yet (`.frame`'s ground).
 * Every text of 24 pt or below is ink, 100% black (owner G8; feature-05 D12); none is reversed out of a ground. The CMYK values are the
 * plain device conversion of the RGB value, black as K only; the colour-managed conversion waits for the printers' profile (ADR 0003
 * Decision 4). The art palette colours placeholder art only, which `render` does not draw.
 */
export const colours: Record<ColourName | 'sky', Colour> = {
  ink: { rgb: '#000000', cmyk: [0, 0, 0, 100] },
  paper: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  accent: { rgb: '#F08A3C', cmyk: [0, 43, 75, 6] },
  accentTint: { rgb: '#FFE9B8', cmyk: [0, 9, 28, 0] },
  key: { rgb: '#C4501A', cmyk: [0, 59, 87, 23] },
  keyTint: { rgb: '#FFF4DC', cmyk: [0, 4, 14, 0] },
  write: { rgb: '#FFFFFF', cmyk: [0, 0, 0, 0] },
  rule: { rgb: '#E4D6BC', cmyk: [0, 6, 18, 11] },
  sky: { rgb: '#BFE6F2', cmyk: [21, 5, 0, 5] },
};

/**
 * The spacing scale; the radius is `--radius-m`; the hairline and a line `--rule-w`, the heaviest rule `--dot-w`; a writing line is
 * `--sp-4` high (`.lines i`).
 */
export const spacingMm = { steps: STEPS, radius: inch(0.2), ruleHair: inch(0.02), rule: inch(0.02), ruleBar: inch(0.03), writeLine: STEPS[3] };

/** The picture body's own places, besides the front matter's cover: no other type's theme carries them. */
type PicturePlace = 'story-picture';

/**
 * The picture body's own styles, besides the front matter's: every style its runs name, every one the shared extras name, and every one
 * `render` reads for a picture book by name (the contents' number and page, the badges' numbers, the page number), so tsc fails a theme
 * that lacks one.
 */
type PictureStyle =
  | 'contentsChapter' | 'contentsNumber' | 'contentsPage' | 'partTab' | 'storyText'
  | 'chapterTitle' | 'lead' | 'calloutLabel' | 'calloutText'
  | 'extrasHeading' | 'question' | 'option' | 'optionLetter' | 'tableText' | 'tableHeader' | 'fieldLabel' | 'checkStatement'
  | 'answerKeyTitle' | 'answerKeyHeading' | 'answerKeyLabel' | 'answerKey' | 'tipNumber' | 'quizNumber' | 'answerKeyNumber'
  | 'folio';

type Role = 'display' | 'story' | 'body';

/**
 * The theme's three font roles, per script: `--font-display`, `--font-story`, `--font-body`, each its first face, the one this Mac has.
 * For Devanagari, the Indian-language tokens' Hindi rows: the display and the plain sans take `--f-head`'s (Kohinoor Devanagari first),
 * the story's reading face `--f-body`'s (Devanagari Sangam MN first), each with the theme's face behind them for Latin letters.
 */
const families: Record<'Latn' | 'Deva', Record<Role, string[]>> = {
  Latn: { display: ['Arial Rounded MT'], story: ['Chalkboard SE'], body: ['Avenir Next'] },
  Deva: {
    display: ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Arial Rounded MT'],
    story: ['Devanagari Sangam MN', 'Kohinoor Devanagari', 'Chalkboard SE'],
    body: ['Kohinoor Devanagari', 'Devanagari Sangam MN', 'Avenir Next'],
  },
};

/** The files of each family: this Mac's system fonts, as the tokens say; the production fonts are a pre-launch item (f12 plan Risk 13). */
const fontFiles: Record<string, string> = {
  'Arial Rounded MT': '/System/Library/Fonts/Supplemental/Arial Rounded Bold.ttf',
  'Chalkboard SE': '/System/Library/Fonts/Supplemental/ChalkboardSE.ttc',
  'Avenir Next': '/System/Library/Fonts/Avenir Next.ttc',
  'Devanagari Sangam MN': '/System/Library/Fonts/Supplemental/Devanagari Sangam MN.ttc',
  'Kohinoor Devanagari': '/System/Library/Fonts/Kohinoor.ttc',
};

const BOLD = 700;
/**
 * `--fw-display` is 400: Arial Rounded MT Bold is a single bold face, set at its own weight (tokens §Fonts). A Devanagari display face
 * has a regular and a bold, so there the display role takes the bold, for the headings to keep the weight the display face gives them.
 */
const DISPLAY: Record<'Latn' | 'Deva', number> = { Latn: 400, Deva: BOLD };
const LH_STORY = 1.42;
const LH_BODY = 1.38;
const LH_TIGHT = 1.12;
const LH_SOLID = 1;
/** `--track`: the running head's letter spacing, for a script whose letters may be spaced. */
const TRACK = 0.04;

type Spec = { role: Role; sizePt: number; lineHeight: number; bold?: true; colour?: 'key'; track?: true };

/**
 * Each style as the sample's CSS sets it (`sample-screen.html`; STYLE.md), sizes from tokens §Type scale. Text in ink is black; above
 * 24 pt the large headings take `--c-cover-title` (AC9). A line box the CSS sets in a length is given as a multiple of the size: the
 * running head's and the page number's are the band, 0.2 in (14.4 pt).
 */
const specs: Record<FrontStyle | PictureStyle, Spec> = {
  // `.cover h1`; the subtitle under it, which the sample's cover does not set (feature-05 AC4), as the title page's; `.byline`.
  coverTitle: { role: 'display', sizePt: 54, lineHeight: LH_TIGHT, colour: 'key' },
  coverSubtitle: { role: 'story', sizePt: 20, lineHeight: LH_BODY },
  coverAuthor: { role: 'display', sizePt: 20, lineHeight: LH_SOLID },
  // `.title-page h1`, `.sub`, `.by`.
  titlePageTitle: { role: 'display', sizePt: 42, lineHeight: LH_TIGHT, colour: 'key' },
  titlePageSubtitle: { role: 'story', sizePt: 20, lineHeight: LH_BODY },
  titlePageAuthor: { role: 'display', sizePt: 20, lineHeight: LH_SOLID },
  // `.copyright`.
  copyright: { role: 'body', sizePt: 12, lineHeight: LH_BODY },
  // The disclaimer page, which the sample does not draw: its heading as the theme's `h2`, its text as the extras' text.
  sectionHeading: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, colour: 'key' },
  body: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  // `.toc h2`, `.toc li`, its `.n` and `.pg`.
  contentsTitle: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, colour: 'key' },
  contentsChapter: { role: 'story', sizePt: 20, lineHeight: LH_BODY },
  contentsNumber: { role: 'display', sizePt: 20, lineHeight: LH_BODY },
  contentsPage: { role: 'display', sizePt: 20, lineHeight: LH_BODY },
  // `.tab`, `.story`.
  partTab: { role: 'display', sizePt: 18, lineHeight: LH_TIGHT },
  storyText: { role: 'story', sizePt: 24, lineHeight: LH_STORY },
  // `.extra h2` ("Let's talk and play"), `.extra .lead`, `.sec h3`.
  chapterTitle: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, colour: 'key' },
  lead: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  extrasHeading: { role: 'display', sizePt: 20, lineHeight: LH_TIGHT },
  // A tip's optional title, before its text (`.tips li`), and its text; the quiz's and the questions' `.q .text`, `.opt` and `.opt b`;
  // the worksheet's lines (`.worksheet li`) and a table's cells. The checklist's never shows: a picture book has none (AC16).
  calloutLabel: { role: 'body', sizePt: 16, lineHeight: LH_BODY, bold: true },
  calloutText: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  question: { role: 'body', sizePt: 16, lineHeight: LH_BODY, bold: true },
  option: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  optionLetter: { role: 'display', sizePt: 12, lineHeight: LH_SOLID },
  fieldLabel: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  tableText: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  tableHeader: { role: 'body', sizePt: 16, lineHeight: LH_BODY, bold: true },
  checkStatement: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  // `.badge.sm`: a tip's and a question's number.
  tipNumber: { role: 'display', sizePt: 16, lineHeight: LH_SOLID },
  quizNumber: { role: 'display', sizePt: 16, lineHeight: LH_SOLID },
  // The answer key: its `h2`, the group's `.keyh`, a `dt` and a `dd`, a number in a `dd`.
  answerKeyTitle: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, colour: 'key' },
  answerKeyHeading: { role: 'display', sizePt: 20, lineHeight: LH_SOLID },
  answerKeyLabel: { role: 'display', sizePt: 16, lineHeight: LH_BODY },
  answerKey: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  answerKeyNumber: { role: 'body', sizePt: 16, lineHeight: LH_BODY },
  // `.runhead`, `.folio`: each a line of the band's height.
  runningHead: { role: 'body', sizePt: 12, lineHeight: 1.2, track: true },
  folio: { role: 'display', sizePt: 14, lineHeight: 14.4 / 14 },
  // `.back h2`, `.back p`, `.back .author`.
  backCoverTitle: { role: 'display', sizePt: 30, lineHeight: LH_TIGHT, colour: 'key' },
  backCoverText: { role: 'story', sizePt: 15, lineHeight: LH_BODY },
  backCoverAuthor: { role: 'display', sizePt: 20, lineHeight: LH_SOLID },
};

/** The scripts the theme has faces for. A book in another script fails here, naming it, rather than drawing missing letters. */
function scriptOf(script: string): 'Latn' | 'Deva' {
  if (script !== 'Latn' && script !== 'Deva') throw new Error(`the picture-book theme has no fonts for the script "${script}"`);
  return script;
}

/**
 * Every style, resolved for the script. Nothing is italic or in capitals; the running head's letter spacing is Latin's only, as spacing
 * Devanagari's letters would break its headline (shirorekha).
 */
export function stylesFor(script: string): Record<FrontStyle | PictureStyle, TextStyle> {
  const s = scriptOf(script);
  const styles = {} as Record<FrontStyle | PictureStyle, TextStyle>;
  for (const [name, spec] of Object.entries(specs) as [FrontStyle | PictureStyle, Spec][]) {
    styles[name] = {
      family: [...families[s][spec.role]],
      sizePt: spec.sizePt,
      lineHeight: spec.lineHeight,
      weight: spec.bold ? BOLD : spec.role === 'display' ? DISPLAY[s] : 400,
      italic: false,
      colour: structuredClone(colours[spec.colour ?? 'ink']),
      ...(spec.track && s !== 'Deva' ? { trackingEm: TRACK } : {}),
    };
  }
  return styles;
}

export function fontsFor(script: string): FontFile[] {
  const roles = families[scriptOf(script)];
  const names = [...new Set([...roles.display, ...roles.story, ...roles.body])];
  return names.map((family) => ({ family, path: fontFiles[family] }));
}

/**
 * Each image place's frame: the cover's art the page's width x `--cover-art-h`, to the page's edges; a story picture the text block's
 * width (7.1 in) x `--frame-h`, 2130 x 1380 px at 300 ppi (tokens §Image frame).
 */
export const frames: Record<FrontPlace | PicturePlace, Frame> = {
  'cover': { widthMm: PAGE, heightMm: inch(5.35) },
  'story-picture': { widthMm: inch(7.1), heightMm: FRAME_H },
};

/** The picture-book theme as the front matter and the picture template take it. */
export const pictureTheme: Theme<PicturePlace, PictureStyle> = { page, colours, spacingMm, frames, stylesFor, fontsFor };
