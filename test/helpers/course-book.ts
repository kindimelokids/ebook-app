import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Json = Record<string, any>;

const schema: Json = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../src/modules/book-model/book-schema.json'), 'utf8'));

/** The schema's own sample Course books: 0 in English, 4 in Hindi. */
const sample = (lang: 'en' | 'hi'): Json => schema.examples[lang === 'en' ? 0 : 4].versions[0];

export const CREATED_AT = '2026-12-23T10:00:00+05:30';

/** A valid whole Course content (a sample of the schema, 4 chapters in English and 1 in Hindi). */
export const sampleContent = (lang: 'en' | 'hi'): Json => structuredClone(sample(lang).content);

export const profileOf = (lang: 'en' | 'hi', change: Json = {}): Json => ({ ...structuredClone(sample(lang).content.profile), ...change });

/** What the fake AI answers for chapter `i`: a sample chapter without the two things `writer` does not write, its pictures. */
export const chapterAnswer = (lang: 'en' | 'hi', i: number): Json => {
  const chapter = structuredClone(sample(lang).content.body.chapters[0]);
  delete chapter.openerImage;
  for (const section of chapter.sections) delete section.figure;
  chapter.title = `${chapter.title} ${i + 1}`;
  return chapter;
};

export const backCoverAnswer = (lang: 'en' | 'hi'): Json => structuredClone(sample(lang).content.backCover);

export const outlineAnswer = (lang: 'en' | 'hi', chapters: number): Json => ({
  title: sample(lang).content.cover.title,
  chapters: Array.from({ length: chapters }, (_, i) => ({ title: `${sample(lang).content.body.chapters[0].title} ${i + 1}` })),
});

const image = (asset: string) => ({ asset, source: 'generated' });

/** What `generation` does with the writer's parts (p6-f03-10): adds the author, the pictures and the copyright year. */
export const assemble = (profile: Json, outline: Json, chapters: Json[], backCover: Json): Json => ({
  profile,
  cover: { title: outline.title, author: 'Test Author', image: image('img-cover') },
  backCover,
  copyrightPage: { year: 2026 },
  disclaimerPage: null,
  body: {
    chapters: chapters.map((chapter, i) => ({
      ...chapter,
      openerImage: image(`img-ch${i + 1}-opener`),
      sections: chapter.sections.map((section: Json) => ({ ...section, figure: null })),
    })),
  },
});
