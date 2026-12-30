/** The parts an attempt writes, and the pictures it makes, at once when no setting says otherwise. */
export const DEFAULT_CONCURRENCY = 6;

export type GenerationSettings = { concurrency: number };

type Env = Record<string, string | undefined>;

/** The concurrency `GenerationDeps` give, or the default; throws for one that is not a whole number, 1 or more. */
export function concurrencyOf(value: number | undefined): number {
  if (value === undefined) return DEFAULT_CONCURRENCY;
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError(`generation: concurrency must be a whole number, 1 or more; got ${String(value)}.`);
  return value;
}

/**
 * `generation`'s settings, read at start-up: `GENERATION_CONCURRENCY`, the chapters written, pictures made and chapters written again
 * at once in an attempt (default 6; 1 makes them one after another). Blank is not set; anything but a whole number, 1 or more, throws.
 */
export function settingsFromEnv(env: Env): GenerationSettings {
  const raw = env.GENERATION_CONCURRENCY?.trim();
  if (!raw) return { concurrency: DEFAULT_CONCURRENCY };
  const concurrency = Number(raw);
  if (!/^\d+$/.test(raw) || concurrency < 1 || !Number.isSafeInteger(concurrency)) throw new RangeError(`GENERATION_CONCURRENCY must be a whole number, 1 or more; got "${env.GENERATION_CONCURRENCY}".`);
  return { concurrency };
}
