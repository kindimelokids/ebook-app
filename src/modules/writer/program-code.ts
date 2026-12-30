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
 * Python's head of a block, at the start of a line: a keyword, what it tests or loops over, and its colon (`else:`, `while True:`,
 * `for item in items:`, `if x > 5:`, `except ValueError:`). What follows the colon on the same line is judged on its own.
 */
const HEADER = /^\s*(?:if|elif|else|for|while|try|except|finally|with|def|class)\b([^:\n]*):(?=\s|$)/u;

/** A dotted name with no space in it, a property read: `arr.length`, `Math.PI`. Not in a string literal: `"notes.txt"` is kept. */
const DOTTED_NAME = new RegExp(`(?<![\\w$."'\`])${NAME}(?:\\.${NAME})+(?![\\w$.("'\`])`, 'gu');

const COMPARED = `-?\\d+(?:\\.\\d+)?|"[^"\\n]*"|'[^'\\n]*'|${DOTTED}`;

/** A comparison or logical expression between names or literals: `a === b`, `x == 5`, `a && b`, `x >= y`, `a ?? b`. */
const COMPARISON = new RegExp(
  `(?<![\\w$.])(?:${COMPARED})(?:\\s*(?:===|!==|==|!=|<=|>=|<|>|&&|\\|\\||\\?\\?)\\s*(?:${COMPARED}))+`,
  'gu',
);

/** The words of a header that are not keywords or type names, to tell `for item in items` (code) from `if you are not sure` (English). */
const withoutNames = (code: string): string => code.replace(/[A-Za-z_$][\w$]*/gu, (word) => (PROGRAM_NAMES.has(word) ? ' ' : word));

/** One line with its program code left out, token by token. */
const withoutCodeIn = (line: string): string => {
  const bare = line.trim().replace(/;$/u, '');
  if (PROGRAM_NAMES.has(bare.replace(/^(["'`])(.*)\1$/u, '$2')) || STATEMENT.test(bare)) return ' ';
  let code = line
    .replace(HEADER, (header, body: string) => (holdsProse(withoutNames(body)) ? header : literalsIn(body)))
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
    .replace(DOTTED_NAME, ' ');
};

/**
 * A text with its program code left out, line by line; the rest of it, string literals included, is left as it is to be counted.
 * A text the writer takes holds no line break (the book schema refuses one first); a text from elsewhere is judged the same way.
 */
export function withoutProgramCode(text: string): string {
  return text.split('\n').map(withoutCodeIn).join('\n');
}
