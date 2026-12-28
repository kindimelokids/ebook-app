// Any API in the OpenAI chat-completions format: DeepSeek, OpenAI, and the many that copy it. Plain fetch, no dependency.
// Same interface as ClaudeClient: json({ label, system, prompt, schema }) and calls[].
import { schemaProblem } from './schema-check.js';

const RETRY = new Set([408, 429, 500, 502, 503, 504, 529]);
const ATTEMPTS = 4;
const MAX_TOKENS = 32000;

const answerError = (message) => Object.assign(new Error(message), { retryable: true });

export class OpenAIClient {
  #key;
  #fetch;
  #wait;

  constructor({ provider, baseUrl, model, apiKey, jsonMode = 'json_object', maxTokensField = 'max_tokens', extraBody = {},
    fetch = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    if (!apiKey) throw new Error(`No API key for ${provider}.`);
    Object.assign(this, { provider, baseUrl, model, jsonMode, maxTokensField, extraBody });
    this.#key = apiKey;
    this.#fetch = fetch;
    this.#wait = wait;
    this.calls = []; // every answered call: { label, input, output }
  }

  async json({ label, system, prompt, schema }) {
    // JSON mode needs the word "json" and the wanted shape in the prompt; a real schema mode gets the schema itself.
    const shape = this.jsonMode === 'json_schema'
      ? `\n\nAnswer with json only.`
      : `\n\nAnswer with one json object only, no other text. It must match this JSON Schema exactly:\n${JSON.stringify(schema)}`;
    const response_format = this.jsonMode === 'json_schema'
      ? { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema } }
      : { type: 'json_object' };
    const response = await this.#send(JSON.stringify({
      ...this.extraBody,
      model: this.model,
      [this.maxTokensField]: MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      response_format,
      messages: [{ role: 'system', content: system + shape }, { role: 'user', content: prompt }],
    }));
    const { text, finish, usage, error } = await readStream(response);
    this.calls.push({ label, input: usage.input, output: usage.output });
    if (error) throw new Error(`${this.provider} API error while writing ${label}: ${error}`);
    if (!finish) throw new Error(`The ${this.provider} answer for ${label} ended early.`);
    if (finish !== 'stop') throw new Error(`${this.provider} did not finish ${label} (${finish}).`);
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw answerError(`the answer for ${label} was not valid JSON`);
    }
    const problem = schemaProblem(value, schema);
    if (problem) throw answerError(`in the answer for ${label}, ${problem}`);
    return value;
  }

  async #send(body) {
    for (let attempt = 1; ; attempt++) {
      let response;
      let problem;
      try {
        response = await this.#fetch(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${this.#key}` },
          body,
          signal: AbortSignal.timeout(10 * 60_000),
        });
        if (response.ok) return response;
        const detail = await response.json().catch(() => ({}));
        problem = `${this.provider} API error ${response.status}: ${detail.error?.message ?? 'no details given'}`;
      } catch (e) {
        problem = `Could not reach the ${this.provider} API: ${e.cause?.code ?? e.message}`;
      }
      if (attempt === ATTEMPTS || (response && !RETRY.has(response.status))) throw new Error(problem.replaceAll(this.#key, '***'));
      const after = Number(response?.headers.get('retry-after'));
      await this.#wait(after > 0 ? Math.min(after, 60) * 1000 : 1000 * 2 ** attempt);
    }
  }
}

async function readStream(response) {
  const out = { text: '', finish: null, usage: { input: 0, output: 0 }, error: null };
  const take = (line) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const e = JSON.parse(data);
    if (e.error) out.error = e.error.message ?? 'unknown';
    const choice = e.choices?.[0];
    if (choice?.delta?.content) out.text += choice.delta.content;
    if (choice?.finish_reason) out.finish = choice.finish_reason;
    if (e.usage) out.usage = { input: e.usage.prompt_tokens ?? 0, output: e.usage.completion_tokens ?? 0 };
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
