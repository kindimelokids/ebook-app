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
 * `if x > 5:`); a colon inside brackets or quotes is not its colon (`for s in students[:3]:`). What follows the colon on the same
 * line is judged on its own. Whether the head is code is `isCodeHeader`'s to say.
 */
const HEADER =
  /^\s*(if|elif|else|for|while|try|except|finally|with|def|class)\b((?:\[[^\]\n]*\]|\((?:[^()\n]|\([^()\n]*\))*\)|"[^"\n]*"|'[^'\n]*'|[^:\n[\]()"'])*):(?=\s|$)/u;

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

/** Python's keywords: never the name of an operand or of a loop variable (`for students in class` is English). */
const KEYWORDS = 'and as class def del elif else except for from if import in is not or pass return try while with';
const NOT_KEYWORD = `(?!(?:${KEYWORDS.split(' ').join('|')})\\b)`;

const CALL_BRACKETS = '\\((?:[^()]|\\((?:[^()]|\\([^()]*\\))*\\))*\\)';
const INDEX_BRACKETS = '\\[(?:[^\\[\\]]|\\[[^\\[\\]]*\\])*\\]';

/**
 * An operand: a literal (`"the"`, `75`), or a name, dotted or not, with any calls and indexes after it (`len(nums)`, `arr[mid]`,
 * `data.items()`, `students[:3]`), `None`, `True` and `False` included; `not` may stand before it.
 */
const HEAD_OPERAND = `(?:not\\s+)?(?:"[^"\\n]*"|'[^'\\n]*'|\\d+(?:\\.\\d+)?|${NOT_KEYWORD}[A-Za-z_$][\\w$]*(?:\\.[A-Za-z_$][\\w$]*|${CALL_BRACKETS}|${INDEX_BRACKETS})*)`;

const SYMBOL_OPERATOR = '===|!==|==|!=|<=|>=|<|>|&&|\\|\\||\\?\\?|\\*\\*|\\/\\/|[+*%]';

/**
 * An expression: operands joined by operators, `-` and `/` only between spaces (`well-known`, `and/or` are words), and the word
 * operators `is`, `is not`, `in`, `not in`, `and`, `or`: `count < len(nums)`, `arr[mid] == target`, `head is not None`.
 */
const OPERAND_EXPRESSION = new RegExp(
  `(?<![\\w$.])${HEAD_OPERAND}(?:\\s*(?:${SYMBOL_OPERATOR})\\s*${HEAD_OPERAND}|\\s+[-/]\\s+${HEAD_OPERAND}|\\s+(?:is\\s+not|not\\s+in|is|in|and|or)\\s+${HEAD_OPERAND})*`,
  'gu',
);

/**
 * Whether an expression is code: it has a symbol operator, a call or an index, a string literal, `None`, `True` or `False`, or a
 * dotted name that is not sentences joined by a full stop. Bare words joined by word operators are not: `PowerPoint is open`,
 * `rain or snow` stay English, and so does a number joined only by word operators (`age is 18 or more`); `ch in "अआइ"` is code.
 */
const isCodeExpression = (expression: string): boolean => {
  const bare = expression.replace(/"[^"\n]*"|'[^'\n]*'/gu, '""');
  if (new RegExp(`[()[\\]]|${SYMBOL_OPERATOR}|\\s[-/]\\s|""|\\b(?:None|True|False)\\b`, 'u').test(bare)) return true;
  return (bare.match(DOTTED_NAME) ?? []).some((dotted) => !isJoinedSentences(dotted));
};

/** A name that is code by its shape: with `_` or a digit in it (`is_ready`, `x1`), or a value (`True`, `False`, `None`). */
const CODE_NAME = /\b(?:[A-Za-z]\w*[_\d]\w*|_\w*|True|False|None)\b/gu;

/** The words a head's body may keep and still be code: a one-letter name and Python's word operators (`if x is not None`). */
const isCodeWord = (word: string): boolean => word.length === 1 || ['is', 'not', 'in', 'and', 'or'].includes(word);

/**
 * What is left of a head's body once its code is gone: each expression that is code, whole (`count < len(nums)`,
 * `arr[mid] == target`, `head is not None`), and names that are code by their shape. `marks >= 33, print pass` leaves
 * `, print pass`: `print pass` is two bare words, not an expression.
 */
const residueOf = (body: string): string =>
  body.replace(OPERAND_EXPRESSION, (expression) => (isCodeExpression(expression) ? ' ' : expression)).replace(CODE_NAME, ' ');

/** A Python name in a shape: one token, and not a keyword (`for students in class` is English: `class` cannot be a name). */
const IDENT = `${NOT_KEYWORD}[A-Za-z_]\\w*`;

/** Python's exception names, and a CamelCase class name after `except`: `except ValueError`, `except Exception`, `except ParseFailure`. */
const EXCEPTION = '(?:[A-Z]\\w*(?:Error|Exception|Warning)|Exception|KeyboardInterrupt|StopIteration|SystemExit|GeneratorExit|[A-Z][a-z0-9]*[A-Z]\\w*)';

/**
 * The Python shapes of a head whose body is words, by its keyword: `for x in <operand>`, `for k, v in <operand>` (`for i, ch in
 * enumerate(word)`, `for item in cart.items`), `if x in xs`,
 * `except Exception`, `except KeyError as error`, `class Student`. A `with` head is code only when what stands before its `as` is
 * all code tokens (`with open("f") as f`, `with self.lock as held`): `with friends as partners` is English.
 */
const HEADER_SHAPES: Record<string, RegExp> = {
  for: new RegExp(`^${IDENT}(?:\\s*,\\s*${IDENT})*\\s+in\\s+${HEAD_OPERAND}$`, 'u'),
  if: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  elif: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  while: new RegExp(`^${IDENT}\\s+(?:not\\s+)?in\\s+${IDENT}$`, 'u'),
  except: new RegExp(`^${EXCEPTION}(?:\\s+as\\s+${IDENT})?$`, 'u'),
  class: /^[A-Z]\w*$/u,
};

/**
 * A head is code, keyword and all, when its body is empty (`else:`, `try:`); or, with no English function word in it
 * (`if a number > 5` is English), when it is one of the Python shapes (`for item in items`) or leaves no word but a one-letter
 * name or a word operator once its code tokens are gone (`if x > 5`, `while True`, `if x is not None`, `for i in range(5)`).
 * `else`, `try` and `finally` take no body, so with one they are English. Otherwise the head is English: it stays, and the line
 * drops only its code tokens (calls, comparisons, assignments, dotted names), so `if marks >= 33, print pass:` keeps
 * `if , print pass` counted and `with YouTube videos:` keeps every word.
 */
const isCodeHeader = (keyword: string, body: string): boolean => {
  const bare = body.replace(LITERAL, ' "" ').trim();
  if (bare === '' || ['else', 'try', 'finally'].includes(keyword)) return bare === '';
  if (holdsFunctionWord(bare)) return false;
  if (HEADER_SHAPES[keyword]?.test(bare)) return true;
  const owner = keyword === 'with' ? bare.replace(new RegExp(`\\s+as\\s+${IDENT}$`, 'u'), '') : bare;
  const words = residueOf(owner).match(/[A-Za-z]+/gu) ?? [];
  const removed = words.join(' ') !== (owner.match(/[A-Za-z]+/gu) ?? []).join(' ');
  return words.every(isCodeWord) && (removed || words.some((word) => word.length === 1)); // `if and/or:` is English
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
