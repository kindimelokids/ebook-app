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

/** What the checks cost, for the tests that bound it: the scans of the app itself, and the reads of `draws` (a cached answer is no read). */
export const COUNTS = { appScans: 0, drawsReads: 0 };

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
  if (base === root) COUNTS.appScans++;
  const src = join(base, 'src');
  const program = ts.createProgram(sourceFiles(src), {
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2023,
    allowImportingTsExtensions: true,
    strict: true,
    noEmit: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  const own = (sf: ts.SourceFile) => {
    const path = posix(base, sf.fileName);
    return path.startsWith('src/') && !sf.isDeclarationFile && !path.startsWith('src/modules/languages/');
  };

  /** The declarations in this code (not a library's, not the catalogue's) of what a name stands for. */
  const declarationsOf = (id: ts.Node): ts.Declaration[] => {
    let symbol =
      ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
        ? checker.getShorthandAssignmentValueSymbol(id.parent)
        : checker.getSymbolAtLocation(id);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return (symbol?.declarations ?? []).filter((d) => own(d.getSourceFile()));
  };

  /** The function a declaration stands for, when it is one: a function, or a variable that holds one. */
  const functionOf = (d: ts.Node): Fn | undefined => {
    const n = ts.isVariableDeclaration(d) && d.initializer ? unwrap(d.initializer) : d;
    return ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n) ? n : undefined;
  };

  /** Where each function or component of this code is called or drawn, by the function. */
  const sites = new Map<ts.Node, (ts.CallExpression | ts.JsxOpeningLikeElement)[]>();
  for (const sf of program.getSourceFiles().filter(own)) {
    const visit = (n: ts.Node) => {
      const callee = ts.isCallExpression(n) ? n.expression : ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n) ? n.tagName : undefined;
      if (callee && (ts.isIdentifier(callee) || ts.isPropertyAccessExpression(callee))) {
        for (const d of declarationsOf(ts.isPropertyAccessExpression(callee) ? callee.name : callee)) {
          const fn = functionOf(d);
          if (fn) sites.set(fn, [...(sites.get(fn) ?? []), n as ts.CallExpression | ts.JsxOpeningLikeElement]);
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }

  /** A parameter, or a name taken out of one (`{ hint }`, `const { rail } = props`), with the prop it stands for, if any. */
  const parameterOf = (d: ts.Node): { param: ts.ParameterDeclaration; prop?: string } | undefined => {
    if (ts.isParameter(d)) return { param: d };
    if (!ts.isBindingElement(d) || !ts.isObjectBindingPattern(d.parent)) return undefined;
    const prop = d.propertyName && ts.isIdentifier(d.propertyName) ? d.propertyName.text : ts.isIdentifier(d.name) ? d.name.text : undefined;
    const holder = d.parent.parent;
    if (ts.isParameter(holder)) return { param: holder, prop };
    if (ts.isVariableDeclaration(holder) && holder.initializer && ts.isIdentifier(unwrap(holder.initializer))) {
      for (const p of declarationsOf(unwrap(holder.initializer))) if (ts.isParameter(p)) return { param: p, prop };
    }
    return undefined;
  };

  /**
   * What a parameter is given where its function is called or drawn: the argument, or the prop's attribute (and children). A callback
   * (`text.split(...).map((part) => ...)`) is given what comes from the value its method is called on.
   */
  const givenTo = (param: ts.ParameterDeclaration, prop: string | undefined): ts.Node[] => {
    const fn = param.parent;
    const index = fn.parameters.indexOf(param);
    const out: ts.Node[] = [];
    for (const site of sites.get(fn) ?? []) {
      if (ts.isCallExpression(site)) {
        if (site.arguments[index]) out.push(site.arguments[index]);
        continue;
      }
      if (index !== 0) continue;
      for (const a of site.attributes.properties) {
        if (ts.isJsxSpreadAttribute(a)) out.push(a.expression);
        else if (a.initializer && (prop === undefined || a.name.getText() === prop)) out.push(a.initializer);
      }
      if ((prop === undefined || prop === 'children') && ts.isJsxOpeningElement(site)) out.push(...site.parent.children);
    }
    if (out.length === 0 && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isCallExpression(fn.parent)) {
      const callee = fn.parent.expression;
      if (ts.isPropertyAccessExpression(callee)) out.push(callee.expression);
    }
    return out;
  };

  /**
   * The catalogue keys a part of the code can draw: each key written in it (a template such as `order.stage.${s}` stands for every key
   * it can make); those of each variable it names and of each function it calls, followed to where they are declared (the arguments of
   * the call are part of what is read already), in the same module or route folder; and those of each parameter it names, followed to
   * what the callers give it, one caller deep (a component's prop is the words its pages pass; further up is the page's data, not words).
   */
  const keysOf = (start: ts.Node): string[] => {
    const found = new Set<string>();
    const seen = new Map<ts.Node, number>();
    const called = new Set<ts.Node>();
    const walk = (n: ts.Node, hops: number) => {
      if ((seen.get(n) ?? Infinity) <= hops) return;
      seen.set(n, hops);
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        if (keys.includes(n.text)) found.add(n.text);
        return;
      }
      if (ts.isTemplateExpression(n)) {
        const parts = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        const pattern = new RegExp(`^${parts.join('[^.]+')}$`);
        for (const k of keys) if (pattern.test(k)) found.add(k);
      }
      if (ts.isIdentifier(n)) {
        if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return;
        const used = ts.isPropertyAccessExpression(n.parent) && n.parent.expression === n ? n.parent.name.text : undefined;
        const isCallee = ts.isCallExpression(n.parent) && n.parent.expression === n;
        const folder = listFolderOf(posix(base, n.getSourceFile().fileName));
        for (const d of declarationsOf(n)) {
          const p = parameterOf(d);
          if (!p && listFolderOf(posix(base, d.getSourceFile().fileName)) !== folder) continue;
          if (p) {
            if (called.has(p.param.parent) || hops >= 1) continue;
            for (const given of givenTo(p.param, p.prop ?? used)) walk(given, hops + (sites.has(p.param.parent) ? 1 : 0));
          } else if (ts.isBindingElement(d)) {
            let holder: ts.Node = d;
            while (ts.isBindingElement(holder) || ts.isObjectBindingPattern(holder) || ts.isArrayBindingPattern(holder)) holder = holder.parent;
            if (ts.isVariableDeclaration(holder) && holder.initializer) walk(holder.initializer, hops);
          } else if (ts.isVariableDeclaration(d) && d.initializer && !functionOf(d)) walk(d.initializer, hops);
          else {
            const fn = functionOf(d);
            if (fn?.body && isCallee) {
              called.add(fn);
              walk(fn.body, hops);
            }
          }
        }
        return;
      }
      ts.forEachChild(n, (c) => walk(c, hops));
    };
    walk(start, 0);
    return [...found].sort();
  };

  /**
   * Whether a part of the code draws: JSX, `t(...)`, or a variable or a function of this code that it uses and that does. Each part is
   * read once (Tarjan's strongly connected parts): a read numbers itself and keeps the lowest number it went back to. A read that went
   * back to one still under way (two functions that call each other) has a `false` that stands only for that way back, so it waits,
   * and is settled with the answer of the first read of its cycle once that one is done; a `true` settles the cycle at once, as each
   * part of a cycle reaches all the others.
   */
  const drawsCache = new Map<ts.Node, boolean>();
  /** The reads under way or waiting, by their number. */
  const open = new Map<ts.Node, number>();
  const waiting: ts.Node[] = [];
  let numbered = 0;
  /** The lowest number the read under way went back to. */
  let low = Infinity;
  const draws = (start: ts.Node): boolean => {
    const known = drawsCache.get(start);
    if (known !== undefined) return known;
    const back = open.get(start);
    if (back !== undefined) {
      low = Math.min(low, back);
      return false;
    }
    COUNTS.drawsReads++;
    const mine = numbered++;
    open.set(start, mine);
    const mark = waiting.length;
    const outer = low;
    low = Infinity;
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) found = true;
      else if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 't') found = true;
      else if (ts.isIdentifier(n)) {
        if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return;
        const called = ts.isCallExpression(n.parent) && n.parent.expression === n;
        for (const d of declarationsOf(n)) {
          const fn = functionOf(d);
          if (fn ? called && fn.body !== undefined && draws(fn.body) : ts.isVariableDeclaration(d) && d.initializer !== undefined && draws(d.initializer)) found = true;
        }
      } else ts.forEachChild(n, visit);
    };
    visit(start);
    if (found || low >= mine) {
      for (const n of [start, ...waiting.splice(mark)]) {
        drawsCache.set(n, found);
        open.delete(n);
      }
      low = outer;
    } else {
      waiting.push(start);
      low = Math.min(outer, low);
    }
    return found;
  };

  /** Whether a value of this type is drawn as words: anything but a number, a boolean, `null` or `undefined`. */
  const wordy = (n: ts.Node) => {
    const type = checker.getTypeAtLocation(n);
    const quiet = ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;
    return !(type.isUnion() ? type.types : [type]).every((p) => p.flags & quiet);
  };

  /** The JSX place an expression ends up in, through brackets and the branches of conditionals around it. */
  const placeOf = (n: ts.Node): ts.JsxExpression | undefined => {
    let at: ts.Node = n;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      (ts.isConditionalExpression(at.parent) && at.parent.condition !== at) ||
      (ts.isBinaryExpression(at.parent) && at.parent.right === at && OR_LIKE.includes(at.parent.operatorToken.kind))
    ) at = at.parent;
    return ts.isJsxExpression(at.parent) ? at.parent : undefined;
  };

  /** Whether a value in this JSX place is shown: a child, an attribute a visitor sees, or a prop that the component shows. */
  const shownAt = (place: ts.JsxExpression, depth = 0): boolean => {
    if (ts.isJsxElement(place.parent) || ts.isJsxFragment(place.parent)) return true;
    if (!ts.isJsxAttribute(place.parent) || depth > 3) return false;
    const attr = place.parent;
    const tag = attr.parent.parent.tagName;
    if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) return SHOWN_ATTRIBUTES.has(attr.name.getText());
    return componentShows(tag, attr.name.getText(), depth + 1);
  };

  /** Whether a component shows its prop `prop`: some use of it in its body stands in a JSX place that is shown. */
  const componentShows = (tag: ts.JsxTagNameExpression, prop: string, depth: number): boolean =>
    declarationsOf(ts.isPropertyAccessExpression(tag) ? tag.name : tag).some((d) => {
      const fn = functionOf(d);
      const param = fn?.parameters[0];
      if (!fn?.body || !param) return false;
      let shown = false;
      const uses = (n: ts.Node) => {
        if (shown) return;
        const isProp =
          (ts.isPropertyAccessExpression(n) && n.name.text === prop && ts.isIdentifier(n.expression) && declarationsOf(n.expression).includes(param)) ||
          (ts.isIdentifier(n) &&
            !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) &&
            declarationsOf(n).some((x) => {
              const p = parameterOf(x);
              return p?.param === param && p.prop === prop;
            }));
        if (isProp) {
          const place = placeOf(n);
          if (place && shownAt(place, depth)) shown = true;
        }
        ts.forEachChild(n, uses);
      };
      uses(fn.body);
      return shown;
    });

  /** Whether a branch draws: anything worded, as a value in a shown JSX place; elsewhere, what `draws` says. */
  const branchDraws = (branch: ts.Node, whole: ts.Node): boolean => {
    const b = unwrap(branch);
    if (isNothing(b)) return false;
    const place = placeOf(whole);
    if (place && shownAt(place) && wordy(b)) return true;
    return draws(b);
  };

  /** The files read: every `.tsx`, and the `.ts` files they import from their own module or route folder, and those import. */
  const read = new Set(program.getSourceFiles().filter((sf) => own(sf) && sf.fileName.endsWith('.tsx')));
  const queue = [...read];
  while (queue.length > 0) {
    const sf = queue.pop()!;
    const folder = listFolderOf(posix(base, sf.fileName));
    for (const st of sf.statements) {
      const spec = ts.isImportDeclaration(st) || ts.isExportDeclaration(st) ? st.moduleSpecifier : undefined;
      const typesOnly = ts.isImportDeclaration(st) ? st.importClause?.isTypeOnly === true : ts.isExportDeclaration(st) && st.isTypeOnly;
      if (!spec || typesOnly || !ts.isStringLiteral(spec) || !spec.text.startsWith('.') || folder === null) continue;
      const target = program.getSourceFile(join(dirname(sf.fileName), spec.text));
      if (!target || !own(target) || read.has(target) || listFolderOf(posix(base, target.fileName)) !== folder) continue;
      read.add(target);
      queue.push(target);
    }
  }

  const out: Conditional[] = [];
  for (const sf of [...read].sort((a, b) => a.fileName.localeCompare(b.fileName))) {
    const file = posix(base, sf.fileName);
    const add = (cond: ts.Node, ...branches: (ts.Node | undefined)[]) =>
      out.push({
        file,
        condition: cond.getText(sf).replace(/\s+/g, ' '),
        line: sf.getLineAndCharacterOfPosition(cond.getStart(sf)).line + 1,
        owns: [...new Set(branches.flatMap((b) => (b ? keysOf(b) : [])))].sort(),
      });
    const visit = (n: ts.Node) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && branchDraws(n.right, n)) add(n.left, n.right);
      else if (ts.isConditionalExpression(n) && (branchDraws(n.whenTrue, n) || branchDraws(n.whenFalse, n))) add(n.condition, n.whenTrue, n.whenFalse);
      else if (ts.isIfStatement(n)) {
        const otherwise = n.elseStatement && !ts.isIfStatement(n.elseStatement) ? n.elseStatement : undefined;
        if (draws(n.thenStatement) || (otherwise && draws(otherwise))) add(n.expression, n.thenStatement, otherwise);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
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

/** The test files a reason names: `test/<name>.test.ts`, or a path under `test/` that ends so. */
const namedTests = (reason: string) => [...new Set(reason.match(/\btest\/[\w./-]+\.test\.ts\b/g) ?? [])];

/**
 * The strings a test's source writes whole: string literals and templates with no hole, never a comment, a regular expression or a
 * template with a hole. A test reads a key only by writing the whole key (`'form.back'`, `"form.back"`, a backtick one): never by its
 * words, which a short or common key shares with any test, nor by a longer key it starts.
 */
function writtenStrings(file: string, source: string): Set<string> {
  const out = new Set<string>();
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) out.add(n.text);
    ts.forEachChild(n, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS));
  return out;
}

/**
 * What is wrong between the conditionals found and the lists: a list where no list may be (anywhere but at the top of a module or of a
 * route folder: never at `src/app`'s root), a conditional in a file no list can hold, one found and not in its folder's list, one listed
 * and gone, an entry that names no key, a key not in the catalogue, a key its branch does not draw, or an `unreached` with no reason,
 * or whose reason names no test file, names one that is not under `base` (the app repo) or that sits in a subfolder of `test/` (which
 * `npm test` does not run), or names tests none of which writes a key it reaches (`writtenStrings`).
 */
export function listProblems(found: Conditional[], lists: Listed[], keys: readonly string[] = KEYS, base = root): string[] {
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
  for (const e of listed) {
    if (e.reaches.length === 0) problems.push(`${at(e)}: names no key: an entry names the words its branch shows, which the rendered check must see`);
    if (e.unreached !== undefined && e.unreached.trim().length < 40) {
      problems.push(`${at(e)}: says too little about why the drive cannot reach it, and which test reads its words instead`);
    } else if (e.unreached !== undefined) {
      const named = namedTests(e.unreached);
      const written: Set<string>[] = [];
      for (const file of named) {
        if (file.includes('/', 'test/'.length)) problems.push(`${at(e)}: ${file} is in a subfolder of test/, which npm test does not run: name a test directly in test/`);
        else if (existsSync(join(base, file))) written.push(writtenStrings(file, readFileSync(join(base, file), 'utf8')));
        else problems.push(`${at(e)}: ${file} does not exist`);
      }
      if (named.length === 0) problems.push(`${at(e)}: names no test file (test/<name>.test.ts) that reads its words`);
      else {
        for (const k of e.reaches) {
          if (!written.some((strings) => strings.has(k))) problems.push(`${at(e)}: "${k}": no test it names reads its words (none writes the key as a string)`);
        }
      }
    }
    const owns = new Set(found.filter((c) => at(c) === at(e)).flatMap((c) => c.owns));
    for (const k of e.reaches) {
      if (!keys.includes(k)) problems.push(`${at(e)}: "${k}" is not a catalogue key`);
      else if (foundCount.has(at(e)) && !owns.has(k)) problems.push(`${at(e)}: "${k}" is not a word its branch draws`);
    }
  }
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
