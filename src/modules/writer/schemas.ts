import { bookSchema, casePartsOf, type CaseHeadingSet, type Profile } from '../book-model/index.ts';

type Json = Record<string, any>;

const EXTRAS = ['tips', 'worksheet', 'mcqs', 'qna', 'checklist'] as const;

/** `node` with only the `$defs` it reaches, so a prompt carries the shape asked for and not the whole book's. */
const withDefs = (node: Json, defs: Json): Json => {
  const needed = new Set<string>();
  const scan = (value: unknown) => {
    for (const [, name] of JSON.stringify(value).matchAll(/"\$ref":"#\/\$defs\/([^"]+)"/g)) {
      if (!needed.has(name)) {
        needed.add(name);
        scan(defs[name]);
      }
    }
  };
  scan(node);
  return { ...node, $defs: Object.fromEntries([...needed].map((name) => [name, defs[name]])) };
};

const text = { $ref: '#/$defs/Text' };

/** `{title, chapters: [{title}]}`: the book's title and its chapters' titles. */
export const outlineSchema = (): Json =>
  withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'chapters'],
      properties: {
        title: text,
        chapters: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: text } } },
      },
    },
    bookSchema.$defs,
  );

/**
 * One Course chapter as the book schema holds it, less what the writer does not write: its opener picture and its sections' pictures
 * (`images` makes them), with `intro` required (schema 1.1) and `extras` holding the extras ordered and no other. A multiple-choice
 * answer must be marked: only a user's edit may leave `null`. Taken from the book schema, so the schema stays the one source.
 */
export const chapterSchema = (profile: Profile): Json => {
  const defs = answeredDefs();
  const chapter = structuredClone(defs.CourseBody.properties.chapters.items) as Json;
  chapter.required = [...chapter.required.filter((k: string) => k !== 'openerImage'), 'intro'];
  delete chapter.properties.openerImage;
  const section = chapter.properties.sections.items;
  section.required = section.required.filter((k: string) => k !== 'figure');
  delete section.properties.figure;
  chapter.properties.extras = orderedExtras(profile, defs);
  return withDefs(chapter, defs);
};

/**
 * The book schema's `$defs`, a copy, as schema 1.1 held what the writer writes (`withoutSchema2`), with a multiple-choice answer required
 * to be marked: only a user's edit may leave `null`.
 */
const answeredDefs = (): Json => {
  const defs = withoutSchema2(structuredClone(bookSchema.$defs) as Json);
  defs.Mcq.properties.answer = { type: 'integer', minimum: 0, maximum: 3, description: defs.Mcq.properties.answer.description };
  return defs;
};

/**
 * `defs` (a copy of the book schema's) cut back to the 1.x shapes the writer writes, until the practice cards put the 2.0 shapes back
 * together in `writer`, `layout` and `render` (known-issues-f05 §7 bullet 11): `layout` and `render` read only 1.x worksheet `items`, so
 * the worksheet keeps `items` and loses `tasks` (p6-f05-12, Decision 1). 5 MCQs, each with no marks and none an assertion-reason item; 3
 * QnA; no worked example in a section or a step. Schema 2.0's `BookContent` accepts what this asks for, and strict mode, which requires
 * every property, is never sent a 2.0-only one. The four exam-format extras never reach the writer (`EXTRAS`).
 */
const withoutSchema2 = (defs: Json): Json => {
  defs.Extras.properties.mcqs = { type: 'array', minItems: 5, maxItems: 5, items: { $ref: '#/$defs/Mcq' } };
  defs.Extras.properties.qna = { type: 'array', minItems: 3, maxItems: 3, items: { $ref: '#/$defs/Qna' } };
  delete defs.Mcq.properties.marks;
  const worksheet = defs.Worksheet;
  delete worksheet.properties.tasks;
  delete worksheet.oneOf;
  delete worksheet.description;
  worksheet.required = ['items'];
  // From the sentence naming the 1.x kinds on, as 1.1 had it: the one before it says 2.0 worksheets hold tasks instead.
  defs.WorksheetItem.description = defs.WorksheetItem.description.replace(/^.*?(?=write:)/s, '');
  delete defs.CourseBody.properties.chapters.items.properties.sections.items.properties.workedExamples;
  // Defensive, with no effect today: `howToSchema` rebuilds a step from `title` and `text` alone; kept so no later step schema takes it.
  delete defs.HowToBody.properties.chapters.items.properties.steps.items.properties.workedExamples;
  return defs;
};

/** `Extras` holding the extras ordered and no other, each required. */
const orderedExtras = (profile: Profile, defs: Json): Json => {
  const ordered = extrasOrdered(profile);
  return {
    type: 'object',
    additionalProperties: false,
    required: ordered,
    properties: Object.fromEntries(ordered.map((name) => [name, defs.Extras.properties[name]])),
  };
};

/** A case book's outline: its title, its chapters (categories) and each one's case titles. */
export const caseOutlineSchema = (): Json =>
  withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'chapters'],
      properties: {
        title: text,
        chapters: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'cases'],
            properties: {
              title: text,
              cases: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: text } } },
            },
          },
        },
      },
    },
    bookSchema.$defs,
  );

/**
 * One case as the model writes it: its title, a description of its photo (`images` makes the photo, so `photo` is not asked for), and
 * the heading set's seven parts by name, each the book schema's own case part (one or more `Block`s). The writer puts the parts in the
 * set's order as `CaseBody`'s `parts`.
 */
export const caseSchema = (set: CaseHeadingSet): Json => {
  const defs = bookSchema.$defs as Json;
  const part = defs.CaseBody.properties.chapters.items.properties.cases.items.properties.parts.items;
  const slots = casePartsOf(set);
  return withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'photoDescription', ...slots],
      properties: {
        title: text,
        photoDescription: { ...text, description: 'What the photo shows, for the picture maker; not printed.' },
        ...Object.fromEntries(slots.map((slot) => [slot, part])),
      },
    },
    defs,
  );
};

/**
 * A case book chapter's extras: those ordered and no other, each MCQ marked and explained (feature-05 AC20: the answer key prints the
 * answer and its explanation), each QnA with its model answer, as the book schema already requires.
 */
export const extrasSchema = (profile: Profile): Json => {
  const defs = explainedDefs();
  return withDefs(orderedExtras(profile, defs), defs);
};

/** `answeredDefs`, with each MCQ's explanation required as well: the answer key prints it (feature-05 AC20). */
const explainedDefs = (): Json => {
  const defs = answeredDefs();
  defs.Mcq.required = [...defs.Mcq.required, 'explanation'];
  return defs;
};

/**
 * One how-to chapter as the model writes it: the book schema's own `HowToBody` chapter, its five parts in order, less each step's picture
 * place (`images` fills it), which the model describes instead in `figureDescription` (one sentence in English, not printed and not
 * counted); `extras` holds the extras ordered and no other, each MCQ marked and explained, each QnA with its model answer.
 */
export const howToSchema = (profile: Profile): Json => {
  const defs = explainedDefs();
  const chapter = structuredClone(defs.HowToBody.properties.chapters.items) as Json;
  const step = chapter.properties.steps.items;
  // Only the step's text keys are kept: a picture place, `figure` and any later one (schema 2.1's optional `diagram`, ADR 0014), is not asked for.
  const kept = ['title', 'text'];
  step.properties = {
    ...Object.fromEntries(kept.map((k) => [k, step.properties[k]])),
    figureDescription: { ...text, description: "What the step's picture shows, for the picture maker; not printed." },
  };
  step.required = [...kept, 'figureDescription'];
  chapter.properties.extras = orderedExtras(profile, defs);
  return withDefs(chapter, defs);
};

/** A picture book's outline: its title and its story parts' titles (the plan, not the model, gives each part its pages). */
export const pictureOutlineSchema = (): Json =>
  withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['title', 'parts'],
      properties: {
        title: text,
        parts: { type: 'array', minItems: 1, items: { type: 'object', additionalProperties: false, required: ['title'], properties: { title: text } } },
      },
    },
    bookSchema.$defs,
  );

/**
 * One story part's pages as the model writes them: exactly `pages` of them, each the book schema's own page text, less its picture
 * (`images` makes it), which the model describes instead in `pictureDescription` (one sentence in English, not printed and not counted).
 * The part's title is its outline title.
 */
export const storyPartSchema = (pages: number): Json => {
  const defs = bookSchema.$defs as Json;
  const page = defs.PictureBody.properties.parts.items.properties.pages.items;
  return withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['pages'],
      properties: {
        pages: {
          type: 'array',
          minItems: pages,
          maxItems: pages,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['text', 'pictureDescription'],
            properties: {
              text: page.properties.text,
              pictureDescription: { ...text, description: "What the page's picture shows, for the picture maker; not printed." },
            },
          },
        },
      },
    },
    defs,
  );
};

/**
 * A picture book's "Let's talk and play": the extras ordered and no other (never the checklist: a picture book is not ordered with it),
 * each MCQ marked and explained, each QnA with its model answer, for the answer key; each MCQ of three options, as the picture theme
 * draws them (`design/book-themes/picture-book/STYLE.md` §Validator and spec checks), within the schema's 2 to 4.
 */
export const letsTalkAndPlaySchema = (profile: Profile): Json => {
  const defs = explainedDefs();
  defs.Mcq.properties.options = { ...defs.Mcq.properties.options, minItems: 3, maxItems: 3 };
  return withDefs(orderedExtras(profile, defs), defs);
};

/** `{description: [3 or 4 paragraphs]}` (feature-05 AC6). */
export const backCoverSchema = (): Json =>
  withDefs(
    {
      type: 'object',
      additionalProperties: false,
      required: ['description'],
      properties: { description: { type: 'array', minItems: 3, maxItems: 4, items: text } },
    },
    bookSchema.$defs,
  );

export const extrasOrdered = (profile: Profile): string[] => EXTRAS.filter((name) => profile.extrasOrdered[name]);
