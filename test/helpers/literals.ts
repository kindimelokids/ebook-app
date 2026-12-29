import ts from 'typescript';

const WORD = /[\p{L}]/u;

/** Attributes whose value is a code, a class, a path or a handler, never words the reader sees. Everything else is checked. */
const PLAIN_ATTRS = new Set([
  'className', 'id', 'key', 'ref', 'href', 'type', 'name', 'value', 'dir', 'lang', 'role', 'htmlFor', 'inputMode',
  'hidden', 'checked', 'disabled', 'style', 'viewBox', 'xmlns', 'fill', 'stroke', 'd', 'cx', 'cy', 'r',
  'kind', 'tone', 'goto', 'marker', 'icon',
]);
/** `aria-*` keys that carry words. Every other aria attribute is a state or a reference. */
const WORDY_ARIA = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext']);
/** Object keys whose string is a path or a code (`{ href: '/new', icon: 'plus' }`). */
const PLAIN_PROPS = new Set(['href', 'icon', 'key', 'id']);
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const plainAttr = (name: string) =>
  PLAIN_ATTRS.has(name) ||
  name.startsWith('data-') ||
  /^on[A-Z]/.test(name) ||
  (name.startsWith('aria-') && !WORDY_ARIA.has(name));

const isJsx = (n: ts.Node) => ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n);

/** A literal that is a key to `t(...)`, one side of a comparison, or the value of a plain object key does not reach the reader. */
function notShown(lit: ts.Node): boolean {
  let child: ts.Node = lit;
  let p = lit.parent;
  while (
    p &&
    (ts.isTemplateExpression(p) || ts.isTemplateSpan(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p))
  ) {
    child = p;
    p = p.parent;
  }
  if (!p) return false;
  if (ts.isCallExpression(p) && ts.isIdentifier(p.expression) && (p.expression.text === 't' || p.expression.text === 'dir')) {
    return p.arguments.some((a) => a === child);
  }
  if (ts.isBinaryExpression(p) && COMPARISONS.has(p.operatorToken.kind)) return true;
  if (ts.isPropertyAssignment(p) && p.initializer === child) return PLAIN_PROPS.has(p.name.getText());
  return false;
}

/**
 * Words a screen file writes itself instead of taking from `languages.t`. Inside any JSX: its text, and every string or
 * template text with a letter, wherever it sits (an attribute, a conditional, an `&&`), bar the plain attributes above.
 * Anywhere: a `title` or `description` key (page metadata).
 */
export function literalWords(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (n: ts.Node, inJsx: boolean) => {
    if (ts.isJsxAttribute(n) && plainAttr(n.name.getText(sf))) return;
    if (ts.isJsxText(n)) {
      if (WORD.test(n.text)) found.push(n.text.trim());
      return;
    }
    const text =
      ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)
        ? n.text
        : undefined;
    if (text !== undefined && WORD.test(text) && !notShown(n)) {
      const metadata = ts.isPropertyAssignment(n.parent) && ['title', 'description'].includes(n.parent.name.getText(sf));
      if (inJsx || metadata) found.push(text);
    }
    ts.forEachChild(n, (c) => visit(c, inJsx || isJsx(n)));
  };
  visit(sf, false);
  return found;
}
