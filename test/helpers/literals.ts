import ts from 'typescript';

const WORD = /[\p{L}]/u;
const TEXT_ATTRS = new Set(['placeholder', 'aria-label', 'title', 'alt', 'label']);
const TEXT_PROPS = new Set(['title', 'description']);

/** Words a screen file writes itself instead of taking from `languages.t`: JSX text, a text attribute, a string shown from `{...}`, a metadata title. */
export function literalWords(fileName: string, source: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n) && WORD.test(n.text)) found.push(n.text.trim());
    if (
      ts.isJsxAttribute(n) &&
      TEXT_ATTRS.has(n.name.getText(sf)) &&
      n.initializer &&
      ts.isStringLiteral(n.initializer) &&
      WORD.test(n.initializer.text)
    ) {
      found.push(n.initializer.text);
    }
    if (
      ts.isJsxExpression(n) &&
      n.expression &&
      (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression)) &&
      WORD.test(n.expression.text)
    ) {
      found.push(n.expression.text);
    }
    if (
      ts.isPropertyAssignment(n) &&
      TEXT_PROPS.has(n.name.getText(sf)) &&
      ts.isStringLiteral(n.initializer) &&
      WORD.test(n.initializer.text)
    ) {
      found.push(n.initializer.text);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}
