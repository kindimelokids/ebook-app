import type { PlaceRef } from '../layout/index.ts';

/** One picture place of a Course book: `chapter` and `section` count from 1, as the book numbers them. */
export type Place = { placeRef: string; kind: PlaceRef; chapter?: number; section?: number; description: string };

type Book = { title: string; chapters: { title: string; sections?: { heading: string }[] }[] };

/** m: the tier's count T, but never fewer than the required places, the cover and every chapter opener (plan Risk 18, feature-05 AC22). */
export const pictureCount = (imageCount: number, chapters: number): number => Math.max(imageCount, 1 + chapters);

/**
 * The places that get a picture, in the order they are made: the cover and every chapter opener first, then the section places in book
 * order, until the book holds m pictures (feature-05 AC21, AC22). A chapter not written yet has no section places.
 */
export function placesOf(book: Book, m: number): Place[] {
  const quoted = JSON.stringify(book.title);
  const required: Place[] = [
    { placeRef: 'cover', kind: 'cover', description: `The front cover of the book ${quoted}.` },
    ...book.chapters.map((c, i) => ({
      placeRef: `chapter-opener:${i + 1}`,
      kind: 'chapter-opener' as const,
      chapter: i + 1,
      description: `The opening picture of chapter ${i + 1}, ${JSON.stringify(c.title)}, of the book ${quoted}.`,
    })),
  ];
  const optional: Place[] = book.chapters.flatMap((c, i) =>
    (c.sections ?? []).map((s, j) => ({
      placeRef: `section-figure:${i + 1}.${j + 1}`,
      kind: 'section-figure' as const,
      chapter: i + 1,
      section: j + 1,
      description: `A picture for section ${i + 1}.${j + 1}, ${JSON.stringify(s.heading)}, in chapter ${JSON.stringify(c.title)} of the book ${quoted}.`,
    })),
  );
  return [...required, ...optional].slice(0, m);
}
