import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeAdapter } from './adapters/placeholder/index.ts';
import type { Adapter, ImageSettings } from './types.ts';

export type Env = Record<string, string | undefined>;

// ₹93.50 = $1 (ECB, https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR, 2026-12-28): the same rate as `ai-text`'s default, kept apart
// because ADR 0009 allows `AI_USD_INR` to be read only inside `ai-text`. It turns IMAGE_PRICE_PER_IMAGE (dollars) into the paise metering stores.
const DEFAULT_USD_INR = 93.5;

const adaptersDir = join(dirname(fileURLToPath(import.meta.url)), 'adapters');

/** The adapters that exist: the folders of `adapters/` (ADR 0005 §Choosing the adapter by setting). */
const folders = (): string[] =>
  readdirSync(adaptersDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

const BUILDERS: Record<string, (options: { model?: string; delayMs: number }) => Adapter> = {
  placeholder: (options) => fakeAdapter(options),
};

const present = (value: string | undefined): string | undefined => (value === undefined || value === '' ? undefined : value);

const parseNumber = (name: string, value: string | undefined, what: string, allowZero: boolean): number | undefined => {
  const text = present(value);
  if (text === undefined) return undefined;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 0 || (n === 0 && !allowZero)) throw new Error(`${name} must be ${what}; got "${text}".`);
  return n;
};

/**
 * Reads the image settings (ADR 0005 §Choosing the adapter by setting) once, so a missing or wrong setting stops start-up and names what to add.
 * `IMAGE_PROVIDER` has no default; `placeholder` is refused where the host reports production (Decision 6).
 */
export function settingsFromEnv(env: Env): ImageSettings {
  const names = folders();
  const provider = present(env.IMAGE_PROVIDER);
  if (provider === undefined) {
    throw new Error(`IMAGE_PROVIDER is not set: add IMAGE_PROVIDER=placeholder for a local run, or the name of an adapter folder (the folders that exist: ${names.join(', ')}).`);
  }
  const build = names.includes(provider) ? BUILDERS[provider] : undefined;
  if (!build) throw new Error(`IMAGE_PROVIDER "${provider}" has no adapter: the folders that exist are ${names.join(', ')}.`);
  if (provider === 'placeholder' && env.VERCEL_ENV === 'production') {
    throw new Error('IMAGE_PROVIDER=placeholder is refused where VERCEL_ENV is production: set IMAGE_PROVIDER to a real image provider.');
  }
  const delayMs = parseNumber('IMAGE_PLACEHOLDER_DELAY_MS', env.IMAGE_PLACEHOLDER_DELAY_MS, 'whole milliseconds, 0 or more', true) ?? 0;
  if (!Number.isInteger(delayMs)) throw new Error(`IMAGE_PLACEHOLDER_DELAY_MS must be whole milliseconds, 0 or more; got "${env.IMAGE_PLACEHOLDER_DELAY_MS}".`);
  const price = parseNumber('IMAGE_PRICE_PER_IMAGE', env.IMAGE_PRICE_PER_IMAGE, 'a number of US dollars a picture, 0 or more', true) ?? 0;
  const rate = parseNumber('IMAGE_USD_INR', env.IMAGE_USD_INR, 'a number of rupees per dollar, above zero', false) ?? DEFAULT_USD_INR;
  return {
    adapter: build({ model: present(env.IMAGE_MODEL), delayMs }),
    costMinorPerImage: price === 0 ? 0 : Math.ceil(price * rate * 100 - 1e-9),
  };
}
