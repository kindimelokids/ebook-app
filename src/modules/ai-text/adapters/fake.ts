import type { Adapter, AdapterRequest } from '../types.ts';

/**
 * An adapter for tests: `answer` gets the request and returns the answer, an object (sent as JSON) or a string (sent as is).
 * It may throw or wait on `signal`. No network.
 */
export function fakeAdapter(answer: (request: AdapterRequest) => unknown): Adapter {
  return async (request) => {
    const value = await answer(request);
    return {
      raw: typeof value === 'string' ? value : JSON.stringify(value),
      usage: { input: { cacheHit: 0, cacheMiss: request.prompt.length }, output: 1, reasoning: 0, model: 'fake' },
    };
  };
}
