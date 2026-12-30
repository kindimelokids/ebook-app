import { setTimeout as sleep } from 'node:timers/promises';
import { checkRequest } from '../../request.ts';
import type { Adapter } from '../../types.ts';
import { drawPicture, undrawable } from './draw.ts';

export const MODEL = 'placeholder-1';

export type FakeOptions = {
  model?: string;
  /** How long to wait before answering: a local run can then reach the 5-minute notice (IMAGE_PLACEHOLDER_DELAY_MS). */
  delayMs?: number;
  /** The places to fail, each on its attempt, for a test that needs a picture that cannot be made. */
  failOn?: { placeRef: string; attempt: number }[];
};

/**
 * The placeholder adapter, and the image port's fake (ADR 0005 Decision 1): it draws every picture itself, on this machine, with no account,
 * key or network call, and marks it `standIn`.
 */
export function fakeAdapter(options: FakeOptions = {}): Adapter {
  const failOn = options.failOn ?? [];
  return {
    model: options.model ?? MODEL,
    async make({ preset, request }) {
      checkRequest(request);
      if (options.delayMs) await sleep(options.delayMs);
      if (failOn.some((f) => f.placeRef === request.placeRef && f.attempt === request.attempt)) {
        return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: 'the test fake was told to fail this place on this attempt' } };
      }
      const why = undrawable(request);
      if (why) return { ok: false, failure: { kind: 'failed', placeRef: request.placeRef, attempt: request.attempt, reason: why } };
      return { ok: true, bytes: await drawPicture({ preset, request }), standIn: true };
    },
  };
}
