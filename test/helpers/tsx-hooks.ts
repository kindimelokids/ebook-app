import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

type Loaded = { format: string; source?: string | Buffer; shortCircuit?: boolean };
type NextLoad = (url: string, context: object) => Promise<Loaded>;

/**
 * Node strips types from `.ts` itself but cannot read JSX, so a module whose index re-exports a screen would not load.
 * This hook turns a `.tsx` file into JavaScript with the compiler the project already has, using the JSX setting of
 * tsconfig.json (`react-jsx`). A `.css` import, which the bundler handles in the app, loads as an empty module. It adds no package (ADR for the test tooling: card p6-f02-01-order-form.m1-gathered, AC3/AC20).
 */
export async function load(url: string, context: object, nextLoad: NextLoad): Promise<Loaded> {
  if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  const source = await readFile(fileURLToPath(url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: fileURLToPath(url),
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
