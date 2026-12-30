// p6-f03-17c AC3: the worker entry the tests spawn on a host with no Typst. `node test/helpers/worker-stub-entry.ts` runs
// `src/worker/index.ts`'s own `main`, with its ready line, error line, exit code and signal handling, giving it the stub
// Typst's sha256 as the one option the real entry never fills. The stub is found through RENDER_TYPST_PATH, as the real one is.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../../src/worker/index.ts';

/** The stub Typst binary (`stub-typst.mjs`): point RENDER_TYPST_PATH at it. */
export const STUB_TYPST = join(import.meta.dirname, 'stub-typst.mjs');

/** The sha256 of the stub Typst binary, read from the file as the start-up check reads the binary. */
export const stubTypstSha256 = (): string => createHash('sha256').update(readFileSync(STUB_TYPST)).digest('hex');

if (import.meta.main) await main({ engineSha256: stubTypstSha256() });
