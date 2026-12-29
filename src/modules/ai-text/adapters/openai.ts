import { strictSchema } from '../../book-model/index.ts';
import { AiTextError, type Adapter, type AdapterAnswer, type Usage } from '../types.ts';

type Fetch = typeof globalThis.fetch;

type Reply = {
  model?: string;
  choices?: { message?: { content?: string | null; tool_calls?: { function?: { arguments?: string } }[] } }[];
  usage?: {
    prompt_tokens?: number;
    prompt_cache_hit_tokens?: number;
    prompt_cache_miss_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
  error?: { message?: string };
};

const usageOf = (reply: Reply): Usage => {
  const u = reply.usage ?? {};
  const hit = u.prompt_cache_hit_tokens ?? 0;
  return {
    input: { cacheHit: hit, cacheMiss: u.prompt_cache_miss_tokens ?? Math.max(0, (u.prompt_tokens ?? 0) - hit) },
    output: u.completion_tokens ?? 0,
    reasoning: u.completion_tokens_details?.reasoning_tokens ?? 0,
    model: reply.model ?? '',
  };
};

/**
 * The OpenAI chat-completions format: DeepSeek, OpenAI and the many APIs that copy it (ADR 0004 Decision 2).
 * Strict mode sends a strict tool call with only what strict mode accepts; JSON mode sends the full schema in the prompt.
 * Either way the caller checks the answer against the full schema. The network is injected.
 */
export function openAiAdapter(fetch: Fetch): Adapter {
  return async ({ route, prompt, schema, signal }): Promise<AdapterAnswer> => {
    const strict = route.schemaMode === 'strict';
    const system = strict
      ? 'Answer by calling the answer function.'
      : `Answer with one json object only, no other text. It must match this JSON Schema exactly:\n${JSON.stringify(schema)}`;
    const body: Record<string, unknown> = {
      model: route.model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: prompt }],
      ...(route.provider === 'deepseek' ? { thinking: { type: route.thinking ? 'enabled' : 'disabled' } } : {}),
      ...(strict
        ? {
            tools: [{ type: 'function', function: { name: 'answer', strict: true, parameters: strictSchema(schema) } }],
            tool_choice: { type: 'function', function: { name: 'answer' } },
          }
        : { response_format: { type: 'json_object' } }),
    };
    const base = strict && route.provider === 'deepseek' ? `${route.baseUrl}/beta` : route.baseUrl;
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${route.apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
    const reply = (await response.json().catch(() => ({}))) as Reply;
    if (!response.ok) throw new AiTextError('failed', `${route.provider} API error ${response.status}: ${reply.error?.message ?? 'no details given'}`);
    const message = reply.choices?.[0]?.message;
    const raw = strict ? message?.tool_calls?.[0]?.function?.arguments : message?.content;
    if (typeof raw !== 'string') return { raw: '', usage: usageOf(reply), problem: `the ${route.provider} answer had no ${strict ? 'tool call' : 'content'}` };
    return { raw, usage: usageOf(reply) };
  };
}
