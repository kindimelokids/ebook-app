import type { Profile } from '../book-model/index.ts';
import { CODE_WORDS, PROGRAM_VALUES, PROGRAM_WORDS } from './code-words.ts';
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

/**
 * Three prose words in a row, with only white space between them: what is written inside the brackets is prose, not arguments.
 * Words that `passOver` names neither count nor break the run: in a line of code they are its keywords, so `for item in items` is
 * two words (`item items`), and `if you are not sure` still three (`you are sure`).
 */
const holdsProse = (call: string, passOver: (word: string) => boolean = () => false): boolean => {
  const parts = call.split(/([A-Za-z]+)/u); // separator, word, separator, word, ...
  let run = 0;
  for (let i = 1; i < parts.length; i += 2) {
    if (!/^\s+$/u.test(parts[i - 1])) run = 0;
    if (passOver(parts[i])) continue;
    run = isProseWord(parts[i]) ? run + 1 : 0;
    if (run >= 3) return true;
  }
  return false;
};

/** A function call in a formula, from `=` to its closing bracket, is left out; one that holds prose keeps the prose counted. */
const withoutFormulas = (text: string): string =>
  text.replace(/=[A-Za-z][\w.]*\((?:[^()]|\([^()]*\))*\)|=\S+/gu, (found) =>
    found.includes('(') && found.endsWith(')') && holdsProse(found.slice(found.indexOf('('))) ? found.replace(/^=[A-Za-z][\w.]*/u, ' ') : ' ',
  );

/** A string literal in a line of code, in straight quotes, not an apostrophe inside a word (`'float'`, `"number"`, not `don't`). */
const STRING_LITERAL = /(?<![\p{L}\p{N}])(["'])([^"'\n]*)\1/gu;

/**
 * The marks of a line of program code: a call or an index (`print(`, `len()`, `nums[`), a name after a dot (`nums.push`,
 * `".length`), a name with an underscore (`my_list`), `=` `;` `{` `}`, an operator between two operands (`x + 2`, `i < 3`, `10 // 3`),
 * and a tag such as `<class 'float'>`. A string literal alone is not a mark: `"Getting Started"` is English in straight quotes.
 */
const CODE_MARK =
  /[A-Za-z_$][\w$]*[([]|[\w$)\]"'][.][A-Za-z_$]|[A-Za-z0-9]_\w|(?<![\w])_\w|[=;{}]|[\w)\]"']\s*(?:\*\*|\/\/|&&|\|\||[+*/%<>]|\s-\s)\s*[\w(["']|<[A-Za-z]\w*[^<>]*>/u;

/**
 * A stretch of text with no Devanagari in it is a line of program code when it has a mark of code (`CODE_MARK`) and holds no prose:
 * no three prose words in a row inside a string literal, and none outside one, keywords passed over. So `for i in range(3): print(i)` and
 * `my_list = [1, 2, 3]` are code, and `answer = Write the output of this program` or `print("Explain what this loop does")` are English.
 */
const isProgramCode = (stretch: string): boolean => {
  if (!CODE_MARK.test(stretch)) return false;
  const literals = [...stretch.matchAll(STRING_LITERAL)].map((m) => m[2]);
  return !literals.some((literal) => holdsProse(literal)) && !holdsProse(stretch.replace(STRING_LITERAL, ' '), (word) => PROGRAM_WORDS.has(word));
};

/**
 * Program code is left out of the count, stretch by stretch between Devanagari words, so Hindi around a line of code still counts and
 * Hindi inside a string literal too (`print("नमस्ते" * 2)` leaves नमस्ते). A text that is only a value a program writes as a word
 * (`None`, `undefined`, `"number"`) is code as well.
 */
const withoutProgramCode = (text: string): string =>
  PROGRAM_VALUES.has(text.trim())
    ? ' '
    : text
        .split(/(\p{Script=Devanagari}+)/u)
        .map((part, i) => (i % 2 === 0 && isProgramCode(part) ? ' ' : part))
        .join('');

/**
 * What is left out of the count as not Hindi, apart from ALL-CAPS words: Latin text in round brackets right after Devanagari, at most
 * 60 characters ("सापेक्ष संदर्भ (Relative Reference)"), a formula from `=` to the end of its call or word, a `#N/A`-style error, and
 * program code (`withoutProgramCode`).
 */
const withoutCode = (text: string): string =>
  withoutProgramCode(
    withoutFormulas(text.replace(/(?<=\p{Script=Devanagari}\s*)\([^()\p{Script=Devanagari}]{0,58}\)/gu, ' ')).replace(/#[A-Z0-9/!?]+/gu, ' '),
  );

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
 * A text with only code by its form left out (a formula, `#N/A`, `A1`, `STDEV.S`, `SUM(`, program code): function names and keys are counted.
 * Used for a group with no counted letters at all, whose function names and keys stand beside no Hindi: `SORT AND FILTER` and
 * `HOME` alone, or chapter titles that are all such names, read as English. A function name beside Hindi in its group, such as
 * an MCQ option `VLOOKUP` under a Hindi question, is still left out by `counted`.
 */
const namesCounted = (text: string): string => withoutCodeShapes(withoutCode(text));

const lettersOf = (texts: string[], count: (text: string) => string): string[] =>
  texts.flatMap((text) => [...count(text)].filter((c) => /^\p{L}$/u.test(c)));

/**
 * A Devanagari book must be written in Devanagari: each group of texts (`groups` name them: "title", "extras.mcqs", ...)
 * is at least half Devanagari letters, out of all its letters. Only letters count: vowel signs, virama, anusvara and digits do not,
 * on either side. Left out of the count, per text: “quoted” text (curly quotes only, each text alone, so an opener with no closer masks
 * nothing; a text with nothing but code outside its quotes counts whole), short Latin text in brackets after Devanagari, code-like tokens
 * (`=VLOOKUP(...)`, `#N/A`, a function name or key such as `IFERROR` or `CTRL`; ALL-CAPS English is counted), and program code
 * (`print(len("पायथन"))`, `my_list = [1, 2, 3]`; English in it is counted). A group with no counted letters at all is counted again
 * with its function names and keys (`namesCounted`), so a title of only such names is judged as English. A group written in English is not allowed. Each group is judged alone, so English extras are not hidden by a Hindi body.
 */
export function languageProblem(profile: Profile, groups: Record<string, string[]>): string | null {
  const pattern = SCRIPT_PATTERNS[profile.language.script];
  if (!pattern) return null;
  for (const [name, texts] of Object.entries(groups)) {
    const found = lettersOf(texts, counted);
    const letters = found.length > 0 ? found : lettersOf(texts, namesCounted);
    const inScript = letters.filter((c) => pattern.test(c)).length;
    if (letters.length > 0 && inScript / letters.length < 0.5) {
      return `the ${name} is not in ${languageName(profile)}: write all of it in the ${SCRIPT_NAMES[profile.language.script]} script`;
    }
  }
  return null;
}

type Json = Record<string, any>;

/** A chapter's texts in the groups `languageProblem` judges: its title, its section headings, its running text and each extra on its own. */
export const chapterGroups = (chapter: Json): Record<string, string[]> => ({
  title: [chapter.title],
  'section headings': chapter.sections.map((s: Json) => s.heading),
  'running text': [chapter.intro, ...chapter.sections.flatMap((s: Json) => [...s.paragraphs, ...s.callouts.map((c: Json) => c.text)]), ...chapter.summary],
  ...Object.fromEntries(Object.entries(chapter.extras).map(([name, extra]) => [`extras.${name}`, prose(extra)])),
});

/** The outline's book title and its chapter titles. */
export const outlineGroups = (outline: { title: string; chapters: { title: string }[] }): Record<string, string[]> => ({
  title: [outline.title],
  'chapter titles': outline.chapters.map((c) => c.title),
});
