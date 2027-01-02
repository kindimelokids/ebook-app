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

/**
 * A case, how-to or picture book as its places are read from it: a case book's cases, each with its photo's description; a how-to's
 * chapters, each with its steps' figure descriptions; a picture book's story parts, each with its pages' picture descriptions.
 */
export type TypedBook =
  | { kind: 'case'; title: string; chapters: { title: string; cases: { title: string; description: string }[] }[] }
  | { kind: 'how-to'; title: string; chapters: { title: string; steps: { title: string; description: string }[] }[] }
  | { kind: 'picture'; title: string; parts: { title: string; pages: string[] }[] };

/**
 * Every picture place of a case, how-to or picture book, in the order they are made: the required ones first (the cover, then each case
 * photo or story picture in book order), then the optional ones (each how-to step's figure) in book order (feature-05 AC21, AC22, A5).
 * Each place's `chapter` and `section` count from 1: a case's chapter and case, a step's chapter and step, a story page's part and page.
 */
export function typedPlaces(book: TypedBook): { required: Place[]; optional: Place[] } {
  const quoted = JSON.stringify(book.title);
  const cover: Place = { placeRef: 'cover', kind: 'cover', description: `The front cover of the book ${quoted}.` };
  const at = (kind: PlaceRef, chapter: number, section: number, description: string): Place => ({ placeRef: `${kind}:${chapter}.${section}`, kind, chapter, section, description });
  if (book.kind === 'case') {
    const photos = book.chapters.flatMap((c, i) => c.cases.map((k, j) => at('case-photo', i + 1, j + 1, k.description || `A photo for the case ${JSON.stringify(k.title)} of the book ${quoted}.`)));
    return { required: [cover, ...photos], optional: [] };
  }
  if (book.kind === 'picture') {
    const pictures = book.parts.flatMap((p, i) => p.pages.map((description, j) => at('story-picture', i + 1, j + 1, description || `A picture for page ${j + 1} of the part ${JSON.stringify(p.title)} of the book ${quoted}.`)));
    return { required: [cover, ...pictures], optional: [] };
  }
  const figures = book.chapters.flatMap((c, i) => c.steps.map((s, j) => at('step-figure', i + 1, j + 1, s.description || `A picture for the step ${JSON.stringify(s.title)} in chapter ${JSON.stringify(c.title)} of the book ${quoted}.`)));
  return { required: [cover], optional: figures };
}
