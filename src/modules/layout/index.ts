import type { BookContent, BookType } from '../book-model/index.ts';
import { composeCase } from './templates/case.ts';
import { composeCourse } from './templates/course.ts';
import { px, type Frame } from './front-matter.ts';
import { caseTheme } from './themes/case.ts';
import { course } from './themes/course.ts';
import type { Format, ImagePlace, PlaceRef, RenderInput } from './types.ts';

export type {
  BandWords, Callout, Case, CaseBlock, CaseExtra, CaseFrame, CaseSection, Colour, ColourName, Colours, ContentsEntry, DisclaimerWording, Extra, ExtraBody, FontFile, Format, ImageElement, ImagePlace, Page, Part, PlaceRef, RenderInput,
  Run, RunningHead, Section, StyleName, TextStyle, TypeColourName, WorksheetItem,
} from './types.ts';

const FORMATS: readonly Format[] = ['screen'];

function checkFormat(format: string): asserts format is Format {
  if (!FORMATS.some((f) => f === format)) throw new Error(`layout has no "${format}" format yet; it lays out ${FORMATS.join(', ')}`);
}

/**
 * A book's content as an engine-neutral `RenderInput`, by its type's template and theme (ADR 0003 Decision 2). `pictures` holds
 * the bytes of the pictures the caller has, by asset id; a place whose picture is not among them is drawn as an empty frame of
 * its size. The Course / workbook and the reference / case book are laid out; the how-to and the picture book are feature 05's
 * later cards (`p6-f05-06`, `-07`).
 */
export function compose(content: BookContent, format: Format, pictures: ReadonlyMap<string, Uint8Array> = new Map()): RenderInput {
  checkFormat(format);
  if (content.profile.type === 'course-workbook') return composeCourse(content, format, pictures);
  if (content.profile.type === 'reference-case-book') return composeCase(content, format, pictures);
  throw new Error(`layout has no template for the type "${content.profile.type}" yet`);
}

/**
 * The types whose image places `imagePlaces` names: `book-model`'s `BookType`, the types an attempt makes, and the case book,
 * whose attempt is `p6-f05-09`'s (f05 plan §Type interface).
 */
export type LaidOutType = BookType | 'reference-case-book';

const PLACES: Record<LaidOutType, { places: readonly PlaceRef[]; frames: Partial<Record<PlaceRef, Frame>> }> = {
  course: { places: ['cover', 'chapter-opener', 'section-figure'], frames: course.frames },
  'reference-case-book': { places: ['cover', 'case-photo'], frames: caseTheme.frames },
};

/** Each image place of a type's template, with the pixel size at 300 ppi that generation asks pictures for (f03 plan Risk 7). */
export function imagePlaces(type: LaidOutType, format: Format): ImagePlace[] {
  checkFormat(format);
  const template = PLACES[type];
  if (template === undefined) throw new Error(`layout has no template for the type "${type}" yet`);
  return template.places.map((placeRef) => {
    const { widthMm, heightMm } = template.frames[placeRef]!;
    return { placeRef, widthPx: px(widthMm), heightPx: px(heightMm) };
  });
}
