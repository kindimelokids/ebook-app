import { OFFERED, t, type Key } from '../languages/index.ts';
import type { BookContent } from '../book-model/index.ts';
import type { Colours, ContentsEntry, DisclaimerWording, FontFile, Format, ImageElement, Page, Part, PlaceRef, RenderInput, Run, StyleName, TextStyle } from './types.ts';

type Json = Record<string, any>;

/** A place's frame, in millimetres (a theme's tokens §Image frames). */
export type Frame = { widthMm: number; heightMm: number };

/** The place the shared front pages draw a picture in: the front cover's. */
export type FrontPlace = 'cover';

/**
 * The styles the shared front pages set: the covers, the title page, the copyright page, the disclaimer page's headings and
 * paragraphs, and the contents' title; and `runningHead`, from which `render` sizes every page's running-head box, the front
 * pages' too. The contents' entries are in the styles of the body that makes them.
 */
export const FRONT_STYLES = [
  'coverTitle', 'coverSubtitle', 'coverAuthor',
  'titlePageTitle', 'titlePageSubtitle', 'titlePageAuthor',
  'copyright',
  'sectionHeading', 'body',
  'contentsTitle',
  'backCoverTitle', 'backCoverText', 'backCoverAuthor',
  'runningHead',
] as const satisfies readonly StyleName[];
export type FrontStyle = (typeof FRONT_STYLES)[number];

/**
 * One type's theme (feature-05 Q12: one fixed theme per type): its page, colours, spacing and image frames, and its text styles and
 * font files for a script. Every value a page is drawn with comes from here; the front matter holds none of its own. The bare
 * `Theme` is what the front pages need: the cover's frame and their styles. A type's theme adds its own places `P` and styles `S`,
 * which no other theme and not this contract carry.
 */
export type Theme<P extends PlaceRef = never, S extends StyleName = never> = {
  page: Page;
  colours: Colours;
  spacingMm: RenderInput['spacingMm'];
  frames: Record<FrontPlace | P, Frame>;
  /** Every style, resolved for the script; a script the theme has no faces for throws, naming it. */
  stylesFor(script: string): Record<FrontStyle | S, TextStyle>;
  fontsFor(script: string): FontFile[];
};

/**
 * What a type's template makes its body with: text in the book's language and direction, the template's fixed words, pictures in
 * their frames. `composeBook` gives a body the kit of its theme's places `P` and styles `S`. The members are function-typed
 * properties, not methods, so tsc checks their parameters strictly: a body typed for more places or styles than its theme has is
 * not one `composeBook` takes for that theme.
 */
export type Kit<P extends PlaceRef = PlaceRef, S extends StyleName = StyleName> = {
  run: (text: string, style: S) => Run;
  /** A fixed word of the template in the book's language; never another language's (feature-05 AC5). */
  fixed: (key: Key, style: S, params?: Record<string, string | number>) => Run;
  /** A picture in the theme's frame for its place; an empty frame of that size while its bytes are not given. */
  image: (placeRef: P, asset: string) => ImageElement;
};

/** The kit `composeBook` gives the body of a book in the theme `T`: the front pages' places and styles and the theme's own, no others. */
export type KitOf<T> = T extends Theme<infer P, infer S> ? Kit<FrontPlace | P, FrontStyle | S> : never;

/** A type's body: its parts in book order, between the contents and the back cover, and the entries its contents list. */
export type Body = { parts: Part[]; entries: ContentsEntry[] };

/** The order the disclaimer page sets its wordings in, whatever order the content holds them in (feature-04 AC26). */
const DISCLAIMER_ORDER: readonly DisclaimerWording['kind'][] = ['medical', 'legal', 'financial'];

/**
 * The styles `render` reads for a part without a run of the part naming them, so its type's theme must carry them: the page
 * number on every page of a part with a folio; on a chapter its opener's list (`contentsSection`, its numbers `openerNumber`),
 * its extras' callouts (`calloutLabel`, `calloutText`), the numbers in its tips' discs (`tipNumber`) and before its quiz
 * questions (`quizNumber`); on the answer key the numbers of its answers (`answerKeyNumber`). `runningHead`, read on every page,
 * is a front style.
 */
const FOLIO_STYLES: readonly StyleName[] = ['folio'];
const KIND_STYLES: Partial<Record<Part['kind'], readonly StyleName[]>> = {
  chapter: ['contentsSection', 'calloutLabel', 'calloutText', 'openerNumber', 'tipNumber', 'quizNumber'],
  // A case chapter's quiz questions are numbered as a Course chapter's are.
  'case-chapter': ['quizNumber', 'chapterTitleLong', 'bandTitleLong'],
  // A how-to chapter's tips and quiz questions carry their numbers in badges.
  'howto-chapter': ['tipNumber', 'quizNumber'],
  // So do a picture book's tips and questions; the contents' number and page are read as the how-to's are.
  'lets-talk-and-play': ['tipNumber', 'quizNumber'],
  'answer-key': ['answerKeyNumber'],
};
/** The colours of a type's own that `render` reads for a part: a case's complications rule and bullets. */
const KIND_COLOURS: Partial<Record<Part['kind'], readonly (keyof Colours)[]>> = { 'case-chapter': ['alert'] };

/** Throws, naming the style or colour, when a part needs one `render` reads that the theme does not carry. */
function checkStyles(parts: readonly Part[], styles: Partial<Record<StyleName, TextStyle>>, colours: Colours): void {
  for (const part of parts) {
    for (const name of [...(part.folio ? FOLIO_STYLES : []), ...(KIND_STYLES[part.kind] ?? [])]) {
      if (styles[name] === undefined) throw new Error(`the theme has no style "${name}", which render reads on a ${part.kind} part`);
    }
    for (const name of KIND_COLOURS[part.kind] ?? []) {
      if (colours[name] === undefined) throw new Error(`the theme has no colour "${name}", which render reads on a ${part.kind} part`);
    }
  }
}

/** A length in millimetres as pixels at 300 ppi, rounded: the size a picture is made at (tokens.md §Image frames). */
export const px = (mm: number): number => Math.round((mm * 300) / 25.4);

/**
 * A book of any type as an engine-neutral `RenderInput`, in the type's theme: the pages every type shares (feature-05 AC1, AC4,
 * AC5, AC7, AC8), with the type's body between the contents and the back cover. The front cover, title page, copyright page,
 * the disclaimer page when the book has one, and the contents come first, none with a page number or running head (AC7, A1);
 * the contents list the body's entries and run onto more pages when they need them (A3); the back cover comes last (AC6). The
 * content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeBook<P extends PlaceRef = never, S extends StyleName = never>(
  content: BookContent,
  format: Format,
  theme: Theme<P, S>,
  pictures: ReadonlyMap<string, Uint8Array>,
  body: (kit: Kit<FrontPlace | P, FrontStyle | S>) => Body,
): RenderInput {
  const { code, script, direction: dir } = content.profile.language;
  const lang = OFFERED.find((l) => l === code);

  const run = (text: string, style: FrontStyle | S): Run => ({ text, style, lang: code, dir });
  const fixed = (key: Key, style: FrontStyle | S, params: Record<string, string | number> = {}): Run => {
    if (lang === undefined) throw new Error(`no wording for "${key}" in language "${code}"`);
    return run(t(key, lang, params), style);
  };
  const image = (placeRef: FrontPlace | P, asset: string): ImageElement => {
    const frame: Frame | undefined = theme.frames[placeRef];
    if (frame === undefined) throw new Error(`the theme has no frame for the place "${placeRef}"`);
    const { widthMm, heightMm } = frame;
    return { placeRef, asset, widthMm, heightMm, widthPx: px(widthMm), heightPx: px(heightMm), bytes: pictures.get(asset) ?? null };
  };

  const { cover } = content;
  const subtitle = (style: FrontStyle) => (cover.subtitle === undefined ? null : run(cover.subtitle, style));
  const { parts, entries } = body({ run, fixed, image });

  // The disclaimer page, when the book has one: each wording's heading and paragraphs, as stored, in the book's language (AC8).
  const disclaimerPage = content.disclaimerPage as { wordings: Json[] } | null;
  const disclaimer: Part[] =
    disclaimerPage === null
      ? []
      : [
          {
            kind: 'disclaimer',
            folio: false,
            wordings: DISCLAIMER_ORDER.flatMap((kind) => disclaimerPage.wordings.filter((w) => w.kind === kind)).map((w) => ({
              kind: w.kind,
              heading: run(w.heading, 'sectionHeading'),
              paragraphs: (w.paragraphs as string[]).map((p) => run(p, 'body')),
            })),
          },
        ];

  const styles = theme.stylesFor(script);
  checkStyles(parts, styles, theme.colours);

  return {
    format,
    language: { code, dir },
    page: structuredClone(theme.page),
    colours: structuredClone(theme.colours),
    // `styles` holds the type's own styles, not every type's: all its runs name (its kit's types) and all `render` reads for
    // its parts (`checkStyles`).
    styles: styles as RenderInput['styles'],
    fonts: theme.fontsFor(script),
    spacingMm: { ...theme.spacingMm, steps: [...theme.spacingMm.steps] },
    parts: [
      { kind: 'cover', folio: false, title: run(cover.title, 'coverTitle'), subtitle: subtitle('coverSubtitle'), author: run(cover.author, 'coverAuthor'), image: image('cover', cover.image.asset) },
      { kind: 'title-page', folio: false, title: run(cover.title, 'titlePageTitle'), subtitle: subtitle('titlePageSubtitle'), author: run(cover.author, 'titlePageAuthor') },
      { kind: 'copyright', folio: false, line: fixed('book.copyright', 'copyright', { year: content.copyrightPage.year, author: cover.author }), title: run(cover.title, 'copyright') },
      ...disclaimer,
      { kind: 'contents', folio: false, title: fixed('book.contents', 'contentsTitle'), entries },
      ...parts,
      { kind: 'back-cover', folio: false, title: run(cover.title, 'backCoverTitle'), description: content.backCover.description.map((p) => run(p, 'backCoverText')), author: run(cover.author, 'backCoverAuthor') },
    ],
  };
}
