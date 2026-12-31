import type { Profile } from '../book-model/index.ts';
import { CODE_WORDS } from './code-words.ts';
import { markingRule, withoutMarked } from './marked-code.ts';
import { languageName } from './prompts/shared.ts';

/** How far from a target word count a part may be and still count as met, as a share of the target. */
export const LENGTH_TOLERANCE = 0.2;

/**
 * Every text in a value, in order. A `kind` is not text: in what the writer makes it is the name of a callout (`tip`, `key-point`) or of
 * a worksheet item (`write`, `choose`, `table`, `draw`), a value from the schema's list.
 */
export function prose(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(prose);
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, v]) => (key === 'kind' ? [] : prose(v)));
  return [];
}

/** The words of a part, counted in code: every text in it, split on white space. */
export const countWords = (part: unknown): number => prose(part).reduce((n, text) => n + text.split(/\s+/).filter(Boolean).length, 0);

/** The scripts a book's language can be checked by; a script not here is not checked (the other seven languages come with feature 12). */
const SCRIPT_PATTERNS: Record<string, RegExp> = { Deva: /^\p{Script=Devanagari}$/u };
const SCRIPT_NAMES: Record<string, string> = { Deva: 'Devanagari' };

const LETTER = /\p{L}/u;

/** Text between “ ” is a quotation. A quote is masked within its own text; an opener with no closer in that text masks nothing. */
const withoutQuotes = (text: string): string => text.replace(/“[^”]*”/gu, ' ');

/** A word of prose: two letters or more, and not one letter said again and again as a date or time format code is (`dd`, `mmm`, `yyyy`, `hh`). */
const isProseWord = (word: string): boolean => word.length >= 2 && !/^(.)\1+$/iu.test(word);

/** Three prose words in a row, with only white space between them: what is written inside the brackets is prose, not arguments. */
const holdsProse = (call: string): boolean => {
  const parts = call.split(/([A-Za-z]+)/u); // separator, word, separator, word, ...
  let run = 0;
  for (let i = 1; i < parts.length; i += 2) {
    run = isProseWord(parts[i]) ? (run > 0 && /^\s+$/u.test(parts[i - 1]) ? run + 1 : 1) : 0;
    if (run >= 3) return true;
  }
  return false;
};

/** A function call in a formula, from `=` to its closing bracket, is left out; one that holds prose keeps the prose counted. */
const withoutFormulas = (text: string): string =>
  text.replace(/=[A-Za-z][\w.]*\((?:[^()]|\([^()]*\))*\)|=\S+/gu, (found) =>
    found.includes('(') && found.endsWith(')') && holdsProse(found.slice(found.indexOf('('))) ? found.replace(/^=[A-Za-z][\w.]*/u, ' ') : ' ',
  );

/**
 * What is left out of the count as not Hindi, apart from ALL-CAPS words: Latin text in round brackets right after Devanagari, at most
 * 60 characters ("सापेक्ष संदर्भ (Relative Reference)"), a formula from `=` to the end of its call or word, and a `#N/A`-style error.
 */
const withoutCode = (text: string): string =>
  withoutFormulas(text.replace(/(?<=\p{Script=Devanagari}\s*)\([^()\p{Script=Devanagari}]{0,58}\)/gu, ' ')).replace(/#[A-Z0-9/!?]+/gu, ' ');

/** ALL-CAPS words of two characters or more that are code by their shape, or that `named` says are code, are left out. */
const withoutAllCaps = (text: string, named: (word: string) => boolean): string =>
  text.replace(/\b[A-Z][A-Z0-9_.]+\b/gu, (word, at: number) => (named(word) || /[0-9_.]/u.test(word) || text[at + word.length] === '(' ? ' ' : word));

/**
 * An ALL-CAPS word of two characters or more is left out when it is code: a function name or a key (`VLOOKUP`, `IF AND OR`,
 * `CTRL SHIFT ENTER`, from `CODE_WORDS`), or code by its shape: a digit, a dot or an underscore in it (`A1`, `F4`, `STDEV.S`), or a
 * bracket right after it (`SUM(`). Any other ALL-CAPS word is English in capitals and is counted, wherever it stands and whatever
 * stands between it and the next one (`अध्याय 1: GETTING STARTED`, `एक्सेल: A TO Z GUIDE`, `एक्सेल MADE EASY`).
 */
const withoutCodeWords = (text: string): string => withoutAllCaps(text, (word) => CODE_WORDS.has(word));

/** Only the ALL-CAPS words that are code by their shape are left out (`A1`, `STDEV.S`, `SUM(`); function names and keys stay. */
const withoutCodeShapes = (text: string): string => withoutAllCaps(text, () => false);

const hasLetter = (text: string): boolean => LETTER.test(text);

/**
 * The text of one text that counts. Two rules leave words out, and neither may leave English uncounted:
 * - Quotes are left out, but only from written text around them: when nothing but code is left outside the quotes, the whole text
 *   counts, quotes included. So `“GETTING STARTED”` is counted as English, and `VLOOKUP: “खोजो और लाओ”` is judged by its Hindi.
 * - ALL-CAPS words are left out only when they are code (`withoutCodeWords`); ALL-CAPS English is never left out.
 * The two cannot be told apart by shape (`IF AND OR फ़ंक्शन` is code, `एक्सेल MADE EASY` is English, both one Hindi word and short
 * capitals), so the line is drawn by name. A text of nothing but code (a formula alone, `VLOOKUP` alone) counts for nothing here;
 * `languageProblem` counts function names and keys again when a whole group has nothing else (`namesCounted`).
 */
const counted = (text: string): string => {
  const unquoted = withoutQuotes(text);
  for (const basis of unquoted === text ? [text] : [unquoted, text]) {
    const written = withoutCodeWords(withoutCode(basis));
    if (hasLetter(written)) return written;
  }
  return '';
};

/**
 * A text with only code by its form left out (a formula, `#N/A`, `A1`, `STDEV.S`, `SUM(`): function names and keys are counted.
 * Used for a group with no counted letters at all, whose function names and keys stand beside no Hindi: `SORT AND FILTER` and
 * `HOME` alone, or chapter titles that are all such names, read as English. A function name beside Hindi in its group, such as
 * an MCQ option `VLOOKUP` under a Hindi question, is still left out by `counted`.
 */
const namesCounted = (text: string): string => withoutCodeShapes(withoutCode(text));

const lettersOf = (texts: string[], count: (text: string) => string): string[] =>
  texts.flatMap((text) => [...count(text)].filter((c) => /^\p{L}$/u.test(c)));

/** A text of a worksheet or MCQs, and whether it stands where a whole line of code may go: a worksheet item or an MCQ option. */
export type Placed = { text: string; codeGoes: boolean };

/** A group's texts: as written, or, in a worksheet and MCQs, each with its place (`chapterGroups`). */
export type Group = string[] | { placed: Placed[] };

/** The letters of texts as the rules above count them; a group with none is counted again with its function names and keys. */
const writtenLetters = (written: string[]): string[] => {
  const found = lettersOf(written, counted);
  return found.length > 0 ? found : lettersOf(written, namesCounted);
};

/**
 * The letters of a worksheet or MCQs: every letter outside the marked code, as written, with no other rule (`marked-code.ts`). A text
 * wholly marked counts whole where prose goes, a title, instructions, a question or an explanation, and so does a group with nothing
 * outside its marks: marked English there is still English.
 */
const placedLetters = (placed: Placed[]): string[] => {
  const asWritten = (text: string): string => text;
  const outside = placed.map(({ text, codeGoes }) => {
    const left = withoutMarked(text);
    return codeGoes || hasLetter(left) ? left : text;
  });
  const found = lettersOf(outside, asWritten);
  return found.length > 0 ? found : lettersOf(placed.map(({ text }) => text), asWritten);
};

/**
 * A Devanagari book must be written in Devanagari: each group of texts (`groups` name them: "title", "extras.mcqs", ...)
 * is at least half Devanagari letters, out of all its letters. Only letters count: vowel signs, virama, anusvara and digits do not,
 * on either side. Left out of the count, per text: “quoted” text (curly quotes only, each text alone, so an opener with no closer masks
 * nothing; a text with nothing but code outside its quotes counts whole), short Latin text in brackets after Devanagari, and code-like tokens
 * (`=VLOOKUP(...)`, `#N/A`, a function name or key such as `IFERROR` or `CTRL`; ALL-CAPS English is counted). A group with no counted letters at all is counted again
 * with its function names and keys (`namesCounted`), so a title of only such names is judged as English. A group written in English is not allowed. Each group is judged alone, so English extras are not hidden by a Hindi body.
 * A worksheet and MCQs are counted otherwise: only the code the model marked is left out, and every other letter counts
 * (`placedLetters`); their re-ask names the marking rule, which a model can follow, and not how the check reads the marks.
 */
export function languageProblem(profile: Profile, groups: Record<string, Group>): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  for (const [name, group] of Object.entries(groups)) {
    const marked = !Array.isArray(group);
    const letters = marked ? placedLetters(group.placed) : writtenLetters(group);
    const inScript = letters.filter((c) => pattern.test(c)).length;
    if (letters.length > 0 && inScript / letters.length < 0.5) {
      const language = languageName(profile);
      const rule = marked ? markingRule(language) : `write all of it in the ${SCRIPT_NAMES[profile.language.script]} script`;
      return `the ${name} is not in ${language}: ${rule}`;
    }
  }
  return null;
}

type Json = Record<string, any>;

const prosePlaced = (value: unknown): Placed[] => prose(value).map((text) => ({ text, codeGoes: false }));
const codePlaced = (value: unknown): Placed[] => prose(value).map((text) => ({ text, codeGoes: true }));

/** The extras whose code the model marks, each text with its place: a worksheet's items and an MCQ's options are where code goes. */
const PLACED: Record<string, (extra: Json) => Placed[]> = {
  worksheet: (worksheet) => [...prosePlaced([worksheet.title, worksheet.instructions]), ...codePlaced(worksheet.items)],
  mcqs: (mcqs) => mcqs.flatMap((mcq: Json) => [...prosePlaced(mcq.question), ...codePlaced(mcq.options), ...prosePlaced(mcq.explanation)]),
};

/** Each extra on its own, as `extras.<name>`: a worksheet and MCQs with their texts' places, the others as written. */
export const extrasGroups = (extras: Json): Record<string, Group> =>
  Object.fromEntries(Object.entries(extras).map(([name, extra]) => [`extras.${name}`, PLACED[name] ? { placed: PLACED[name](extra as Json) } : prose(extra)]));

/** A chapter's texts in the groups `languageProblem` judges: its title, its section headings, its running text and each extra on its own. */
export const chapterGroups = (chapter: Json): Record<string, Group> => ({
  title: [chapter.title],
  'section headings': chapter.sections.map((s: Json) => s.heading),
  'running text': [chapter.intro, ...chapter.sections.flatMap((s: Json) => [...s.paragraphs, ...s.callouts.map((c: Json) => c.text)]), ...chapter.summary],
  ...extrasGroups(chapter.extras),
});

/**
 * A how-to chapter's texts: its title, its step titles, its list of what you need (on its own, so an English list is not outweighed by
 * the Hindi around it), its running text (what you will achieve, the steps' text, common mistakes, how to check it worked) and each
 * extra on its own. The figure descriptions are not book text and are not judged.
 */
export const howToGroups = (chapter: Json): Record<string, Group> => ({
  title: [chapter.title],
  'step titles': chapter.steps.map((s: Json) => s.title),
  'list of what you need': chapter.needs,
  'running text': [...chapter.achieve, ...chapter.steps.flatMap((s: Json) => s.text), ...chapter.mistakes, ...chapter.check],
  ...extrasGroups(chapter.extras),
});

/**
 * A step title that numbers itself ("1. ...", "2) ...", "3: ...", "4 - ...", "4- ...", "Step 5 ...", "चरण 6 ..."): the book numbers its steps,
 * so it would show twice. A title that starts with a quantity or a range is not numbered ("10-minute soak", "1.5 litres of water",
 * "3-way valve: open it", "5 - 10 minute rest", "1 – 2 minutes rest").
 */
export const numberedStep = (title: string): boolean =>
  /^\s*(?:(?:step|चरण)\s*\p{Nd}+|\p{Nd}+\s*[.):](?!\p{Nd})|\p{Nd}+\s*[-–]\s+(?![\s\p{Nd}]))/iu.test(title);

/**
 * A case's texts: its title, and each of its seven parts on its own as `<slot> part` (a table's cells and a list's lines included), so
 * one part in English is not outweighed by the Hindi of the other six. `slots` names the parts in `parts`' order (`casePartsOf(set)`).
 */
export const caseGroups = (written: { title: string; parts: unknown[] }, slots: readonly string[]): Record<string, string[]> => ({
  title: [written.title],
  ...Object.fromEntries(slots.map((slot, i) => [`${slot} part`, prose(written.parts[i])])),
});

/**
 * The one case part that may hold a table: the Treatment row, printed as numbered lines with no header, a row a line, its second cell
 * (the dose) in bold (style-spec §Case page, row 4; layout's case template). A table anywhere else would print the same way and lose its
 * column names, so the general set's What to do is a list of steps.
 */
export const CASE_TABLE_PART = 'treatment';

/** A case table's columns, as the case prompt asks for them and a refusal says them again. */
export const CASE_TABLE_SHAPE = 'exactly three columns, in this order: the drug or measure, its dose, a short note';

/** A column name that says it holds a dose: "Dose", "Adult dose", "Dosage", "खुराक" (with or without its nukta), "मात्रा". */
const DOSE_NAME = /\bdos(?:e|es|age)\b|\u0916\u093C?\u0941\u0930\u093E\u0915|\u0959\u0941\u0930\u093E\u0915|\u092E\u093E\u0924\u094D\u0930\u093E/iu;

/**
 * A text that starts with an amount of a medicine: a number or a range, then a unit of dose ("120 mg every 6 hours", "1 mg/kg once a day",
 * "1 से 2 कश"). A note that starts so is a second dose. A note that only names an amount later ("fever and pain; most 4 g in a day") is a note.
 */
const STARTS_WITH_DOSE =
  /^\s*(?:up to\s+|about\s+)?\p{Nd}+(?:[.,]\p{Nd}+)?(?:\s*(?:to|-|–|से)\s*\p{Nd}+(?:[.,]\p{Nd}+)?)?\s*(?:mg|mcg|µg|μg|g|ml|IU|units?|puffs?|sprays?|drops?|tablets?|capsules?|teaspoons?|मि\.?\s?ग्रा\.?|मिलीग्राम|ग्राम|मि\.?\s?ली\.?|मिली(?:लीटर)?|कश|गोली|गोलियाँ|बूँद(?:ें)?)(?![\p{L}\p{M}])/iu;

/**
 * A case's tables, against the shape its page prints (`CASE_TABLE_PART`): a table only in the Treatment part, of three columns, drug or
 * measure, dose, short note, with one dose a row. Two columns hold doses when two column names say "dose" or a row's note starts with
 * an amount. The problem names the case and the part, for the writer to ask again with; null when every table keeps the shape.
 */
export function caseTableProblem(written: { title: string; parts: unknown[] }, slots: readonly string[]): string | null {
  const tablesGo = slots.includes(CASE_TABLE_PART);
  for (const [i, slot] of slots.entries()) {
    const blocks: Json[] = Array.isArray(written.parts[i]) ? (written.parts[i] as Json[]) : [];
    for (const table of blocks.filter((b) => b?.kind === 'table')) {
      const where = `the ${slot} part of the case ${JSON.stringify(written.title)}`;
      if (slot !== CASE_TABLE_PART) {
        return `${where} has a table: ${tablesGo ? `only the ${CASE_TABLE_PART} part may hold one; write this part as paragraphs or a list` : 'write this part as paragraphs or a list, with no table'}`;
      }
      const columns: unknown[] = Array.isArray(table.columns) ? table.columns : [];
      if (columns.length !== 3) return `${where} has a table of ${columns.length} columns: a table here has ${CASE_TABLE_SHAPE}, because its column names are not printed`;
      const rows: unknown[][] = Array.isArray(table.rows) ? table.rows : [];
      if (columns.filter((c) => DOSE_NAME.test(String(c))).length > 1 || rows.some((row) => STARTS_WITH_DOSE.test(String(row?.[2] ?? '')))) {
        return `${where} has a table with doses in two columns: give each dose a row of its own, its first cell saying whom it is for ("Paracetamol, child"), and keep the third column a short note; the column names are not printed, so no cell may depend on one`;
      }
    }
  }
  return null;
}

/** A case book's outline: its title, its chapter titles and its case titles. */
export const caseOutlineGroups = (outline: { title: string; chapters: { title: string; cases: { title: string }[] }[] }): Record<string, string[]> => ({
  title: [outline.title],
  'chapter titles': outline.chapters.map((c) => c.title),
  'case titles': outline.chapters.flatMap((c) => c.cases.map((x) => x.title)),
});

/** A title as two titles are compared: case, outer white space and runs of white space do not make a title new. */
export const titleKey = (title: string): string => title.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

/** The outline's book title and its chapter titles. */
export const outlineGroups = (outline: { title: string; chapters: { title: string }[] }): Record<string, string[]> => ({
  title: [outline.title],
  'chapter titles': outline.chapters.map((c) => c.title),
});

/**
 * A sentence ends at a run of `.`, `!`, `?`, `…`, `।` or `॥` (and in a Devanagari book `|`, typed for the danda), with any closing quote or
 * bracket after it, before white space or the end of the text. So "Whoosh! The kite flew up, up, up!" is two, “Hoo! I can see your
 * kite,” said Owl. is two, an ellipsis ends one sentence, not three, and 2.5 ends none. A lone full stop after an honorific (Mr., Mrs.,
 * Ms., Dr., St., Prof., Jr., Sr.) or an initial (A.) ends none: "Mr. Fox found a kite." is one. Text after the last end counts as one
 * more sentence if it has a letter in it; a text with no letter is none.
 */
const SENTENCE_ENDS = { Latn: /[.!?\u2026\u0964\u0965]+[”’"')\]]*(?=\s|$)/gu, Deva: /[.!?\u2026\u0964\u0965|]+[”’"')\]]*(?=\s|$)/gu };
const ABBREVIATION = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Dr|St|Prof|Jr|Sr|\p{Lu})$/u;

export const sentencesIn = (text: string, script: string): number => {
  const pieces: string[] = [];
  let from = 0;
  for (const end of text.matchAll(script === 'Deva' ? SENTENCE_ENDS.Deva : SENTENCE_ENDS.Latn)) {
    const before = text.slice(0, end.index);
    if (end[0] === '.' && ABBREVIATION.test(before)) continue;
    pieces.push(text.slice(from, end.index));
    from = end.index + end[0].length;
  }
  pieces.push(text.slice(from));
  return pieces.filter((piece) => LETTER.test(piece)).length;
};

/** A picture book's outline: its title and its part titles. */
export const pictureOutlineGroups = (outline: { title: string; parts: { title: string }[] }): Record<string, string[]> => ({
  title: [outline.title],
  'part titles': outline.parts.map((p) => p.title),
});

/** A story part's texts, each page on its own ("page 1", ...): a page in another language is not hidden by the pages around it. */
export const storyGroups = (pages: { text: string }[]): Record<string, string[]> => Object.fromEntries(pages.map((p, i) => [`page ${i + 1}`, [p.text]]));
