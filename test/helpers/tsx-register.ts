import { registerHooks } from 'node:module';
import { load } from './tsx-hooks.ts';

/** `node --import ./test/helpers/tsx-register.ts`: lets `node --test` load a `.tsx` file (see tsx-hooks.ts). */
registerHooks({ load });
