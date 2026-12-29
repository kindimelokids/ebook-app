import type { Price, Purpose, Route, Tier } from './types.ts';

export type Env = Record<string, string | undefined>;
export type AiSettings = { routeFor: (purpose: Purpose, tier: Tier) => Route; usdToInr: number };

const PURPOSES: Purpose[] = ['outline', 'write', 'rewrite', 'judge', 'topic-check'];
const TIERS: Tier[] = ['basic', 'standard', 'premium'];

// DeepSeek: https://api-docs.deepseek.com/quick_start/pricing (read 2026-12-28): peak, USD per million tokens.
const PRESETS: Record<string, { baseUrl: string; model: string; price: Price | null }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', price: { input: 0.3, cached: 0.006, output: 1.2 } },
};

// ₹93.50 = $1 (ECB, https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR, 2026-12-28).
const DEFAULT_USD_INR = 93.5;

const upper = (s: string) => s.toUpperCase().replaceAll('-', '_');

const parseSwitch = (name: string, value: string | undefined): boolean | undefined => {
  if (value === undefined || value === '') return undefined;
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw new Error(`${name} must be "on" or "off".`);
};

const parseNumber = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a number of USD per million tokens, or more than zero.`);
  return n;
};

const parseRate = (name: string, value: string | undefined): number | undefined => {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a number of rupees per dollar, above zero.`);
  return n;
};

/**
 * Reads the text-AI settings (ADR 0004 §Settings) once, so a missing setting stops start-up and names what to add.
 * The key is held only inside the routes and never put in a message.
 */
export function settingsFromEnv(env: Env): AiSettings {
  const resolve = (prefixes: string[]): Route => {
    const get = (key: string) => {
      for (const p of prefixes) if (env[`${p}${key}`] !== undefined && env[`${p}${key}`] !== '') return env[`${p}${key}`];
      return undefined;
    };
    const provider = (get('PROVIDER') ?? 'deepseek').toLowerCase();
    const preset = PRESETS[provider];
    const keyName = `${upper(provider)}_API_KEY`;
    const apiKey = env[keyName] || env.AI_API_KEY;
    if (!apiKey) throw new Error(`No API key for ${provider}: set ${keyName} or AI_API_KEY.`);
    const format = get('FORMAT') ?? 'openai';
    if (format !== 'openai') throw new Error(`AI_FORMAT ${format} has no adapter yet: only openai is built.`);
    const model = get('MODEL') ?? preset?.model;
    if (!model) throw new Error(`No model for ${provider}: set AI_MODEL.`);
    const baseUrl = get('BASE_URL') ?? preset?.baseUrl;
    if (!baseUrl) throw new Error(`No address for ${provider}: set AI_BASE_URL.`);
    const schemaMode = get('SCHEMA_MODE') ?? 'json';
    if (schemaMode !== 'json' && schemaMode !== 'strict') throw new Error('AI_SCHEMA_MODE must be "json" or "strict".');
    const input = parseNumber('AI_PRICE_INPUT', get('PRICE_INPUT'));
    const cached = parseNumber('AI_PRICE_CACHED', get('PRICE_CACHED'));
    const output = parseNumber('AI_PRICE_OUTPUT', get('PRICE_OUTPUT'));
    const base = preset?.price ?? null;
    const price: Price | null =
      input === undefined && cached === undefined && output === undefined
        ? base
        : input !== undefined && output !== undefined
          ? { input, cached: cached ?? input, output }
          : base && { input: input ?? base.input, cached: cached ?? base.cached, output: output ?? base.output };
    return {
      provider,
      model,
      baseUrl: baseUrl.replace(/\/+$/, ''),
      thinking: parseSwitch('AI_THINKING', get('THINKING')) ?? false,
      schemaMode,
      price,
      apiKey,
    };
  };

  const table = new Map<string, Route>();
  for (const purpose of PURPOSES) {
    for (const tier of TIERS) table.set(`${purpose}/${tier}`, resolve([`AI_${upper(purpose)}_${upper(tier)}_`, 'AI_']));
  }
  const usdToInr = parseRate('AI_USD_INR', env.AI_USD_INR) ?? DEFAULT_USD_INR;
  return {
    usdToInr,
    routeFor: (purpose, tier) => {
      const route = table.get(`${purpose}/${tier}`);
      if (!route) throw new Error(`No route for ${purpose} at ${tier}.`);
      return route;
    },
  };
}
