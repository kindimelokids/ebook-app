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

/** A Devanagari vowel sign (a matra): a letter's part, not a letter (`\p{M}`), counted as a Devanagari letter in a title (`Titles`). */
const VOWEL_SIGN = /^[\u093A\u093B\u093E-\u094C\u094E\u094F\u0955-\u0957\u0962\u0963]$/u;

/** A byline: what follows a dash at the end of a text (`“…” — राम`), the name of whoever is quoted, not Hindi written around the quote. */
const withoutByline = (text: string): string => text.replace(/(?:[—–]|\s-)\s*[^“”—–]*$/u, ' ');

const DEVANAGARI = /\p{Script=Devanagari}/u;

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

/** How a group's texts are read: as written text, as titles, or as titles whose texts may end in a byline (the back cover). */
type Reading = 'written' | 'titles' | 'bylines';

/**
 * The text of one text that counts, read as `reading` says. Two rules leave words out, and neither may leave English uncounted:
 * - Quotes are left out, but only from written text around them. As written text, when nothing but code is left outside the quotes,
 *   the whole text counts, quotes included: `“GETTING STARTED”` is counted as English, and `VLOOKUP: “खोजो और लाओ”`, `कहिए: “How are
 *   you?”`, a dialogue or a quoted English paragraph after a Hindi lead-in are judged by their Hindi (f12 AC22a). As a title, the whole
 *   text counts when no Devanagari word stands outside its quotes (on the back cover, none but a byline, `withoutByline`): a title may
 *   name the English a book teaches, `“Thank you” और “Welcome”` or `“What is your name?” पूछना` (f12 AC15, AC22a), but a title of
 *   nothing but quoted English (`“Excel Made Easy” “for Beginners”`, or a `“…” — राम` testimonial) is English. So one Hindi word beside
 *   a quoted English title (`“Excel Made Easy for Beginners” गाइड`) is accepted: it cannot be told from a heading that teaches.
 * - ALL-CAPS words are left out only when they are code (`withoutCodeWords`); ALL-CAPS English is never left out.
 * The two cannot be told apart by shape (`IF AND OR फ़ंक्शन` is code, `एक्सेल MADE EASY` is English, both one Hindi word and short
 * capitals), so the line is drawn by name. A text of nothing but code (a formula alone, `VLOOKUP` alone) counts for nothing here;
 * `languageProblem` counts function names and keys again when a whole group has nothing else (`namesCounted`).
 */
const counted = (text: string, reading: Reading): string => {
  const unquoted = withoutQuotes(text);
  const hindiOutside = DEVANAGARI.test(reading === 'bylines' ? withoutByline(unquoted) : unquoted);
  for (const basis of unquoted === text || (reading !== 'written' && !hindiOutside) ? [text] : [unquoted, text]) {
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

/** The letters of texts as `count` leaves them; in a title (`signs`) Devanagari vowel signs count as letters too. */
const lettersOf = (texts: string[], count: (text: string) => string, signs = false): string[] =>
  texts.flatMap((text) => [...count(text)].filter((c) => /^\p{L}$/u.test(c) || (signs && VOWEL_SIGN.test(c))));

/** A text of a worksheet or MCQs, and whether it stands where a whole line of code may go: a worksheet item or an MCQ option. */
export type Placed = { text: string; codeGoes: boolean };

/**
 * Titles, headings and cover texts: the book, chapter, section, step, case and part titles, and the back cover (`bylines`: its
 * paragraphs may end in the name of whoever is quoted). Each text is judged on its own, its vowel signs counted, and the group by how
 * many of its texts pass (`languageProblem`); a text counts whole only with no Devanagari word outside its quotes (`counted`).
 */
export type Titles = { titles: string[]; bylines?: boolean };

/** A group's texts: as written, titles (`Titles`), or, in a worksheet and MCQs, each with its place (`chapterGroups`). */
export type Group = string[] | Titles | { placed: Placed[] };

/** The letters of texts as the rules above count them; a group with none is counted again with its function names and keys. */
const writtenLetters = (written: string[]): string[] => {
  const found = lettersOf(written, (text) => counted(text, 'written'));
  return found.length > 0 ? found : lettersOf(written, namesCounted);
};

/** The letters of each title, vowel signs included; a group with none is counted again with its function names and keys. */
const titleLetters = ({ titles, bylines }: Titles): string[][] => {
  const reading: Reading = bylines ? 'bylines' : 'titles';
  const found = titles.map((text) => lettersOf([text], (t) => counted(t, reading), true));
  return found.some((letters) => letters.length > 0) ? found : titles.map((text) => lettersOf([text], namesCounted, true));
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
 * on either side. A group of titles (`Titles`) is judged otherwise: each title alone, its vowel signs counted as Devanagari letters,
 * and the group passes when at least half of its titles with letters pass, so one heading cannot fail the others (f12 AC15, AC22a).
 * Left out of the count, per text: “quoted” text (curly quotes only, each text alone, so an opener with no closer masks
 * nothing; a text with nothing but code outside its quotes counts whole, and so does a title with no Devanagari word outside its
 * quotes, `counted`), short Latin text in brackets after Devanagari, and code-like tokens (`=VLOOKUP(...)`, `#N/A`, a function name or key such as `IFERROR` or `CTRL`; ALL-CAPS English is counted). A group with no counted letters at all is counted again
 * with its function names and keys (`namesCounted`), so a title of only such names is judged as English. A group written in English is not allowed. Each group is judged alone, so English extras are not hidden by a Hindi body.
 * A Latin name kept bare in a Hindi title or heading (`JavaScript की मूल बातें`, `Ledger और Group`) is counted and can refuse
 * it: the prompt asks for each term in Devanagari with its English form in brackets (`माइक्रोसॉफ्ट एक्सेल (Microsoft Excel) की ...`), which
 * is accepted, and the re-ask names the Devanagari script. Such a title has as many Latin words as an English title with two Hindi words,
 * and its names are ordinary English words (Ledger, Group, Reports), so no count or list tells them apart: one re-ask is the cost.
 * A worksheet and MCQs are counted otherwise: only the code the model marked is left out, and every other letter counts
 * (`placedLetters`); their re-ask names the marking rule, which a model can follow, and not how the check reads the marks.
 */
export function languageProblem(profile: Profile, groups: Record<string, Group>): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  for (const [name, group] of Object.entries(groups)) {
    const marked = 'placed' in group;
    const short = (letters: string[]): boolean => letters.filter((c) => pattern.test(c)).length / letters.length < 0.5;
    let refused: boolean;
    if ('titles' in group) {
      const judged = titleLetters(group).filter((letters) => letters.length > 0);
      refused = judged.filter(short).length * 2 > judged.length;
    } else {
      const letters = marked ? placedLetters(group.placed) : writtenLetters(group);
      refused = letters.length > 0 && short(letters);
    }
    if (refused) {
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
  title: { titles: [chapter.title] },
  'section headings': { titles: chapter.sections.map((s: Json) => s.heading) },
  'running text': [chapter.intro, ...chapter.sections.flatMap((s: Json) => [...s.paragraphs, ...s.callouts.map((c: Json) => c.text)]), ...chapter.summary],
  ...extrasGroups(chapter.extras),
});

/**
 * A how-to chapter's texts: its title, its step titles, its list of what you need (on its own, so an English list is not outweighed by
 * the Hindi around it), its running text (what you will achieve, the steps' text, common mistakes, how to check it worked) and each
 * extra on its own. The figure descriptions are not book text and are not judged.
 */
export const howToGroups = (chapter: Json): Record<string, Group> => ({
  title: { titles: [chapter.title] },
  'step titles': { titles: chapter.steps.map((s: Json) => s.title) },
  'list of what you need': chapter.needs,
  'running text': [...chapter.achieve, ...chapter.steps.flatMap((s: Json) => s.text), ...chapter.mistakes, ...chapter.check],
  ...extrasGroups(chapter.extras),
});

/**
 * A step title that numbers itself ("1. ...", "2) ...", "3: ...", "4 - ...", "4- ...", "Step 5 ...", "चरण 6 ..."): the book numbers its steps,
 * so it would show twice. A title that starts with a quantity or a range is not numbered ("10-minute soak", "1.5 litres of water",
 * "3-way valve: open it", "5 - 10 minute rest", "1 – 2 minutes rest"), nor is a suspended hyphen ("2- to 3-hour cure", "1- or 2-coat
 * finish", "2- and 4-stroke engines"): a dash, a space, then "to", "or" or "and" and a number is a quantity; "1- To the left, turn the knob" is numbered.
 */
export const numberedStep = (title: string): boolean =>
  /^\s*(?:(?:step|चरण)\s*\p{Nd}+|\p{Nd}+\s*[.):](?!\p{Nd})|\p{Nd}+\s*[-–]\s+(?![\s\p{Nd}]|(?:to|or|and)\s+\p{Nd}))/iu.test(title);

/**
 * A case's texts: its title, and each of its seven parts on its own as `<slot> part` (a table's cells and a list's lines included), so
 * one part in English is not outweighed by the Hindi of the other six. `slots` names the parts in `parts`' order (`casePartsOf(set)`).
 */
export const caseGroups = (written: { title: string; parts: unknown[] }, slots: readonly string[]): Record<string, Group> => ({
  title: { titles: [written.title] },
  ...Object.fromEntries(slots.map((slot, i) => [`${slot} part`, prose(written.parts[i])])),
});

/**
 * The one case part that may hold a table: the Treatment row, printed as numbered lines with no header, a row a line, its second cell
 * (the dose) in bold (style-spec §Case page, row 4; layout's case template). A table anywhere else would print the same way, its second
 * cell bold as if a dose, so the general set's What to do is a list of steps.
 */
export const CASE_TABLE_PART = 'treatment';

/** A case table's columns, as the case prompt asks for them and a refusal says them again. */
export const CASE_TABLE_SHAPE = 'exactly three columns, in this order: the drug or measure, its dose, a short note';

/**
 * A case's tables, against the shape its page prints (`CASE_TABLE_PART`): a table only in the Treatment part, every block of every part
 * read, and of three columns, drug or measure, dose, short note. Its cells are not read: two doses under column names that tell them
 * apart are printed with those names (layout's case template, f1 round 1). The problem names the case and the part, for the writer to
 * ask again with; null when every table keeps the shape.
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
      if (columns.length !== 3) return `${where} has a table of ${columns.length} columns: a table here has ${CASE_TABLE_SHAPE}, one row a medicine or measure`;
    }
  }
  return null;
}

/** A case book's outline: its title, its chapter titles and its case titles. */
export const caseOutlineGroups = (outline: { title: string; chapters: { title: string; cases: { title: string }[] }[] }): Record<string, Titles> => ({
  title: { titles: [outline.title] },
  'chapter titles': { titles: outline.chapters.map((c) => c.title) },
  'case titles': { titles: outline.chapters.flatMap((c) => c.cases.map((x) => x.title)) },
});

/**
 * A case book chapter title's most characters, spaces included (Unicode code points, as written). The title is set in its chapter's
 * band at the top of every case page, in one line or in the long style's two; the band's box holds no third, and its overflow mark
 * names case 1 of the chapter, since `PartRef` has no chapter title (render's `band`). So the outline prompt asks for a title within
 * this and `caseChapterTitleProblem` refuses a longer one, where the title is written. Measured under real Typst 0.15.1
 * (test/render-case.test.ts, m3 AC1): English first overflows at 72 characters in capitals, 90 in long words; Hindi fits at 107 and more.
 */
export const CASE_CHAPTER_TITLE_MAX = 60;

/** The first chapter title over `CASE_CHAPTER_TITLE_MAX`, named with its length for the writer to ask again with; null when none is. */
export function caseChapterTitleProblem(outline: { chapters: { title: string }[] }): string | null {
  for (const { title } of outline.chapters) {
    const length = [...title].length;
    if (length > CASE_CHAPTER_TITLE_MAX) {
      return `the chapter title ${JSON.stringify(title)} has ${length} characters: a chapter title has at most ${CASE_CHAPTER_TITLE_MAX} characters, spaces included: shorten it`;
    }
  }
  return null;
}

/** A title as two titles are compared: case, outer white space and runs of white space do not make a title new. */
export const titleKey = (title: string): string => title.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

/** The outline's book title and its chapter titles. */
export const outlineGroups = (outline: { title: string; chapters: { title: string }[] }): Record<string, Titles> => ({
  title: { titles: [outline.title] },
  'chapter titles': { titles: outline.chapters.map((c) => c.title) },
});

/**
 * A sentence ends at a run of `.`, `!`, `?`, `…`, `।` or `॥` (and in a Devanagari book `|`, typed for the danda), with any closing quote or
 * bracket after it, before white space or the end of the text. So "Whoosh! The kite flew up, up, up!" is two, “Hoo! I can see your
 * kite,” said Owl. is two, an ellipsis ends one sentence, not three, and 2.5 ends none. Text after the last end counts as one more
 * sentence if it has a letter in it; a text with no letter is none.
 *
 * A lone full stop (not "!" or "?") after an abbreviation is told from a sentence end by the word before it:
 * - a title, in any case, always introduces a name and ends none: Mr, Mrs, Ms, Dr, Prof, Capt, Mt, डॉ ("Capt. Crab waved." is one);
 * - an ambiguous abbreviation (a single capital letter, St, Jr, Sr, or a dotted one such as a.m., p.m., U.S.) ends a sentence only when
 *   the next word is a capitalised sentence starter (a pronoun, an article, a question word: It, He, The ...), so "Meet Jr. He is
 *   small." and "Main St. He saw a dog." are two and two, while "St. Bernard barked.", "A. A. Milne smiled." and "at 7 a.m. the bus
 *   came." are one each. A name after it is no starter, and so is read as the name the abbreviation introduces. The letter "I" is
 *   the pronoun, so it ends a sentence ("It is I. Pip smiled.") unless the next word is another initial.
 * A name that follows an ambiguous abbreviation at a real sentence end ("the letter A. Pip ran.") is an undercount we accept.
 */
const SENTENCE_ENDS = { Latn: /[.!?\u2026\u0964\u0965]+[”’"')\]]*(?=\s|$)/gu, Deva: /[.!?\u2026\u0964\u0965|]+[”’"')\]]*(?=\s|$)/gu };
const WORD_BEFORE = /[\p{L}\p{M}]+(?:\.[\p{L}\p{M}]+)*$/u;
const WORD_AFTER = /^\s+(\p{Lu}[\p{L}\p{M}']*)(\.?)/u;
const TITLES = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'capt', 'mt', 'डॉ']);
const AMBIGUOUS = new Set(['st', 'jr', 'sr']);
const STARTERS = new Set([
  'a', 'an', 'the', 'it', 'its', 'he', 'she', 'they', 'we', 'i', 'you', 'this', 'that', 'these', 'those', 'there', 'then', 'his', 'her', 'their',
  'our', 'my', 'your', 'who', 'what', 'where', 'when', 'why', 'how', 'and', 'but', 'so', 'now', 'look', 'oh', 'is', 'are', 'was', 'do', 'did',
  'can', 'will', 'let', 'come', 'go', 'yes', 'no', 'not', 'one', 'soon', 'just', 'here', 'if', 'as', 'in', 'on', 'at', 'up', 'down', 'with',
  'after', 'before', 'all', 'every', 'each', 'some',
]);

/** Whether the full stop that ends `before` (the text up to it) is an abbreviation's, so it ends no sentence; `after` is the text past it. */
const abbreviationStop = (before: string, after: string): boolean => {
  const word = WORD_BEFORE.exec(before)?.[0];
  if (!word) return false;
  const key = word.toLowerCase();
  if (TITLES.has(key)) return true;
  const initial = /^\p{Lu}$/u.test(word);
  if (!initial && !AMBIGUOUS.has(key) && !word.includes('.')) return false;
  const next = WORD_AFTER.exec(after);
  if (!next) return true;
  const nextInitial = next[2] === '.' && /^\p{Lu}$/u.test(next[1]);
  if (nextInitial) return true;
  if (word === 'I') return false;
  return !STARTERS.has(next[1].toLowerCase());
};

export const sentencesIn = (text: string, script: string): number => {
  const pieces: string[] = [];
  let from = 0;
  for (const end of text.matchAll(script === 'Deva' ? SENTENCE_ENDS.Deva : SENTENCE_ENDS.Latn)) {
    if (end[0] === '.' && abbreviationStop(text.slice(0, end.index), text.slice(end.index + 1))) continue;
    pieces.push(text.slice(from, end.index));
    from = end.index + end[0].length;
  }
  pieces.push(text.slice(from));
  return pieces.filter((piece) => LETTER.test(piece)).length;
};

/** A picture book's outline: its title and its part titles. */
export const pictureOutlineGroups = (outline: { title: string; parts: { title: string }[] }): Record<string, Titles> => ({
  title: { titles: [outline.title] },
  'part titles': { titles: outline.parts.map((p) => p.title) },
});

/** A story part's texts, each page on its own ("page 1", ...): a page in another language is not hidden by the pages around it. */
export const storyGroups = (pages: { text: string }[]): Record<string, string[]> => Object.fromEntries(pages.map((p, i) => [`page ${i + 1}`, [p.text]]));
