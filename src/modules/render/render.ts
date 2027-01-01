import { statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { bookSchema, type BookContent, type PartRef } from '../book-model/index.ts';
import { compose, type FontFile, type Format, type StoryPlace } from '../layout/index.ts';
import { record as meteringRecord } from '../metering/index.ts';
import { binaryProblems, makePdf, pinnedSha256 } from './adapters/typst/index.ts';
import { pageCount } from './pdf.ts';
import type { Engine, Overflow, RenderOptions, RenderRequest, RenderSettings, Rendered } from './types.ts';

export { settingsFromEnv } from './adapters/typst/index.ts';

/** Engines the start-up check passed. */
const checked = new WeakSet<Engine>();

/** Each font file of `fonts` that is not a file in `fontDir`, by the path looked at. The folder holds the theme's files under their own names. */
function missingFonts(fontDir: string, fonts: readonly FontFile[]): string[] {
  const paths = [...new Set(fonts.map((font) => join(fontDir, basename(font.path))))];
  return paths.filter((path) => !statSync(path, { throwIfNoEntry: false })?.isFile());
}

/** The course theme's font files for an English book, as `layout` composes one: the schema's own English Course sample. */
function courseFonts(): FontFile[] {
  const sample = (bookSchema.examples as { versions: { content: BookContent }[] }[])
    .map((example) => example.versions[0].content)
    .find((content) => content.profile.type === 'course-workbook' && content.profile.language.code === 'en');
  if (!sample) throw new Error('The book schema has no English Course sample to read the course theme fonts from.');
  return compose(sample, 'screen').fonts;
}

/**
 * The start-up check (ADR 0003 Decisions 1, 8; known-issues-adr §ADR 0003 round 1, finding 6). The engine binary must be the
 * one whose sha256 is `expectedSha256`, by default the one pinned for this platform, and every font file of the course theme
 * must be in the font folder. Anything missing or wrong stops start-up with one message naming all of it. Only this argument
 * changes the hash expected: no setting, file or command-line argument does.
 */
export async function checkEngine(settings: RenderSettings, expectedSha256: string | null = pinnedSha256()): Promise<Engine> {
  const problems = await binaryProblems(settings.binaryPath, expectedSha256);
  if (!settings.fontDir) problems.push('RENDER_FONT_DIR is not set: it names the folder holding the course theme font files.');
  else for (const path of missingFonts(settings.fontDir, courseFonts())) problems.push(`The course theme font file ${path} is missing.`);
  if (problems.length) throw new Error(`The renderer cannot start:\n- ${problems.join('\n- ')}`);
  const engine: Engine = Object.freeze({ binaryPath: settings.binaryPath!, fontDir: settings.fontDir! });
  checked.add(engine);
  return engine;
}

/** A picture book's story page's text box or a part's title, by its place in the content (`StoryPlace`). */
const STORY_PLACE = /^body\.parts\[(0|[1-9]\d*)\]\.(pages\[(0|[1-9]\d*)\]|title)$/;
const isStoryPlace = (ref: unknown): ref is StoryPlace => typeof ref === 'string' && STORY_PLACE.test(ref);

/** An overflow mark as the engine wrote it, checked: a part the book model names, or a place in a picture book's story; two lengths in points. */
function overflowsOf(marks: unknown): Overflow[] {
  const bad = (mark: unknown): never => {
    throw new Error(`The renderer wrote a malformed overflow mark: ${JSON.stringify(mark)}`);
  };
  if (!Array.isArray(marks)) return bad(marks);
  return marks.map((mark): Overflow => {
    const { partRef, neededPt, boxPt } = (mark ?? {}) as Record<string, any>;
    const length = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
    const index = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
    const ref: PartRef | StoryPlace | null =
      isStoryPlace(partRef) ? partRef
      : partRef?.kind === 'back-cover' ? { kind: 'back-cover' }
      : partRef?.kind === 'chapter' && Number.isSafeInteger(partRef.chapter) && partRef.chapter >= 1 ? { kind: 'chapter', chapter: partRef.chapter }
      // A case book's case, its title's or one of its seven parts' box: indexes from 0, as the book model names a case.
      : partRef?.kind === 'case' && index(partRef.chapter) && index(partRef.case) ? { kind: 'case', chapter: partRef.chapter, case: partRef.case }
      // A how-to's chapter, its band's title: indexed from 0, as the book model names it.
      : partRef?.kind === 'howto-chapter' && index(partRef.chapter) ? { kind: 'howto-chapter', chapter: partRef.chapter }
      : null;
    if (!ref || !length(neededPt) || !length(boxPt)) return bad(mark);
    return { partRef: ref, neededPt, boxPt };
  });
}

/**
 * The renderer port (module map row `render`): `render(content, format, {costRef, pictures})` composes the book through `layout`
 * with its pictures, makes the file with the checked engine as a child process, and returns `{bytes, pages, overflows}`, the
 * pages read from the file made (N3). It refuses to run inside a `db.tx`, and records each render made by `metering`
 * against `costRef`. A render on this host costs nothing (ADR 0003 §The numbers it must meet, Cost: locally ₹0).
 */
export function createRender(options: RenderOptions) {
  const { engine, inTx, record = meteringRecord, now = () => new Date(), timeoutMs = 300_000, timeLimit = (ms: number) => AbortSignal.timeout(ms) } = options;
  if (!checked.has(engine)) throw new Error('The engine has not passed the start-up check: make it with checkEngine(settingsFromEnv(process.env)).');

  return async function render(content: BookContent, format: Format, request: RenderRequest): Promise<Rendered> {
    if (inTx()) throw new Error('render runs outside any db.tx (ADR 0002 Decision 5, module map rule 9): call it before or after the transaction.');
    const input = compose(content, format, request.pictures);
    const missing = missingFonts(engine.fontDir, input.fonts);
    if (missing.length) throw new Error(`The book's font files are not in the font folder ${engine.fontDir}: ${missing.join(', ')}.`);
    const made = await makePdf(engine, input, { signal: timeLimit(timeoutMs), ms: timeoutMs });
    const rendered: Rendered = { bytes: made.bytes, pages: pageCount(made.bytes), overflows: overflowsOf(made.overflows) };
    await record(request.costRef, 'render', { format, pages: rendered.pages }, 0, now());
    return rendered;
  };
}
