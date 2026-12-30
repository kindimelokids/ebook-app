import { readFileSync } from 'node:fs';
import { createRequire, type LoadHookContext, type LoadFnOutput } from 'node:module';
import { fileURLToPath } from 'node:url';
import type * as TS from 'typescript';

type NextLoad = (url: string, context?: Partial<LoadHookContext>) => LoadFnOutput;

const require = createRequire(import.meta.url);
let compiler: typeof TS | undefined;
/** The compiler, loaded the first time a `.tsx` file is: a process that loads none does not pay for it. */
const typescript = (): typeof TS => (compiler ??= require('typescript') as typeof TS);

/**
 * Node strips types from `.ts` itself but cannot read JSX, so a module whose index re-exports a screen would not load.
 * This hook turns a `.tsx` file into JavaScript with the compiler the project already has, using the JSX setting of
 * tsconfig.json (`react-jsx`). A `.css` import, which the bundler handles in the app, loads as an empty module. It adds no
 * package (ADR 0010). It is a `module.registerHooks` hook (DEP0205: `module.register` is deprecated): it runs in the thread
 * that loads the module, synchronously, and before any hook a test adds with `module.register`, so it reads the file's path without
 * the query a test may add (`…/order-form-screen.tsx?runtime=pdf`, a second copy of the module).
 */
export function load(url: string, context: LoadHookContext, nextLoad: NextLoad): LoadFnOutput {
  const path = url.replace(/[?#].*$/, '');
  if (path.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
  if (!path.endsWith('.tsx') || !path.startsWith('file:')) return nextLoad(url, context);
  const ts = typescript();
  const fileName = fileURLToPath(path);
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
