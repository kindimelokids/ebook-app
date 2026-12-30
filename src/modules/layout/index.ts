import type { BookContent, BookType } from '../book-model/index.ts';
import { composeCourse } from './templates/course.ts';
import { px } from './front-matter.ts';
import { frames } from './themes/course.ts';
import type { Format, ImagePlace, PlaceRef, RenderInput } from './types.ts';

export type {
  Callout, Colour, ColourName, ContentsEntry, DisclaimerWording, Extra, FontFile, Format, ImageElement, ImagePlace, Page, Part, PlaceRef, RenderInput,
  Run, RunningHead, Section, StyleName, TextStyle, WorksheetItem,
} from './types.ts';

const FORMATS: readonly Format[] = ['screen'];

function checkFormat(format: string): asserts format is Format {
  if (!FORMATS.some((f) => f === format)) throw new Error(`layout has no "${format}" format yet; it lays out ${FORMATS.join(', ')}`);
}

/**
 * A book's content as an engine-neutral `RenderInput`, by its type's template and theme (ADR 0003 Decision 2). `pictures` holds
 * the bytes of the pictures the caller has, by asset id; a place whose picture is not among them is drawn as an empty frame of
 * its size. Only the Course / workbook type is laid out yet; the other three are feature 05's (`p5-04`).
 */
export function compose(content: BookContent, format: Format, pictures: ReadonlyMap<string, Uint8Array> = new Map()): RenderInput {
  checkFormat(format);
  if (content.profile.type !== 'course-workbook') throw new Error(`layout has no template for the type "${content.profile.type}" yet`);
  return composeCourse(content, format, pictures);
}

const PLACES: Record<BookType, readonly PlaceRef[]> = { course: ['cover', 'chapter-opener', 'section-figure'] };

/** Each image place of a type's template, with the pixel size at 300 ppi that generation asks pictures for (f03 plan Risk 7). */
export function imagePlaces(type: BookType, format: Format): ImagePlace[] {
  checkFormat(format);
  return PLACES[type].map((placeRef) => ({ placeRef, widthPx: px(frames[placeRef].widthMm), heightPx: px(frames[placeRef].heightMm) }));
}
