import type { JsonSchema } from '../book-model/index.ts';
import type { CostRef } from '../metering/index.ts';

export type Purpose = 'outline' | 'write' | 'rewrite' | 'judge' | 'topic-check';
export type Tier = 'basic' | 'standard' | 'premium';
export type { JsonSchema };

/** What a call used, the same for every provider. `model` is the id the provider says it served, '' when it says none. */
export type Usage = { input: { cacheHit: number; cacheMiss: number }; output: number; reasoning: number; model: string };

export type CompleteRequest = { purpose: Purpose; tier: Tier; prompt: string; schema: JsonSchema; costRef: CostRef };
export type CompleteResult = { json: unknown; usage: Usage };

/** USD per million tokens. */
export type Price = { input: number; cached: number; output: number };

/** One resolved routing row: where a purpose and tier go. */
export type Route = {
  provider: string;
  model: string;
  baseUrl: string;
  thinking: boolean;
  schemaMode: 'json' | 'strict';
  price: Price | null;
  apiKey: string;
};

/**
 * What an adapter hands back: the answer text as the provider gave it, unchecked, and the usage. A paid answer that holds no text
 * comes back with `problem` set (and `raw` empty), so its usage is still metered before it fails as `invalid-answer`.
 */
export type AdapterAnswer = { raw: string; usage: Usage; problem?: string };
export type AdapterRequest = CompleteRequest & { route: Route; signal: AbortSignal };
export type Adapter = (request: AdapterRequest) => Promise<AdapterAnswer>;

export type FailureKind = 'failed' | 'timeout' | 'invalid-answer';

/** The one error `complete` throws. `raw` is the provider's text for an `invalid-answer`, kept for the caller's retry. */
export class AiTextError extends Error {
  readonly kind: FailureKind;
  readonly raw?: string;
  constructor(kind: FailureKind, message: string, raw?: string) {
    super(message);
    this.name = 'AiTextError';
    this.kind = kind;
    this.raw = raw;
  }
}
