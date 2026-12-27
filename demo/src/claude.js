// The only file that knows the Anthropic API. Plain fetch: the app repo takes no new dependency without an ADR.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const MODEL = 'claude-sonnet-5-5';
// USD per million tokens, https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-27).
const PRICE = { input: 2, output: 10 };
const RETRY = new Set([408, 429, 500, 502, 503, 504, 529]);
const ATTEMPTS = 4;

export const costUsd = (calls) => calls.reduce((s, c) => s + (c.input * PRICE.input + c.output * PRICE.output) / 1e6, 0);

export function parseEnv(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

// .env.local sits at the root of the ebook-app checkout. A worktree has no copy, so look in the main checkout too.
export function readApiKey(demoDir) {
  const roots = [resolve(demoDir, '..')];
  try {
    const git = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: demoDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    roots.push(dirname(git.trim()));
  } catch { /* not a git checkout: the first root is the only one */ }
  for (const root of roots) {
    const file = join(root, '.env.local');
    if (existsSync(file)) {
      const key = parseEnv(readFileSync(file, 'utf8')).ANTHROPIC_API_KEY;
      if (key) return key;
    }
  }
  return '';
}

export class ClaudeClient {
  #key;
  #fetch;
  #wait;

  constructor({ apiKey, fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    if (!apiKey) throw new Error('No API key: put ANTHROPIC_API_KEY=... in ebook-app/.env.local, then try again.');
    this.#key = apiKey;
    this.#fetch = fetch;
    this.#wait = wait;
    this.calls = []; // every answered call: { label, input, output }
  }

  async json({ label, system, prompt, schema, effort = 'low' }) {
    const response = await this.#send(JSON.stringify({
      model: MODEL,
      max_tokens: 32000,
      stream: true,
      system,
      messages: [{ role: 'user', content: prompt }],
      output_config: { effort, format: { type: 'json_schema', schema } },
    }));
    const { text, stop, usage, error } = await readStream(response);
    this.calls.push({ label, input: usage.input, output: usage.output });
    if (error) throw new Error(`Claude API error while writing ${label}: ${error}`);
    if (!stop) throw new Error(`Claude's answer for ${label} ended early.`);
    if (stop !== 'end_turn') throw new Error(`Claude did not finish ${label} (${stop}).`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Claude's answer for ${label} was not valid JSON.`);
    }
  }

  async #send(body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      let problem;
      try {
        response = await this.#fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': this.#key, 'anthropic-version': '2026-10-21' },
          body,
          signal: AbortSignal.timeout(10 * 60_000),
        });
        if (response.ok) return response;
        const detail = await response.json().catch(() => ({}));
        problem = `Claude API error ${response.status}: ${detail.error?.message ?? 'no details given'}`;
      } catch (e) {
        problem = `Could not reach the Claude API: ${e.cause?.code ?? e.message}`;
      }
      if (attempt === ATTEMPTS || (response && !RETRY.has(response.status))) throw new Error(problem);
      const after = Number(response?.headers.get('retry-after'));
      await this.#wait(after > 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** attempt);
    }
  }
}

async function readStream(response) {
  const out = { text: '', stop: null, usage: { input: 0, output: 0 }, error: null };
  const take = (line) => {
    if (!line.startsWith('data:')) return;
    const e = JSON.parse(line.slice(5));
    if (e.type === 'message_start') {
      const u = e.message.usage;
      out.usage = { input: u.input_tokens ?? 0, output: u.output_tokens ?? 0 };
    } else if (e.type === 'content_block_delta' && e.delta.type === 'text_delta') out.text += e.delta.text;
    else if (e.type === 'message_delta') {
      out.stop = e.delta.stop_reason;
      out.usage.output = e.usage?.output_tokens ?? out.usage.output;
    } else if (e.type === 'error') out.error = e.error?.message ?? 'unknown';
  };
  let rest = '';
  const decoder = new TextDecoder();
  try {
    for await (const chunk of response.body) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
      rest = lines.pop();
      lines.forEach(take);
    }
    take(rest);
  } catch (e) {
    out.error = `the connection broke (${e.cause?.code ?? e.message})`;
  }
  return out;
}
