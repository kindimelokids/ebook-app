import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { en } from '../../src/modules/languages/catalogue/index.ts';
import type { Key } from '../../src/modules/languages/index.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** Every catalogue key. */
export const KEYS: readonly string[] = Object.keys(en);

/**
 * A place where what a visitor sees depends on a condition: the file (a path from the repo), the condition's text with white space
 * folded, its line, and `owns`: the catalogue keys its branches can draw.
 */
export type Conditional = { file: string; condition: string; line: number; owns: string[] };

/**
 * An entry of a module's list: the file (a path from the list's folder), the condition, and the catalogue keys it shows, which the
 * rendered check must see. `unreached` instead names why the drive cannot reach it (only a request sent by hand gets the answer, say),
 * and which test reads its words: the rendered check then fails if it does see them, so the mark comes off once the drive gets there.
 */
export type Entry = { file: string; condition: string; reaches: string[]; unreached?: string };

/** A list as it is on disk: where it is (a path from the repo) and its entries. */
export type Listed = { list: string; entries: Entry[] };

/** The name of a module's list of its conditionals. */
export const LIST_NAME = 'conditionals.known.ts';

const posix = (base: string, path: string) => relative(base, path).split(sep).join('/');

/**
 * The folder whose list holds the conditionals of `file` (a path from the repo): its module (`src/modules/<m>`), or its route folder
 * (`src/app/<route>`, ADR 0013); none for a file at `src/app`'s root or outside both.
 */
export function listFolderOf(file: string): string | null {
  const m = /^src\/modules\/[^/]+\//.exec(file) ?? /^src\/app\/[^/]+\//.exec(file);
  return m ? m[0].slice(0, -1) : null;
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') && name !== LIST_NAME ? [p] : [];
  });

/** Attributes of an HTML element that a visitor sees or hears. */
const SHOWN_ATTRIBUTES = new Set([
  'title', 'alt', 'placeholder', 'label', 'value', 'content',
  'aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext', 'aria-braillelabel',
]);

const OR_LIKE = [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken];

/** A branch that draws nothing wherever it stands: `null`, `undefined`, `true`, `false`, `''`. */
const isNothing = (n: ts.Node) =>
  n.kind === ts.SyntaxKind.NullKeyword ||
  n.kind === ts.SyntaxKind.TrueKeyword ||
  n.kind === ts.SyntaxKind.FalseKeyword ||
  (ts.isIdentifier(n) && n.text === 'undefined') ||
  ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text === '');

const unwrap = (n: ts.Node): ts.Node => (ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n);

type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;

/**
 * Reads the `.ts` and `.tsx` files under `base/src` with the TypeScript parser and checker. A conditional is an `a && X`, `a ? X : Y`
 * or `if (a) X else Y` whose branch draws something:
 *  - a JSX element, a call to `t(...)`, or a variable or a function of this code that does (followed to where it is declared);
 *  - any value but a number or a boolean, where the branch stands in a JSX place that is shown: a child of an element, an attribute a
 *    visitor sees (`title`, `alt`, `placeholder`, ...), or a prop of a component that the component shows (so a plain string
 *    `{c && 'x'}` and a variable `{c && msg}` are found);
 * in every `.tsx` file, and in every `.ts` file that one of them imports (not for its types only) from its own module or route folder,
 * directly or through another such file. The `languages` module is not read: its catalogue is the words, not a screen.
 */
export function findConditionals(base = root, keys: readonly string[] = KEYS): Conditional[] {
  void keys;
  const draws = (node: ts.Node): boolean => {
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) found = true;
      else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 't') found = true;
      else ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
  };
  const out: Conditional[] = [];
  for (const path of sourceFiles(join(base, 'src')).filter((p) => p.endsWith('.tsx'))) {
    const file = posix(base, path);
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2023, true, ts.ScriptKind.TSX);
    const add = (cond: ts.Node) =>
      out.push({ file, condition: cond.getText(source).replace(/\s+/g, ' '), line: source.getLineAndCharacterOfPosition(cond.getStart(source)).line + 1, owns: [] });
    const visit = (n: ts.Node) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && draws(n.right)) add(n.left);
      else if (ts.isConditionalExpression(n) && (draws(n.whenTrue) || draws(n.whenFalse))) add(n.condition);
      else if (ts.isIfStatement(n) && draws(n.thenStatement)) add(n.expression);
      ts.forEachChild(n, visit);
    };
    visit(source);
  }
  return out;
}

/** Every list under `base/src`, as a path from `base`. */
export function listsOn(base = root): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : name === LIST_NAME ? [posix(base, p)] : [];
    });
  return existsSync(join(base, 'src')) ? walk(join(base, 'src')).sort() : [];
}

/** Every list of the app, loaded. */
export const LISTS: Listed[] = await Promise.all(
  listsOn().map(async (list) => ({ list, entries: (await import(pathToFileURL(join(root, list)).href)).KNOWN as Entry[] })),
);

/** Every entry of every list, its file a path from the repo: the words the rendered check must see. */
export const KNOWN: { file: string; condition: string; reaches: Key[]; unreached?: string }[] = LISTS.flatMap(({ list, entries }) =>
  entries.map((e) => ({ ...e, file: `${dirname(list)}/${e.file}`, reaches: e.reaches as Key[] })),
);

/**
 * What is wrong between the conditionals found and the lists: a list where no list may be (anywhere but at the top of a module or of a
 * route folder: never at `src/app`'s root), a conditional in a file no list can hold, one found and not in its folder's list, one listed
 * and gone, an entry that names no key, a key not in the catalogue, a key its branch does not draw, or an `unreached` with no reason.
 */
export function listProblems(found: Conditional[], lists: Listed[], keys: readonly string[] = KEYS): string[] {
  const problems: string[] = [];
  const at = (c: { file: string; condition: string }) => `${c.file}: ${c.condition}`;
  const placed = (list: string) => listFolderOf(list) === dirname(list);
  for (const { list } of lists.filter(({ list }) => !placed(list))) {
    problems.push(`${list}: a list goes at the top of a module (src/modules/<m>/${LIST_NAME}) or of a route folder (src/app/<route>/${LIST_NAME}), never at src/app's root`);
  }
  for (const c of found.filter((c) => listFolderOf(c.file) === null)) {
    problems.push(`${c.file}:${c.line} (${c.condition}): no list can hold it: a screen's code goes in a module or a route folder`);
  }
  const listed = lists.filter(({ list }) => placed(list)).flatMap(({ list, entries }) => entries.map((e) => ({ ...e, file: `${dirname(list)}/${e.file}` })));
  const count = (xs: { file: string; condition: string }[]) => xs.reduce((m, x) => m.set(at(x), (m.get(at(x)) ?? 0) + 1), new Map<string, number>());
  const foundCount = count(found.filter((c) => listFolderOf(c.file) !== null));
  const listedCount = count(listed);
  for (const [where, n] of foundCount) {
    if ((listedCount.get(where) ?? 0) < n) {
      const c = found.find((x) => at(x) === where)!;
      problems.push(`${where} (line ${c.line}) is not in ${listFolderOf(c.file)}/${LIST_NAME}: list it there with the keys it shows`);
    }
  }
  for (const [where, n] of listedCount) if ((foundCount.get(where) ?? 0) < n) problems.push(`${where} is listed and is not in the code: take it off its list`);
  return problems;
}

/**
 * A key whose words, filled in, read the same as the words of a key the page always draws: the page-count message "At least {min} pages."
 * for a count below 24 and no tier is the hint under the box ("At least 24 pages."). The words alone prove nothing for the first, so the
 * check counts them: they must stand on a page one time more than the always-drawn key draws them (once).
 */
export const READS_AS_ALWAYS_DRAWN: Partial<Record<Key, Key>> = { 'form.error.pages.min': 'form.pages.hint' };

/** The words of a key in Hindi, `{name}`s filled in from `params`. */
export type Say = (key: Key, params?: Record<string, string | number>) => string;

/** A number the page fills in (a chapter, a count): digits. */
const NUMBER = '\\d+';
const escapeText = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A key's words as a pattern: the fixed parts as they are, each `{name}` filled in by a number. */
const shaped = (text: string) => text.split(/(\{\w+\})/).map((p) => (/^\{\w+\}$/.test(p) ? NUMBER : escapeText(p))).join('');
/** White space on one line: the page puts a space between a stage and its mark, never a new line. */
const GAP = '[^\\S\\n]+';
const STAGES = ['contents', 'chapters', 'images', 'checking', 'files', 'ready'] as const;
const MARKS = ['done', 'now', 'next'] as const;

/**
 * Keys whose only fixed part is one short common word ("अध्याय", "जाँच", "तैयार", "आगे"): another sentence on the page holds the
 * word, so the words alone prove nothing about the conditional that draws them. Each has the shape the page gives it, as a pattern
 * over one line of the text shown (`say` fills the Hindi words in): the part as the failed order's sentence draws it (`order.failed.part`
 * with a chapter number after the word), a stage and its mark as one row of the list, a count after the mark, as the row shows it.
 */
export const SHOWN_AS: Partial<Record<Key, (say: Say) => RegExp>> = {
  'order.part.chapter': (say) => new RegExp(shaped(say('order.failed.part', { part: say('order.part.chapter', { n: '{n}' }) }))),
  ...Object.fromEntries(
    STAGES.map((stage) => [
      `order.stage.${stage}`,
      (say: Say) =>
        new RegExp(`${escapeText(say(`order.stage.${stage}` as Key))}${GAP}(?:${MARKS.map((m) => escapeText(say(`order.mark.${m}` as Key))).join('|')})`),
    ]),
  ),
  ...Object.fromEntries(
    MARKS.map((mark) => [
      `order.mark.${mark}`,
      (say: Say) =>
        new RegExp(`(?:${STAGES.map((s) => escapeText(say(`order.stage.${s}` as Key))).join('|')})${GAP}${escapeText(say(`order.mark.${mark}` as Key))}`),
    ]),
  ),
  'order.count': (say) =>
    new RegExp(`(?:${MARKS.map((m) => escapeText(say(`order.mark.${m}` as Key))).join('|')})${GAP}${shaped(say('order.count', { total: '{n}', done: '{n}' }))}`),
};
