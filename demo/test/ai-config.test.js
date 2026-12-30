import test from 'node:test';
import assert from 'node:assert/strict';
import { aiConfig, costUsd, parseEnv } from '../src/ai-config.js';

test('with no AI_PROVIDER, DeepSeek is used, with its own key', () => {
  const c = aiConfig({ DEEPSEEK_API_KEY: 'k1' });
  assert.equal(c.provider, 'deepseek');
  assert.equal(c.format, 'openai');
  assert.equal(c.baseUrl, 'https://api.deepseek.com');
  assert.equal(c.model, 'deepseek-flash');
  assert.equal(c.apiKey, 'k1');
  assert.equal(c.jsonMode, 'json_object');
  assert.deepEqual(c.extraBody, { thinking: { type: 'disabled' } });
});

test('Anthropic keeps Sonnet 5.5 and its price', () => {
  const c = aiConfig({ AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k2' });
  assert.equal(c.format, 'anthropic');
  assert.equal(c.model, 'claude-sonnet-5-5');
  assert.deepEqual(c.price, { input: 2, output: 10 });
  assert.equal(c.apiKey, 'k2');
});

test('every setting can be overridden, and AI_API_KEY wins over the named key', () => {
  const c = aiConfig({ AI_PROVIDER: 'deepseek', AI_MODEL: 'deepseek-v4-pro', AI_PRICE_INPUT: '1.32', AI_PRICE_OUTPUT: '3.96', DEEPSEEK_API_KEY: 'a', AI_API_KEY: 'b' });
  assert.equal(c.model, 'deepseek-v4-pro');
  assert.deepEqual(c.price, { input: 1.32, output: 3.96 });
  assert.equal(c.apiKey, 'b');
});

test('OpenAI needs a model named, since none is assumed', () => {
  assert.throws(() => aiConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k' }), /AI_MODEL/);
  const c = aiConfig({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k', AI_MODEL: 'some-model' });
  assert.equal(c.baseUrl, 'https://api.openai.com/v1');
  assert.equal(c.jsonMode, 'json_schema');
  assert.equal(c.price, null);
});

test('any other OpenAI-style provider works from a URL, a model and a key', () => {
  assert.throws(() => aiConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'k' }), /AI_BASE_URL/);
  const c = aiConfig({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'k', AI_BASE_URL: 'https://example.test/v1/', AI_MODEL: 'm' });
  assert.equal(c.format, 'openai');
  assert.equal(c.baseUrl, 'https://example.test/v1');
  assert.equal(c.apiKey, 'k');
});

test('a missing key names the variable to set', () => {
  assert.throws(() => aiConfig({}), /DEEPSEEK_API_KEY/);
  assert.throws(() => aiConfig({ AI_PROVIDER: 'anthropic' }), /ANTHROPIC_API_KEY/);
});

test('a bad format or price is refused', () => {
  assert.throws(() => aiConfig({ DEEPSEEK_API_KEY: 'k', AI_FORMAT: 'soap' }), /AI_FORMAT/);
  assert.throws(() => aiConfig({ DEEPSEEK_API_KEY: 'k', AI_PRICE_INPUT: 'cheap' }), /AI_PRICE_INPUT/);
});

test('cost follows the price, and is unknown without one', () => {
  assert.equal(costUsd([{ input: 1_000_000, output: 0 }], { input: 2, output: 10 }), 2);
  assert.equal(costUsd([{ input: 0, output: 100_000 }, { input: 500_000, output: 0 }], { input: 2, output: 10 }), 2);
  assert.equal(costUsd([{ input: 5, output: 5 }], null), null);
});

test('the env file reader takes quotes, comments and export', () => {
  assert.deepEqual(parseEnv('# c\nexport A="x"\nB=y\n\nC=\'z\'\n'), { A: 'x', B: 'y', C: 'z' });
});

test('an inline comment is not part of the value, a # inside a value or a quote is', () => {
  const env = parseEnv([
    'A=sk-123 # demo', 'B="x # y" # note', "C='z'  # note", 'D=a#b', 'E= # nothing', 'F=sk-9\t# tab', 'G="it\'s"',
  ].join('\n'));
  assert.deepEqual(env, { A: 'sk-123', B: 'x # y', C: 'z', D: 'a#b', E: '', F: 'sk-9', G: "it's" });
});
