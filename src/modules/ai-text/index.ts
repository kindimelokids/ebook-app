import { record as meteringRecord, type CostRef } from '../metering/index.ts';
import { schemaProblem, strictSchema, unsupportedKeyword } from '../book-model/index.ts';
import { openAiAdapter } from './adapters/openai.ts';
import type { AiSettings } from './settings.ts';
import { AiTextError, type Adapter, type CompleteRequest, type CompleteResult, type Route, type Usage } from './types.ts';

export { settingsFromEnv } from './settings.ts';
export type { AiSettings, Env } from './settings.ts';
export { fakeAdapter, fakeJudge } from './adapters/fake.ts';
export type { FakeJudgeOptions } from './adapters/fake.ts';
export { JUDGE_CRITERIA, judgeChapterLine, judgeSchema } from './judge.ts';
export type { JudgeAnswer, JudgeCriterion, JudgeKind } from './judge.ts';
export { AiTextError } from './types.ts';
export type { Adapter, AdapterRequest, CompleteRequest, CompleteResult, FailureKind, JsonSchema, Purpose, Tier, Usage } from './types.ts';

export type AiText = { complete: (request: CompleteRequest) => Promise<CompleteResult> };

export type AiTextOptions = {
  settings: AiSettings;
  /** Replaces the OpenAI-format adapter; tests pass `fakeAdapter`. */
  adapter?: Adapter;
  fetch?: typeof globalThis.fetch;
  record?: (ref: CostRef, kind: string, units: object, costMinor: number | null) => Promise<void>;
  /** Where a failure is told, one line, with no key in it. */
  log?: (line: string) => void;
  timeoutMs?: number;
};

/**
 * A call's cost in whole paise, rounded up: `metering_usage.cost_minor` is an integer, and its module is not this one's to change.
 * The error is under 1 paisa per call and always on the high side, so a book is never under-reported: 40 text calls overstate
 * it by at most Rs 0.40, against a mean Basic text cost of about Rs 5.79 (ADR 0004).
 */
const costMinor = (route: Route, usage: Usage, usdToInr: number): number | null => {
  if (!route.price) return null;
  const usd = (usage.input.cacheHit * route.price.cached + usage.input.cacheMiss * route.price.input + usage.output * route.price.output) / 1e6;
  return Math.ceil(usd * usdToInr * 100 - 1e-9);
};

/** The text-AI port: a prompt and a schema in, valid JSON and its usage out, every call metered against `costRef`. */
export function createAiText(options: AiTextOptions): AiText {
  const { settings, timeoutMs = 120_000, log = () => {} } = options;
  const adapter = options.adapter ?? openAiAdapter(options.fetch ?? globalThis.fetch);
  const record = options.record ?? meteringRecord;

  const complete = async (request: CompleteRequest): Promise<CompleteResult> => {
    // A keyword the check cannot enforce is the caller's bug: found before any paid call, never as a silently unchecked answer.
    const unsupported = unsupportedKeyword(request.schema);
    if (unsupported) throw new Error(`ai-text ${request.purpose}: ${unsupported}.`);
    const route = settings.routeFor(request.purpose, request.tier);
    // Strict mode cannot send a schema that reaches itself: that too is the caller's bug, found before any paid call.
    if (route.schemaMode === 'strict') {
      try {
        strictSchema(request.schema);
      } catch (e) {
        throw new Error(`ai-text ${request.purpose}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const signal = AbortSignal.timeout(timeoutMs);
    const scrub = (text: string) => text.replaceAll(route.apiKey, '***');
    const fail = (e: unknown): never => {
      if (e instanceof AiTextError && e.kind === 'invalid-answer') throw e;
      const message = scrub(e instanceof Error ? e.message : String(e));
      const error = signal.aborted
        ? new AiTextError('timeout', `the ${route.provider} answer for ${request.purpose} took longer than ${timeoutMs} ms`)
        : new AiTextError('failed', message);
      log(`ai-text ${request.purpose}: ${error.message}`);
      throw error;
    };

    let answer;
    try {
      answer = await adapter({ ...request, route, signal });
    } catch (e) {
      return fail(e);
    }
    // An answer that fails the schema was still paid for, so it is metered before it is checked.
    await record(request.costRef, 'ai-text', answer.usage, costMinor(route, answer.usage, settings.usdToInr));
    if (answer.problem) throw new AiTextError('invalid-answer', answer.problem, answer.raw);
    let json: unknown;
    try {
      json = JSON.parse(answer.raw);
    } catch {
      throw new AiTextError('invalid-answer', `the answer for ${request.purpose} was not valid JSON`, answer.raw);
    }
    const problem = schemaProblem(json, request.schema);
    if (problem) throw new AiTextError('invalid-answer', `in the answer for ${request.purpose}, ${problem}`, answer.raw);
    return { json, usage: answer.usage };
  };

  return { complete };
}
