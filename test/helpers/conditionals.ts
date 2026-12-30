import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import type { Key } from '../../src/modules/languages/index.ts';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** A place in a `.tsx` file where what a visitor sees depends on a condition: `where` is `file: condition`. */
export type Conditional = { file: string; condition: string; line: number };

const tsxFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? tsxFiles(p) : p.endsWith('.tsx') ? [p] : [];
  });

/** Does this branch draw something: a JSX element or fragment, or a call to `t(...)` (a word from the catalogue)? */
function draws(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node) => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) found = true;
    else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 't') found = true;
    else ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/**
 * Every `a && <X/>`, `a ? <X/> : <Y/>` and `if (a) return <X/>` in the `.tsx` files under `src`, where a branch draws
 * something. The condition is the text of `a`, with white space folded. A condition that depends on state the visitor
 * changes is one the rendered check has to reach; the list of these is compared with what the check saw.
 */
export function findConditionals(): Conditional[] {
  const out: Conditional[] = [];
  for (const path of tsxFiles(join(root, 'src'))) {
    const file = relative(root, path).split(sep).join('/');
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.ES2023, true, ts.ScriptKind.TSX);
    const add = (cond: ts.Node) =>
      out.push({
        file,
        condition: cond.getText(source).replace(/\s+/g, ' '),
        line: source.getLineAndCharacterOfPosition(cond.getStart(source)).line + 1,
      });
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

/**
 * The conditionals the rendered check is known to reach, each with the catalogue keys whose words it shows. The check
 * fails for a conditional in the source that is not listed (add it here, with the words it shows, so the drive has to
 * show them), for a listed one that is gone, and for a listed one whose words the drive never saw in Hindi.
 */
export const KNOWN: { file: string; condition: string; reaches: Key[] }[] = [
  { file: 'src/modules/orders/order-form.tsx', condition: "extra === 'checklist'", reaches: ['extra.checklist.hint'] },
  { file: 'src/modules/orders/order-form.tsx', condition: "form.type === 'picture'", reaches: ['form.picture.notice.title'] },
  { file: 'src/modules/orders/order-form.tsx', condition: "told?.kind === 'problems'", reaches: ['form.error.title', 'form.error.note'] },
  { file: 'src/modules/orders/order-form.tsx', condition: "told?.kind === 'topic'", reaches: ['form.refused.title'] },
  { file: 'src/modules/orders/order-form.tsx', condition: "told?.kind === 'try-again'", reaches: ['form.unavailable.title'] },
  {
    file: 'src/modules/orders/order-form.tsx',
    condition: "told?.kind === 'not-yet'",
    reaches: ['form.notYet.title', 'form.notYet.note', 'form.notYet.topic', 'form.notYet.sensitive', 'form.notYet.type', 'form.notYet.language'],
  },
  { file: 'src/modules/orders/order-form.tsx', condition: 'sensitiveError', reaches: ['form.notYet.sensitive'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'nav.length > 0', reaches: ['nav.newBook'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'rail', reaches: ['rail.idea'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'nav.length > 0', reaches: ['nav.newBook'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'props.hint', reaches: ['form.topic.hint', 'form.author.hint'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'props.hint', reaches: ['form.sensitive.hint'] },
  { file: 'src/modules/ui-kit/components.tsx', condition: 'props.error', reaches: ['form.error.topic', 'form.error.author', 'form.error.language', 'form.error.pages', 'form.error.pages.whole', 'form.error.pages.min'] },
  { file: 'src/modules/orders/order-form.tsx', condition: 'typeError', reaches: ['form.error.type'] },
  { file: 'src/modules/orders/order-form.tsx', condition: 'tierError', reaches: ['form.error.tier'] },
  // p6-f02-17: "Make my book" once the order went on (local mode), and what it says on the local stand-in text AI.
  { file: 'src/modules/orders/order-form.tsx', condition: "told?.kind === 'on' && makeBook", reaches: ['form.make.title', 'form.make.body', 'form.make.button'] },
  { file: 'src/modules/orders/order-form.tsx', condition: "told?.kind === 'stand-in-ai'", reaches: ['form.make.standIn.title', 'form.make.standIn.body'] },
  { file: 'src/modules/orders/order-form.tsx', condition: 'i % 2 === 1', reaches: ['form.make.standIn.body'] },
  // p6-f02-17: the order's page, read at the sample orders `seedOrders` makes (being made, made, failed on a check).
  {
    file: 'src/modules/orders/order-screen.tsx',
    condition: "state === 'running'",
    reaches: [
      'order.stage.contents', 'order.stage.chapters', 'order.stage.images', 'order.stage.checking', 'order.stage.files', 'order.stage.ready',
      'order.mark.done', 'order.mark.now', 'order.mark.next',
    ],
  },
  { file: 'src/modules/orders/order-screen.tsx', condition: 'row.count', reaches: ['order.count'] },
  { file: 'src/modules/orders/order-screen.tsx', condition: "state === 'succeeded'", reaches: ['order.ready.title', 'order.ready.body', 'order.ready.download'] },
  {
    file: 'src/modules/orders/order-screen.tsx',
    condition: "state === 'ended'",
    reaches: ['order.failed.title', 'order.failed.kind.check', 'order.failed.stage', 'order.failed.check', 'order.check.judge', 'order.failed.part', 'order.part.chapter', 'order.failed.note'],
  },
];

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
