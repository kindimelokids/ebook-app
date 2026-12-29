import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

/**
 * `node --import ./test/helpers/tsx-register.ts test/helpers/loaded-modules.ts <entry file>`: imports the entry file and prints, as JSON,
 * every module file that loading it loaded (file URLs). A test reads it to see what a module drags in with it.
 */
const loaded: string[] = [];
registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:')) loaded.push(url);
    return nextLoad(url, context);
  },
});
await import(pathToFileURL(process.argv[2]).href);
console.log(JSON.stringify(loaded));
