import type { TopicCheck } from '../content-policy/index.ts';
import type { JobSpec } from '../generation/index.ts';
import { LANGS } from '../languages/index.ts';
import { levelFor, readPages, type BookType, type Extra, type FormState } from './form-model.ts';

/** A book's profile (book schema 1.1), fixed when the order is accepted: what `library.createBook` and `generation.start` are given. */
export type Profile = JobSpec['profile'];

const TYPES: Record<BookType, Profile['type']> = { course: 'course-workbook', reference: 'reference-case-book', howto: 'how-to-guide', picture: 'picture-book' };

/** The form's extras by the profile's names for them. */
const EXTRAS: Record<keyof Profile['extrasOrdered'], Extra> = { tips: 'tips', worksheet: 'worksheets', mcqs: 'mcq', qna: 'qna', checklist: 'checklist' };

/**
 * The profile of the book a complete order makes, accepted at `acceptedAt` (ms): the form's type, book language (with its script and
 * direction), page count, tier, reader level (the one chosen, else the type's default) and extras, the topic as typed, the box as ticked,
 * and the kind the topic check found. `checkForm` has passed, so every field is there.
 */
export function profileOf(form: FormState, check: TopicCheck, acceptedAt: number): Profile {
  const language = LANGS.find((l) => l.code === form.language);
  const pages = readPages(form.pages);
  const level = levelFor(form);
  if (!form.type || !form.tier || !language || pages === null || level === null) throw new Error('profileOf: the form is not complete');
  const extras = Object.fromEntries(Object.entries(EXTRAS).map(([name, extra]) => [name, form.extras.includes(extra)])) as Profile['extrasOrdered'];
  const kind = 'refused' in check && !check.refused ? check.kind : undefined;
  return {
    type: TYPES[form.type],
    language: { code: language.code, script: language.script, direction: language.dir },
    pagesOrdered: pages,
    tier: form.tier,
    readerLevel: level,
    extrasOrdered: extras,
    topic: form.topic,
    orderedAt: new Date(acceptedAt).toISOString(),
    sensitiveTick: form.sensitive,
    confirmedNotSensitive: false,
    topicCheckKinds: kind === undefined ? [] : [kind],
  };
}
