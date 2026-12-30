/**
 * Program code (Python, JavaScript) in a worksheet or MCQs, left out of the language count: code cannot be written in Devanagari.
 * `languageProblem` uses it for those two groups only; titles, headings and running text count every word as written.
 * Only code with a strong mark is left out, token by token, and every other word of the text is counted, keywords included:
 * `Both print() and len()` counts `Both and`, `x = 5 is an assignment.` counts `is an assignment`.
 */

/**
 * Keywords, built-in type names and values of Python and JavaScript. A text that is only one of these is code: an MCQ option
 * `def`, `float`, `tuple`, `break`, `const`, `undefined`, `"number"`. Beside other words they are counted like any word.
 */
const PROGRAM_NAMES: ReadonlySet<string> = new Set(
  [
    // Python keywords and values
    'False None True and as assert async await break class continue def del elif else except finally for from global if import in is',
    'lambda nonlocal not or pass raise return try while with yield',
    // Python built-in types and errors
    'int float str bool list tuple dict set frozenset bytes complex range object Error Exception TypeError ValueError',
    // JavaScript keywords and values
    'case catch const debugger default delete do export extends function instanceof let new static super switch this throw typeof var void',
    'true false null undefined NaN Infinity',
    // JavaScript types, as `typeof` names them and as written
    'number string boolean symbol bigint array Array Object String Number Boolean',
  ].flatMap((line) => line.split(' ')),
);

const NAME = '[A-Za-z_$][\\w$]*';
const DOTTED = `${NAME}(?:\\.${NAME})*`;

/** A Python statement alone: `import math`, `import os as system`, `from math import sqrt`, `return result`, `del x`. */
const STATEMENT = new RegExp(
  `^(?:import ${DOTTED}(?: as ${NAME})?(?:, ${DOTTED})*|from ${DOTTED} import (?:\\*|${NAME}(?:, ${NAME})*)|(?:return|del|raise|yield) ${DOTTED})$`,
  'u',
);

/** A string literal; its text is kept and counted, Hindi or English. */
const LITERAL = /(["'`])((?:(?!\1)[^\n])*)\1/gu;

/** The string literals in a piece of code, each kept in quotes, so an outer call or assignment keeps them too. */
const literalsIn = (code: string): string => [...code.matchAll(LITERAL)].map((m) => ` "${m[2]}" `).join('') || ' ';

/** Three words in a row with only white space between them, outside string literals: what is in the brackets is prose, not code. */
const holdsProse = (code: string): boolean => /[A-Za-z]{2,}\s+[A-Za-z]{2,}\s+[A-Za-z]{2,}/u.test(code.replace(LITERAL, ' '));

/** A call with no space before its bracket (`print(x)`, `nums.push(4)`, `len()`), innermost first, or a `{ … }` block. */
const CALL = new RegExp(`(?<![\\w$.])${DOTTED}\\(([^()]*)\\)|\\{([^{}]*)\\}`, 'gu');

const OPERAND = `-?\\d+(?:\\.\\d+)?|"[^"\\n]*"|'[^'\\n]*'|\\[[^\\]]*\\]|\\([^()]*\\)|${DOTTED}`;
const OPERATOR = '\\*\\*|\\/\\/|===|!==|==|!=|<=|>=|&&|\\|\\||[-+*/%<>]';

/** An assignment, with `let`, `const` or `var` before it and one value after it: `x = 5`, `my_list = [1, 2, 3]`, `count += 1`. */
const ASSIGNMENT = new RegExp(
  `(?<![\\w$.])(?:(?:let|const|var)\\s+)?${DOTTED}(?:\\[[^\\]]*\\])*\\s*(?:\\*\\*|\\/\\/|[-+*/%])?=(?![=>])\\s*(?:(?:${OPERAND})(?:\\s*(?:${OPERATOR})\\s*(?:${OPERAND}))*)?`,
  'gu',
);

/** Python's name for a type, as `type()` prints it: `<class 'float'>`. */
const CLASS_NAME = /<class '[\w.]+'>/gu;

/**
 * Python's head of a block, at the start of a line: a keyword, its body, and its colon (`else:`, `while True:`, `for item in items:`,
 * `if x > 5:`). What follows the colon on the same line is judged on its own. Whether the head is code is `isCodeHeader`'s to say.
 */
const HEADER = /^\s*(if|elif|else|for|while|try|except|finally|with|def|class)\b([^:\n]*):(?=\s|$)/u;

/** English words that a Python name in a head never is: `for each number in the list` is English, not a loop. */
const FUNCTION_WORDS: ReadonlySet<string> = new Set(
  'the an each every all any some this that these those you your it its we our they'.split(' '),
);

/**
 * Whether a head's body holds an English function word (`the`, `each`, `you`, ...; any case). `a` counts too when a word follows it
 * (`a number`, `a friend`), but not as a name beside an operator or a keyword (`if a > b`, `if a and b`).
 */
const holdsFunctionWord = (body: string): boolean => {
  const words = body.match(/[A-Za-z_]\w*|[^\sA-Za-z_]+/gu) ?? [];
  return words.some(
    (word, i) =>
      FUNCTION_WORDS.has(word.toLowerCase()) ||
      (word.toLowerCase() === 'a' && /^[A-Za-z]{2,}$/u.test(words[i + 1] ?? '') && !['and', 'or', 'in', 'is', 'not'].includes(words[i + 1])),
  );
};

/**
 * A strong mark of code in a head's body: a comparison or `%` (`>`, `<`, `==`, `!=`), an arithmetic operator between spaces or
 * beside a digit (`n + 1`, `n-1`, not `well-known` or `and/or`), a call or an index (`range(`, `items[`), `_`, a dotted name, a
 * CamelCase name (`ValueError`), or `True`, `False`, `None`. A digit alone is not a mark: `if marks are more than 33` is English.
 */
const STRONG_MARK =
  /[<>=!%]|\s[-+*/]\s|[\w)][-+*/]\d|\d[-+*/][\w(]|[\w)][+*][\w(]|[A-Za-z_]\w*[([]|_|[A-Za-z]\.[A-Za-z]|\b[A-Z][a-z0-9]*[A-Z]\w*|\b(?:True|False|None)\b/u;

/** A Python name in a shape: one token, and not a keyword (`for students in class` is English: `class` cannot be a name). */
const IDENT = '(?!(?:and|as|class|def|del|elif|else|except|for|from|if|import|in|is|not|or|pass|return|try|while|with)\\b)[A-Za-z_]\\w*';

/** Python's own exception names: `except ValueError`, `except Exception`, `except KeyboardInterrupt`. */
const EXCEPTION = '(?:[A-Z]\\w*(?:Error|Exception|Warning)|Exception|KeyboardInterrupt|StopIteration|SystemExit|GeneratorExit)';

/**
 * The Python shapes of a head with no strong mark, by its keyword: `for x in xs`, `for k, v in pairs`, `if x in xs`,
 * `except Exception`, `except KeyError as error`, `class Student`. A `with` head is code only by a strong mark
 * (`with open("f") as f`): `with friends as partners` is English.
 */
const HEADER_SHAPES: Record<string, RegExp> = {
  for: new RegExp(`^${IDENT}(?:\\s*,\\s*${IDENT})?\\s+in\\s+${IDENT}$`, 'u'),
  if: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  elif: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  while: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  except: new RegExp(`^${EXCEPTION}(?:\\s+as\\s+${IDENT})?$`, 'u'),
  class: /^[A-Z]\w*$/u,
};

/**
 * A head is code when its body is empty (`else:`, `try:`), or holds no English function word and either has a strong mark
 * (`if x > 5`, `while True`, `except ValueError`) or is one of the Python shapes (`for item in items`). `else`, `try` and `finally`
 * take no body, so with one they are English. Otherwise the whole head is English and counted: `if the number is not in the list:`,
 * `while it is True, keep going:`, `try again later:`, `else, go back to step 2:`.
 */
const isCodeHeader = (keyword: string, body: string): boolean => {
  const bare = body.replace(LITERAL, ' "" ').trim();
  if (bare === '' || ['else', 'try', 'finally'].includes(keyword)) return bare === '';
  if (holdsFunctionWord(bare)) return false;
  return STRONG_MARK.test(bare) || (HEADER_SHAPES[keyword]?.test(bare) ?? false);
};

/** JavaScript and Python globals: a dotted name from one of these is code whatever its case (`Math.PI`, `JSON.Parse`). */
const GLOBALS: ReadonlySet<string> = new Set('Math JSON Object Array Number String Promise Date console os sys math'.split(' '));

/** A dotted name with no space in it, a property read: `arr.length`, `Math.PI`. Not in a string literal: `"notes.txt"` is kept. */
const DOTTED_NAME = new RegExp(`(?<![\\w$."'\`])${NAME}(?:\\.${NAME})+(?![\\w$.("'\`])`, 'gu');

/**
 * Sentences joined by a full stop with no space (`Hello.World`, `I.e.Explain.Why`) look like a dotted name: every part is a
 * capitalised word or one letter. They stay English unless the first part is a known global (`Math.PI`, `Object.Keys`).
 */
const isJoinedSentences = (dotted: string): boolean => {
  const parts = dotted.split('.');
  return !GLOBALS.has(parts[0]) && parts.every((part) => /^(?:[A-Z][a-z]*|[a-z])$/u.test(part));
};

const COMPARED = `-?\\d+(?:\\.\\d+)?|"[^"\\n]*"|'[^'\\n]*'|${DOTTED}`;

/** A comparison or logical expression between names or literals: `a === b`, `x == 5`, `a && b`, `x >= y`, `a ?? b`. */
const COMPARISON = new RegExp(
  `(?<![\\w$.])(?:${COMPARED})(?:\\s*(?:===|!==|==|!=|<=|>=|<|>|&&|\\|\\||\\?\\?)\\s*(?:${COMPARED}))+`,
  'gu',
);

/** One line with its program code left out, token by token. */
const withoutCodeIn = (line: string): string => {
  const bare = line.trim().replace(/;$/u, '');
  if (PROGRAM_NAMES.has(bare.replace(/^(["'`])(.*)\1$/u, '$2')) || STATEMENT.test(bare)) return ' ';
  let code = line
    .replace(HEADER, (header, keyword: string, body: string) => (isCodeHeader(keyword, body) ? literalsIn(body) : header))
    .replace(CLASS_NAME, ' ');
  for (let before = ''; before !== code; ) {
    before = code;
    code = code.replace(CALL, (call, args?: string, block?: string) => {
      const inside = args ?? block ?? '';
      return holdsProse(inside) ? ` ${inside} ` : literalsIn(inside);
    });
  }
  return code
    .replace(ASSIGNMENT, (assignment) => literalsIn(assignment))
    .replace(COMPARISON, (comparison) => literalsIn(comparison))
    .replace(DOTTED_NAME, (dotted) => (isJoinedSentences(dotted) ? dotted : ' '));
};

/**
 * A text with its program code left out, line by line; the rest of it, string literals included, is left as it is to be counted.
 * A text the writer takes holds no line break (the book schema refuses one first); a text from elsewhere is judged the same way.
 */
export function withoutProgramCode(text: string): string {
  return text.split('\n').map(withoutCodeIn).join('\n');
}
