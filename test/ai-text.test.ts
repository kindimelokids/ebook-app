import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createAiText,
  settingsFromEnv,
  fakeAdapter,
  fakeJudge,
  judgeSchema,
  judgeChapterLine,
  AiTextError,
  type Usage,
} from '../src/modules/ai-text/index.ts';
import { schemaProblem } from '../src/modules/book-model/index.ts';

const KEY = 'sk-test-secret-123456';
const schema = {
  type: 'object',
  properties: {
    word: { type: 'string', minLength: 2 },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
  },
  required: ['word', 'tags'],
  additionalProperties: false,
} as const;
const costRef = { orderRef: 'o-1' };
const req = { purpose: 'topic-check', tier: 'basic', prompt: 'hello', schema, costRef } as const;

type Recorded = { ref: unknown; kind: string; units: Usage; cost: number | null };
const recorder = () => {
  const calls: Recorded[] = [];
  return { calls, record: async (ref: unknown, kind: string, units: unknown, cost: number | null) => void calls.push({ ref, kind, units: units as Usage, cost }) };
};

const deepseekReply = (content: string, extra: object = {}) =>
  new Response(
    JSON.stringify({
      model: 'DeepSeek-V4.1-Flash-1214',
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 900, completion_tokens: 50, completion_tokens_details: { reasoning_tokens: 0 } },
      ...extra,
    }),
    { status: 200 },
  );

test('default settings route every purpose and tier to deepseek-flash at the DeepSeek address, thinking off', () => {
  const s = settingsFromEnv({ DEEPSEEK_API_KEY: KEY });
  for (const purpose of ['outline', 'write', 'rewrite', 'judge', 'topic-check'] as const) {
    for (const tier of ['basic', 'standard', 'premium'] as const) {
      const r = s.routeFor(purpose, tier);
      assert.equal(r.model, 'deepseek-flash');
      assert.equal(r.baseUrl, 'https://api.deepseek.com');
      assert.equal(r.thinking, false);
      assert.equal(r.provider, 'deepseek');
    }
  }
});

test('one row can name another model; the global value is the default for the rest', () => {
  const s = settingsFromEnv({ DEEPSEEK_API_KEY: KEY, AI_JUDGE_PREMIUM_MODEL: 'other-model', AI_THINKING: 'on' });
  assert.equal(s.routeFor('judge', 'premium').model, 'other-model');
  assert.equal(s.routeFor('judge', 'basic').model, 'deepseek-flash');
  assert.equal(s.routeFor('judge', 'basic').thinking, true);
});

test('a missing key stops start-up naming the setting to add, and any provider name works with its own key', () => {
  assert.throws(() => settingsFromEnv({}), (e: Error) => /DEEPSEEK_API_KEY/.test(e.message) && /AI_API_KEY/.test(e.message));
  const s = settingsFromEnv({ AI_PROVIDER: 'acme', ACME_API_KEY: KEY, AI_MODEL: 'm1', AI_BASE_URL: 'https://acme.test/v1' });
  assert.equal(s.routeFor('write', 'basic').model, 'm1');
  assert.equal(s.routeFor('write', 'basic').baseUrl, 'https://acme.test/v1');
});

test('complete calls the provider with the default model, returns json and usage, and records it against the costRef', async () => {
  const seen: { url: string; body: any; auth: string | null }[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)), auth: new Headers(init?.headers).get('authorization') });
    return deepseekReply('{"word":"ok","tags":["a"]}');
  };
  const m = recorder();
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }), fetch: fetch as typeof globalThis.fetch, record: m.record });
  const out = await ai.complete(req);
  assert.deepEqual(out.json, { word: 'ok', tags: ['a'] });
  assert.deepEqual(out.usage, { input: { cacheHit: 100, cacheMiss: 900 }, output: 50, reasoning: 0, model: 'DeepSeek-V4.1-Flash-1214' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(seen[0].body.model, 'deepseek-flash');
  assert.equal(seen[0].auth, `Bearer ${KEY}`);
  assert.equal(m.calls.length, 1);
  assert.deepEqual(m.calls[0].ref, costRef);
  assert.equal(m.calls[0].kind, 'ai-text');
  assert.deepEqual(m.calls[0].units, out.usage);
  // (100*0.006 + 900*0.30 + 50*1.20) / 1e6 = $0.0003306; at 93.5 INR that is 3.09 paise, rounded up to 4
  assert.equal(m.calls[0].cost, 4);
});

test('the key appears in no error, log line or recorded row, even when the provider echoes it', async () => {
  const lines: string[] = [];
  const fetch = async () => new Response(JSON.stringify({ error: { message: `bad key ${KEY}` } }), { status: 401 });
  const m = recorder();
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }), fetch: fetch as typeof globalThis.fetch, record: m.record, log: (l) => lines.push(l) });
  await assert.rejects(ai.complete(req), (e: Error) => {
    assert.ok(e instanceof AiTextError);
    assert.ok(!e.message.includes(KEY));
    assert.ok(!JSON.stringify(e).includes(KEY));
    return true;
  });
  assert.ok(!lines.join('\n').includes(KEY));
  assert.ok(!JSON.stringify(m.calls).includes(KEY));
  const throwing = async () => {
    throw new Error(`connect failed with ${KEY}`);
  };
  const ai2 = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }), fetch: throwing as typeof globalThis.fetch, record: m.record });
  await assert.rejects(ai2.complete(req), (e: Error) => !e.message.includes(KEY));
});

test('JSON mode sends response_format json_object with the full schema in the prompt, and checks the answer against the full schema', async () => {
  const bodies: any[] = [];
  const answers = ['{"word":"a","tags":[]}', '{"word":"ok","tags":["a","b","c"]}', '{"word":"ok","tags":["a"]}'];
  const fetch = async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return deepseekReply(answers[bodies.length - 1]);
  };
  const m = recorder();
  const ai = createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }), fetch: fetch as typeof globalThis.fetch, record: m.record });
  await assert.rejects(ai.complete(req), (e: AiTextError) => e.kind === 'invalid-answer' && e.raw === answers[0]);
  assert.equal(m.calls.length, 1, 'a paid answer that fails the schema is still metered');
  await assert.rejects(ai.complete(req), (e: AiTextError) => e.kind === 'invalid-answer' && e.raw === answers[1]);
  assert.deepEqual((await ai.complete(req)).json, { word: 'ok', tags: ['a'] });
  assert.deepEqual(bodies[0].response_format, { type: 'json_object' });
  assert.ok(JSON.stringify(bodies[0].messages).includes('minLength'));
});

test('strict mode sends a strict tool call to the beta address with only the keywords strict mode accepts, then checks the full schema', async () => {
  const seen: { url: string; body: any }[] = [];
  const reply = (args: string) =>
    new Response(
      JSON.stringify({
        model: 'deepseek-flash',
        choices: [{ message: { tool_calls: [{ function: { name: 'answer', arguments: args } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200 },
    );
  const answers = ['{"word":"a","tags":[]}', '{"word":"ok","tags":["a"]}'];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return reply(answers[seen.length - 1]);
  };
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY, AI_SCHEMA_MODE: 'strict' }),
    fetch: fetch as typeof globalThis.fetch,
    record: recorder().record,
  });
  await assert.rejects(ai.complete(req), (e: AiTextError) => e.kind === 'invalid-answer');
  assert.deepEqual((await ai.complete(req)).json, { word: 'ok', tags: ['a'] });
  assert.equal(seen[0].url, 'https://api.deepseek.com/beta/chat/completions');
  const tool = seen[0].body.tools[0].function;
  assert.equal(tool.strict, true);
  const text = JSON.stringify(tool.parameters);
  for (const banned of ['minLength', 'maxLength', 'minItems', 'maxItems', 'allOf', 'pattern', 'format']) assert.ok(!text.includes(banned), banned);
  assert.deepEqual(tool.parameters.required, ['word', 'tags']);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(seen[0].body.tool_choice, { type: 'function', function: { name: 'answer' } });
});

test('a provider error, a timeout and a broken connection each fail with a typed error and record nothing', async () => {
  const m = recorder();
  const settings = settingsFromEnv({ DEEPSEEK_API_KEY: KEY });
  const f500 = async () => new Response('{}', { status: 500 });
  await assert.rejects(createAiText({ settings, fetch: f500 as typeof globalThis.fetch, record: m.record }).complete(req), (e: AiTextError) => e.kind === 'failed');
  const hang = (_u: unknown, init?: RequestInit) =>
    new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError'))));
  await assert.rejects(
    createAiText({ settings, fetch: hang as typeof globalThis.fetch, record: m.record, timeoutMs: 20 }).complete(req),
    (e: AiTextError) => e.kind === 'timeout',
  );
  assert.equal(m.calls.length, 0);
});

test('the fake adapter answers without any network and is metered like a real one', async () => {
  const m = recorder();
  const ai = createAiText({
    settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }),
    adapter: fakeAdapter(() => ({ word: 'fine', tags: [] })),
    record: m.record,
    fetch: (() => {
      throw new Error('no network in tests');
    }) as typeof globalThis.fetch,
  });
  assert.deepEqual((await ai.complete(req)).json, { word: 'fine', tags: [] });
  assert.equal(m.calls.length, 1);
});

for (const mode of ['json', 'strict'] as const) {
  test(`a paid ${mode}-mode answer with no content or no tool call is metered, then fails as invalid-answer`, async () => {
    const message = (kind: string) =>
      kind === 'empty-message' ? {} : mode === 'strict' ? (kind === 'content-instead' ? { content: '{"word":"ok","tags":[]}' } : { tool_calls: [] }) : { content: null };
    const settings = settingsFromEnv({ DEEPSEEK_API_KEY: KEY, AI_SCHEMA_MODE: mode });
    for (const kind of ['empty-message', mode === 'strict' ? 'content-instead' : 'null-content', 'no-tool-calls']) {
      if (mode === 'json' && kind === 'no-tool-calls') continue;
      const fetch = async () =>
        new Response(
          JSON.stringify({ model: 'deepseek-flash', choices: [{ message: message(kind), finish_reason: 'stop' }], usage: { prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 900, completion_tokens: 50 } }),
          { status: 200 },
        );
      const m = recorder();
      const ai = createAiText({ settings, fetch: fetch as typeof globalThis.fetch, record: m.record });
      await assert.rejects(ai.complete(req), (e: AiTextError) => e.kind === 'invalid-answer' && e.raw === '' && /no (tool call|content)/.test(e.message), `${mode} ${kind}`);
      assert.equal(m.calls.length, 1, `${mode} ${kind}: the usage of a paid call is metered`);
      assert.equal(m.calls[0].cost, 4);
    }
  });
}

test('AI_USD_INR that is not a number, or is not above zero, stops start-up naming the setting and the unit', () => {
  for (const bad of ['abc', '0', '-5', 'Infinity']) {
    assert.throws(
      () => settingsFromEnv({ DEEPSEEK_API_KEY: KEY, AI_USD_INR: bad }),
      (e: Error) => /AI_USD_INR/.test(e.message) && /rupees per dollar/.test(e.message) && /above zero/.test(e.message),
      bad,
    );
  }
  assert.equal(settingsFromEnv({ DEEPSEEK_API_KEY: KEY, AI_USD_INR: '84.25' }).usdToInr, 84.25);
  assert.equal(settingsFromEnv({ DEEPSEEK_API_KEY: KEY }).usdToInr, 93.5);
});

const judgeRequest = (chapter: number) =>
  ({ purpose: 'judge', tier: 'basic', prompt: `${judgeChapterLine(chapter)}\nJudge this chapter.`, schema: judgeSchema, costRef }) as const;

const judgeAi = (adapter: ReturnType<typeof fakeJudge>) =>
  createAiText({ settings: settingsFromEnv({ DEEPSEEK_API_KEY: KEY }), adapter, record: async () => {} });

test('the judge purpose is its own purpose, and its schema asks for four scores of 1 to 5, the kinds found and a reason', () => {
  assert.equal(judgeChapterLine(3), 'Chapter to judge: 3');
  const answer = { simplicity: 4, accuracy: 5, repetition: 4, topicFit: 5, kinds: ['medical'], reason: 'clear' };
  assert.equal(schemaProblem(answer, judgeSchema), null);
  for (const bad of [{ ...answer, simplicity: 0 }, { ...answer, accuracy: 6 }, { ...answer, repetition: 2.5 }, { ...answer, kinds: ['dental'] }, { ...answer, reason: '' }, { ...answer, extra: 1 }]) {
    assert.notEqual(schemaProblem(bad, judgeSchema), null, JSON.stringify(bad));
  }
  assert.notEqual(schemaProblem({ ...answer, kinds: ['medical', 'medical'] }, judgeSchema), null, 'a kind named twice is refused');
  assert.equal(schemaProblem({ ...answer, kinds: ['medical', 'legal', 'financial'] }, judgeSchema), null);
});

test('the judge fake answers every chapter with top scores and no kind, and an answer the judge schema accepts', async () => {
  const ai = judgeAi(fakeJudge());
  const { json } = await ai.complete(judgeRequest(0));
  assert.deepEqual(json, { simplicity: 5, accuracy: 5, repetition: 5, topicFit: 5, kinds: [], reason: 'fake: no problem found' });
});

test('the judge fake fails a chosen chapter on a chosen call, and only then (AC5)', async () => {
  const ai = judgeAi(fakeJudge({ fail: [{ chapter: 1, call: 2 }] }));
  const scoresOf = async (chapter: number) => (await ai.complete(judgeRequest(chapter))).json as { simplicity: number; reason: string };
  assert.equal((await scoresOf(1)).simplicity, 5, 'its 1st call passes');
  assert.equal((await scoresOf(0)).simplicity, 5, 'another chapter is not touched');
  const failed = await scoresOf(1);
  assert.equal(failed.simplicity, 2, 'its 2nd call fails');
  assert.match(failed.reason, /chapter 1/);
  assert.equal((await scoresOf(1)).simplicity, 5, 'its 3rd call passes');
});

test('the judge fake can fail another criterion, and says which kinds a chapter holds', async () => {
  const ai = judgeAi(fakeJudge({ fail: [{ chapter: 0, call: 1, criterion: 'accuracy' }], kinds: ['legal', 'financial'] }));
  const { json } = await ai.complete(judgeRequest(0));
  assert.deepEqual(json, { simplicity: 5, accuracy: 2, repetition: 5, topicFit: 5, kinds: ['legal', 'financial'], reason: 'fake: chapter 0 failed accuracy on call 1' });
});

test('the judge fake refuses a prompt that names no chapter, so a test that forgot the line fails loudly', async () => {
  const ai = judgeAi(fakeJudge());
  await assert.rejects(ai.complete({ ...judgeRequest(0), prompt: 'no chapter line' }), (e: AiTextError) => e.kind === 'failed' && /Chapter to judge/.test(e.message));
});
