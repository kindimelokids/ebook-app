import { OFFERED, t, type Key } from '../languages/index.ts';
import type { BookContent } from '../book-model/index.ts';
import type { Colour, ColourName, ContentsEntry, DisclaimerWording, FontFile, Format, ImageElement, Page, Part, PlaceRef, RenderInput, Run, StyleName, TextStyle } from './types.ts';

type Json = Record<string, any>;

/** A place's frame, in millimetres (a theme's tokens §Image frames). */
export type Frame = { widthMm: number; heightMm: number };

/**
 * One type's theme (feature-05 Q12: one fixed theme per type): its page, colours, spacing and image frames, and its text styles and
 * font files for a script. Every value a page is drawn with comes from here; the front matter holds none of its own.
 */
export type Theme = {
  page: Page;
  colours: Record<ColourName, Colour>;
  spacingMm: RenderInput['spacingMm'];
  frames: Record<PlaceRef, Frame>;
  /** Every style, resolved for the script; a script the theme has no faces for throws, naming it. */
  stylesFor(script: string): Record<StyleName, TextStyle>;
  fontsFor(script: string): FontFile[];
};

/** What a type's template makes its body with: text in the book's language and direction, the template's fixed words, pictures in their frames. */
export type Kit = {
  run(text: string, style: StyleName): Run;
  /** A fixed word of the template in the book's language; never another language's (feature-05 AC5). */
  fixed(key: Key, style: StyleName, params?: Record<string, string | number>): Run;
  /** A picture in the theme's frame for its place; an empty frame of that size while its bytes are not given. */
  image(placeRef: PlaceRef, asset: string): ImageElement;
};

/** A type's body: its parts in book order, between the contents and the back cover, and the entries its contents list. */
export type Body = { parts: Part[]; entries: ContentsEntry[] };

/** The order the disclaimer page sets its wordings in, whatever order the content holds them in (feature-04 AC26). */
const DISCLAIMER_ORDER: readonly DisclaimerWording['kind'][] = ['medical', 'legal', 'financial'];

/** A length in millimetres as pixels at 300 ppi, rounded: the size a picture is made at (tokens.md §Image frames). */
export const px = (mm: number): number => Math.round((mm * 300) / 25.4);

/**
 * A book of any type as an engine-neutral `RenderInput`, in the type's theme: the pages every type shares (feature-05 AC1, AC4,
 * AC5, AC7, AC8), with the type's body between the contents and the back cover. The front cover, title page, copyright page,
 * the disclaimer page when the book has one, and the contents come first, none with a page number or running head (AC7, A1);
 * the contents list the body's entries and run onto more pages when they need them (A3); the back cover comes last (AC6). The
 * content is taken as valid: `book-model.validate` is what checks it.
 */
export function composeBook(content: BookContent, format: Format, theme: Theme, pictures: ReadonlyMap<string, Uint8Array>, body: (kit: Kit) => Body): RenderInput {
  const { code, script, direction: dir } = content.profile.language;
  const lang = OFFERED.find((l) => l === code);

  const run = (text: string, style: StyleName): Run => ({ text, style, lang: code, dir });
  const fixed = (key: Key, style: StyleName, params: Record<string, string | number> = {}): Run => {
    if (lang === undefined) throw new Error(`no wording for "${key}" in language "${code}"`);
    return run(t(key, lang, params), style);
  };
  const image = (placeRef: PlaceRef, asset: string): ImageElement => {
    const { widthMm, heightMm } = theme.frames[placeRef];
    return { placeRef, asset, widthMm, heightMm, widthPx: px(widthMm), heightPx: px(heightMm), bytes: pictures.get(asset) ?? null };
  };

  const { cover } = content;
  const subtitle = (style: StyleName) => (cover.subtitle === undefined ? null : run(cover.subtitle, style));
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

  return {
    format,
    language: { code, dir },
    page: structuredClone(theme.page),
    colours: structuredClone(theme.colours),
    styles: theme.stylesFor(script),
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
