import type { BookContent, BookType } from '../book-model/index.ts';
import { composeCase } from './templates/case.ts';
import { composeCourse } from './templates/course.ts';
import { composeHowTo } from './templates/how-to.ts';
import { composePicture } from './templates/picture.ts';
import { px, type Frame } from './front-matter.ts';
import { caseTheme } from './themes/case.ts';
import { course } from './themes/course.ts';
import { howToTheme } from './themes/how-to.ts';
import { pictureTheme } from './themes/picture.ts';
import type { Format, ImagePlace, PlaceRef, RenderInput } from './types.ts';

export type {
  BandWords, Callout, Case, CaseBlock, CaseExtra, CaseFrame, CaseSection, Colour, ColourName, Colours, ContentsEntry, DisclaimerWording, Extra, ExtraBody, FontFile, Format, HowToExtra, HowToFrame, HowToStep, ImageElement, ImagePlace, Page, Part, PictureExtra, PictureFrame, PlaceRef, RenderInput,
  Run, RunningHead, Section, StoryPage, StoryPlace, StyleName, TextStyle, TypeColourName, WorksheetItem,
} from './types.ts';

const FORMATS: readonly Format[] = ['screen'];

function checkFormat(format: string): asserts format is Format {
  if (!FORMATS.some((f) => f === format)) throw new Error(`layout has no "${format}" format yet; it lays out ${FORMATS.join(', ')}`);
}

/**
 * A book's content as an engine-neutral `RenderInput`, by its type's template and theme (ADR 0003 Decision 2). `pictures` holds
 * the bytes of the pictures the caller has, by asset id; a place whose picture is not among them is drawn as an empty frame of
 * its size. Each of the four types is laid out: the Course / workbook, the reference / case book, the how-to / guide and the children's
 * picture book.
 */
export function compose(content: BookContent, format: Format, pictures: ReadonlyMap<string, Uint8Array> = new Map()): RenderInput {
  checkFormat(format);
  if (content.profile.type === 'course-workbook') return composeCourse(content, format, pictures);
  if (content.profile.type === 'reference-case-book') return composeCase(content, format, pictures);
  if (content.profile.type === 'how-to-guide') return composeHowTo(content, format, pictures);
  if (content.profile.type === 'picture-book') return composePicture(content, format, pictures);
  throw new Error(`layout has no template for the type "${content.profile.type}" yet`);
}

/**
 * The types whose image places `imagePlaces` names: `book-model`'s `BookType`, the types an attempt makes, and the case book, the
 * how-to and the picture book, whose attempts are `p6-f05-09`'s (f05 plan §Type interface).
 */
export type LaidOutType = BookType | 'reference-case-book' | 'how-to-guide' | 'picture-book';

const PLACES: Record<LaidOutType, { places: readonly PlaceRef[]; frames: Partial<Record<PlaceRef, Frame>> }> = {
  course: { places: ['cover', 'chapter-opener', 'section-figure'], frames: course.frames },
  'reference-case-book': { places: ['cover', 'case-photo'], frames: caseTheme.frames },
  'how-to-guide': { places: ['cover', 'step-figure'], frames: howToTheme.frames },
  'picture-book': { places: ['cover', 'story-picture'], frames: pictureTheme.frames },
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
