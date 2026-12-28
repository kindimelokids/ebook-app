// The Anthropic Messages API (Claude, or any service that copies it). Plain fetch: the app repo takes no new dependency without an ADR.
export const MODEL = 'claude-sonnet-5-5';
const RETRY = new Set([408, 429, 500, 502, 503, 504, 529]);
const ATTEMPTS = 4;

export class ClaudeClient {
  #key;
  #fetch;
  #wait;

  constructor({ apiKey, model = MODEL, baseUrl = 'https://api.anthropic.com', fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    if (!apiKey) throw new Error('No API key: put ANTHROPIC_API_KEY=... in ebook-app/.env.local, then try again.');
    this.model = model;
    this.baseUrl = baseUrl;
    this.#key = apiKey;
    this.#fetch = fetch;
    this.#wait = wait;
    this.calls = []; // every answered call: { label, input, output }
  }

  async json({ label, system, prompt, schema, effort = 'low' }) {
    const response = await this.#send(JSON.stringify({
      model: this.model,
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
      throw Object.assign(new Error(`the answer for ${label} was not valid JSON`), { retryable: true });
    }
  }

  async #send(body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      let problem;
      try {
        response = await this.#fetch(`${this.baseUrl}/v1/messages`, {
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
