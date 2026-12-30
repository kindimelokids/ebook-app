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

/** A text with its program code left out; the rest of it, string literals included, is left as it is to be counted. */
export function withoutProgramCode(text: string): string {
  const bare = text.trim().replace(/;$/u, '');
  if (PROGRAM_NAMES.has(bare.replace(/^(["'`])(.*)\1$/u, '$2')) || STATEMENT.test(bare)) return ' ';
  let code = text.replace(CLASS_NAME, ' ');
  for (let before = ''; before !== code; ) {
    before = code;
    code = code.replace(CALL, (call, args?: string, block?: string) => {
      const inside = args ?? block ?? '';
      return holdsProse(inside) ? ` ${inside} ` : literalsIn(inside);
    });
  }
  return code.replace(ASSIGNMENT, (assignment) => literalsIn(assignment));
}
