import { register } from 'node:module';

/** `node --import ./test/helpers/tsx-register.ts`: lets `node --test` load a `.tsx` file (see tsx-hooks.ts). */
register('./tsx-hooks.ts', import.meta.url);
