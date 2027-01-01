import type { BookContent } from '../../book-model/index.ts';
import { composeBook, type Body, type KitOf } from '../front-matter.ts';
import { pictureTheme } from '../themes/picture.ts';
import type { ContentsEntry, Part, PictureExtra, RenderInput, Run, StyleName } from '../types.ts';
import { answerKeyOf, extrasOf } from './extras.ts';

type Json = Record<string, any>;

/** "Let's talk and play"'s id: the name `validator` gives the section (`StoryRef`'s kind), so the book and its checks name it alike. */
const LETS_TALK_AND_PLAY = 'lets-talk-and-play';

/**
 * Lays a children's picture book out by its template (feature-05 §A, §E-§H; the picture theme's `STYLE.md`): the front pages every type
 * shares, in the picture theme, with the picture body. The theme's page carries the picture book's own lengths, which also tell `render`
 * to draw its pages in the picture sample's arrangement. The content is taken as valid: `book-model.validate` is what checks it.
 */
export function composePicture(content: BookContent, format: 'screen', pictures: ReadonlyMap<string, Uint8Array>): RenderInput {
  let byline: Run | null = null;
  const input = composeBook(content, format, pictureTheme, pictures, (kit) => {
    byline = kit.fixed('picture.byline', 'coverAuthor', { author: content.cover.author });
    return pictureBody(content, kit);
  });
  // The front cover's pill reads the template's "by" and the author, as the sample's "by Mira Anand"; the title page and the back cover
  // name the author alone, as the sample does.
  const [cover, ...rest] = input.parts;
  if (cover.kind !== 'cover' || byline === null) throw new Error('composeBook puts the cover first');
  return { ...input, parts: [{ ...cover, author: byline }, ...rest] };
}

/** The same run in another style of the theme. */
const restyled = (run: Run, style: StyleName): Run => ({ ...run, style });

/**
 * The picture body: its parts, a page a picture and its sentences, the part's title on its first page's tab (AC15); then "Let's talk
 * and play" once, after the last part, with the extras ordered (AC16, AC17), and the answer key after it, grouped under its title
 * (AC20); neither when no extras were ordered. The contents list every part with its number, then the section and the key (AC7).
 */
function pictureBody(content: BookContent, kit: KitOf<typeof pictureTheme>): Body {
  const { run, fixed, image } = kit;
  const partsIn: Json[] = (content.body as Json).parts;
  const extrasIn: Json | null = (content.body as Json).letsTalkAndPlay;
  const bookHead = run(content.cover.title, 'runningHead');

  const stories = partsIn.map((part, p): Extract<Part, { kind: 'story-part' }> => {
    const n = p + 1;
    const tab = fixed('picture.part', 'partTab', { n, title: part.title });
    return {
      kind: 'story-part',
      folio: true,
      id: `part-${n}`,
      number: n,
      tab,
      tabRef: `body.parts[${p}].title`,
      // A right-hand page names its part, a left-hand page the book (STYLE.md §Running heads).
      runningHead: { odd: restyled(tab, 'runningHead'), even: bookHead },
      pages: (part.pages as Json[]).map((page, q) => ({ picture: image('story-picture', page.picture.asset), text: run(page.text, 'storyText'), ref: `body.parts[${p}].pages[${q}]` })),
    };
  });

  const entries: ContentsEntry[] = stories.map((part, p) => ({ level: 'chapter', number: String(part.number), text: run(partsIn[p].title, 'contentsChapter'), target: part.id, extras: null }));
  if (extrasIn === null) return { parts: stories, entries };

  /**
   * The extras, in AC18's order, as the picture sample heads them: each under the template's words for a child and a grown-up (the
   * worksheet's with its title after them), the quiz and the questions with the line the sample sets under their heading, a worksheet's
   * instructions under its own.
   */
  const extras = extrasOf(kit, 1, extrasIn).map((e): PictureExtra => {
    const id = `${LETS_TALK_AND_PLAY}-${e.kind}`;
    switch (e.kind) {
      case 'tips':
        return { ...e, id, lead: null, heading: fixed('picture.extras.tips', 'extrasHeading') };
      case 'worksheet': {
        const { title, instructions } = extrasIn.worksheet;
        const heading = title === undefined ? fixed('picture.extras.worksheet', 'extrasHeading') : fixed('picture.extras.worksheet.titled', 'extrasHeading', { title });
        return { ...e, id, lead: instructions === undefined ? null : run(instructions, 'lead'), heading, title: null };
      }
      case 'mcqs':
        return { ...e, id, lead: fixed('picture.note.mcqs', 'lead'), heading: fixed('picture.extras.mcqs', 'extrasHeading') };
      case 'qna':
        return { ...e, id, lead: fixed('picture.note.qna', 'lead'), heading: fixed('picture.extras.qna', 'extrasHeading') };
      case 'checklist':
        throw new Error('a picture book has no checklist (feature-05 AC16): its content is not valid');
    }
  });
  const title = fixed('picture.letsTalkAndPlay', 'chapterTitle');
  const section: Extract<Part, { kind: 'lets-talk-and-play' }> = {
    kind: 'lets-talk-and-play',
    folio: true,
    id: LETS_TALK_AND_PLAY,
    title,
    lead: fixed('picture.lead', 'lead'),
    runningHead: { odd: restyled(title, 'runningHead'), even: bookHead },
    extras,
  };
  entries.push({ level: 'extras', number: null, text: restyled(section.title, 'contentsChapter'), target: section.id });

  // The answer key: one group, under "Let's talk and play" (AC20), each model answer under its question.
  const key = answerKeyOf(kit, [{ title: '', extras: extrasIn }], (words) => ({ odd: run(words, 'runningHead'), even: bookHead }));
  if (key === null) return { parts: [...stories, section], entries };
  const [group] = key.chapters;
  const questions: Json[] = extrasIn.qna ?? [];
  const answers: Extract<Part, { kind: 'answer-key' }> = {
    ...key,
    headings: { mcqs: fixed('picture.extras.mcqs', 'answerKeyLabel'), qna: null },
    chapters: [{ ...group, title: restyled(section.title, 'answerKeyHeading'), qna: group.qna.map((q, k) => ({ ...q, question: run(questions[k].question, 'answerKeyLabel') })) }],
  };
  entries.push({ level: 'answer-key', number: null, text: run(answers.title.text, 'contentsChapter'), target: answers.id });
  return { parts: [...stories, section, answers], entries };
}
