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
 * that loads the module, synchronously.
 */
export function load(url: string, context: LoadHookContext, nextLoad: NextLoad): LoadFnOutput {
  if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  const ts = typescript();
  const fileName = fileURLToPath(url);
  const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
    fileName,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 },
  });
  return { format: 'module', source: outputText, shortCircuit: true };
}
