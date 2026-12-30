// Which AI writes the book. Set in ebook-app/.env.local (or the shell); the shell wins.
//   AI_PROVIDER   deepseek (default) | anthropic | openai | any other name for an OpenAI-style API
//   <NAME>_API_KEY, or AI_API_KEY   the key; e.g. DEEPSEEK_API_KEY
//   AI_MODEL, AI_BASE_URL, AI_FORMAT (openai | anthropic), AI_PRICE_INPUT, AI_PRICE_OUTPUT (USD per million tokens)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// Prices are list prices at the time of reading; each provider's page is the source.
const PRESETS = {
  // https://api-docs.deepseek.com/quick_start/pricing (read 2026-12-28): base URL, model, $0.30 in (cache miss, peak)
  // and $1.20 out (peak). Off-peak is half and cached input far less, so the recorded cost is an upper bound.
  // JSON mode only (https://api-docs.deepseek.com/guides/json_mode); thinking is off: the writer needs no reasoning.
  deepseek: {
    format: 'openai', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', price: { input: 0.3, output: 1.2 },
    jsonMode: 'json_object', maxTokensField: 'max_tokens', extraBody: { thinking: { type: 'disabled' } },
  },
  // https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-27)
  anthropic: { format: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-5-5', price: { input: 2, output: 10 } },
  // No model or price is assumed: name them with AI_MODEL and AI_PRICE_*.
  openai: { format: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', price: null, jsonMode: 'json_schema', maxTokensField: 'max_completion_tokens' },
};
const OTHER = { format: 'openai', baseUrl: '', model: '', price: null, jsonMode: 'json_object', maxTokensField: 'max_tokens' };

export function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
    if (!m) continue;
    // A quoted value ends at its closing quote; an unquoted one ends at a # that follows a space.
    const quoted = m[2].match(/^(["'])(.*?)\1\s*(?:#.*)?$/);
    out[m[1]] = quoted ? quoted[2] : m[2].replace(/(^|\s+)#.*$/, '');
  }
  return out;
}

// .env.local sits at the root of the ebook-app checkout. A worktree has no copy, so the main checkout's is read too;
// the worktree's own wins.
export function readEnvFiles(demoDir) {
  const roots = [resolve(demoDir, '..')];
  try {
    const git = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: demoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    roots.push(dirname(git.trim()));
  } catch { /* not a git checkout: the first root is the only one */ }
  const env = {};
  for (const root of roots.reverse()) {
    const file = join(root, '.env.local');
    if (existsSync(file)) Object.assign(env, parseEnv(readFileSync(file, 'utf8')));
  }
  return env;
}

const number = (env, name) => {
  if (env[name] === undefined || env[name] === '') return undefined;
  const n = Number(env[name]);
  if (!(n >= 0)) throw new Error(`${name} must be a price in USD per million tokens, such as 0.3.`);
  return n;
};

export function aiConfig(env) {
  const provider = (env.AI_PROVIDER || 'deepseek').trim().toLowerCase();
  const base = PRESETS[provider] ?? OTHER;
  const keyName = `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;
  const format = env.AI_FORMAT || base.format;
  if (!['openai', 'anthropic'].includes(format)) throw new Error('AI_FORMAT must be openai or anthropic.');
  const baseUrl = (env.AI_BASE_URL || base.baseUrl).replace(/\/+$/, '');
  const model = env.AI_MODEL || base.model;
  if (!baseUrl) throw new Error(`For ${provider}, set AI_BASE_URL to its OpenAI-style API address in ebook-app/.env.local.`);
  if (!model) throw new Error(`For ${provider}, set AI_MODEL to the model to use in ebook-app/.env.local.`);
  const apiKey = env.AI_API_KEY || env[keyName] || '';
  if (!apiKey) throw new Error(`No API key: put ${keyName}=... in ebook-app/.env.local, then try again.`);
  const input = number(env, 'AI_PRICE_INPUT');
  const output = number(env, 'AI_PRICE_OUTPUT');
  const price = input !== undefined || output !== undefined
    ? { input: input ?? base.price?.input ?? 0, output: output ?? base.price?.output ?? 0 }
    : base.price;
  return { ...base, provider, format, baseUrl, model, apiKey, price, extraBody: base.extraBody ?? {} };
}

// USD, or null when the price is not known.
export const costUsd = (calls, price) => (price
  ? calls.reduce((s, c) => s + (c.input * price.input + c.output * price.output) / 1e6, 0)
  : null);
