import ts from 'typescript';

const WORD = /[\p{L}]/u;

/** JSX attributes whose value is a class, a code, a path or a geometry, never words the reader sees. Skipped whole. */
const PLAIN_ATTRS = new Set([
  'className', 'id', 'key', 'ref', 'href', 'type', 'name', 'dir', 'lang', 'role', 'htmlFor', 'inputMode',
  'hidden', 'checked', 'disabled', 'viewBox', 'xmlns', 'fill', 'stroke', 'd', 'cx', 'cy', 'r',
  'kind', 'tone', 'goto', 'marker', 'icon',
]);
/** `aria-*` keys that carry words. Every other aria attribute is a state or a reference. */
const WORDY_ARIA = new Set(['aria-label', 'aria-description', 'aria-roledescription', 'aria-placeholder', 'aria-valuetext']);
/** `<input type=...>` whose `value` is a code, not text the browser shows. */
const CODE_INPUTS = new Set(['radio', 'checkbox', 'hidden']);
/** Object keys whose string is a path or a code (`{ href: '/new', icon: 'plus' }`). */
const PLAIN_PROPS = new Set(['href', 'icon', 'key', 'id']);
/** Calls whose string argument is a key, a path or an address, never shown: `t('key')`, `redirect('/x')`, `h.get('x')`, `new Request('http://x')`. */
const KEY_FUNCTIONS = new Set(['t', 'dir', 'redirect']);
const KEY_METHODS = new Set(['get', 'has', 'includes', 'startsWith', 'endsWith']);
const KEY_CONSTRUCTORS = new Set(['Request', 'Headers', 'URL']);
const COMPARISONS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

const plainAttr = (name: string) =>
  PLAIN_ATTRS.has(name) || name.startsWith('data-') || (name.startsWith('aria-') && !WORDY_ARIA.has(name));

const attrNamed = (el: ts.JsxOpeningLikeElement, name: string) =>
  el.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText() === name);

/** `value` is a code on an `<option>` and on a radio, a checkbox or a hidden input; on anything else the browser may show it. */
function codeValue(attr: ts.JsxAttribute): boolean {
  const el = attr.parent.parent;
  if (!ts.isJsxOpeningElement(el) && !ts.isJsxSelfClosingElement(el)) return false;
  const tag = el.tagName.getText();
  if (tag === 'option') return true;
  if (tag !== 'input') return false;
  const type = attrNamed(el, 'type')?.initializer;
  return type !== undefined && ts.isStringLiteral(type) && CODE_INPUTS.has(type.text);
}

const inTypePosition = (n: ts.Node) => {
  for (let a = n.parent; a; a = a.parent) if (ts.isTypeNode(a)) return true;
  return false;
};

/** A string that is a module name, a type, a key, a code, one side of a comparison or a lookup key does not reach the reader. */
function notText(lit: ts.Node): boolean {
  if (inTypePosition(lit)) return true;
  let child: ts.Node = lit;
  let p = lit.parent;
  while (
    p &&
    (ts.isTemplateExpression(p) ||
      ts.isTemplateSpan(p) ||
      ts.isParenthesizedExpression(p) ||
      ts.isAsExpression(p) ||
      ts.isNonNullExpression(p) ||
      ts.isSatisfiesExpression(p))
  ) {
    child = p;
    p = p.parent;
  }
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isImportAttribute(p) || ts.isExternalModuleReference(p)) return true;
  if (ts.isExpressionStatement(p)) return ts.isStringLiteral(child); // a directive: 'use client'
  if (ts.isPropertyAssignment(p)) return p.name === child || (p.initializer === child && PLAIN_PROPS.has(p.name.getText()));
  if (ts.isCaseClause(p)) return p.expression === child;
  if (ts.isElementAccessExpression(p)) return p.argumentExpression === child;
  if (ts.isBinaryExpression(p)) return COMPARISONS.has(p.operatorToken.kind);
  if (ts.isCallExpression(p) && p.arguments.some((a) => a === child)) {
    const callee = p.expression;
    if (ts.isIdentifier(callee)) return KEY_FUNCTIONS.has(callee.text);
    if (ts.isPropertyAccessExpression(callee)) return KEY_METHODS.has(callee.name.text);
  }
  if (ts.isNewExpression(p) && ts.isIdentifier(p.expression) && p.arguments?.some((a) => a === child)) {
    return KEY_CONSTRUCTORS.has(p.expression.text);
  }
  return false;
};

/**
 * Words a screen file writes itself instead of taking from `languages.t`: JSX text, and every string or template text
 * with a letter, wherever it sits (a constant, a default parameter, a handler, a metadata title, an array), unless it is
 * in a position that is not text: see `notText`, the plain JSX attributes and the `value` rule above.
 */
export function literalWords(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxAttribute(n)) {
      const name = n.name.getText(sf);
      if (plainAttr(name) || (name === 'value' && codeValue(n))) return;
    }
    if (ts.isJsxText(n)) {
      if (WORD.test(n.text)) found.push(n.text.trim());
      return;
    }
    const text =
      ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)
        ? n.text
        : undefined;
    if (text !== undefined && WORD.test(text) && !notText(n)) found.push(text);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}
