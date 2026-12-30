import type { MakeRequest } from './types.ts';

const MAX_SIDE_PX = 8192;

/** Refuses a request no picture can be made for, before anything is drawn, stored or metered. */
export function checkRequest(request: MakeRequest): void {
  for (const [name, value] of [['widthPx', request.widthPx], ['heightPx', request.heightPx]] as const) {
    if (!Number.isInteger(value) || value < 1 || value > MAX_SIDE_PX) throw new RangeError(`${name} is a whole number of pixels from 1 to ${MAX_SIDE_PX}; got ${value}.`);
  }
  if (!Number.isInteger(request.attempt) || request.attempt < 1) throw new RangeError(`attempt is a whole number from 1; got ${request.attempt}.`);
}
