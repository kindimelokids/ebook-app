/** India's offset from UTC, in minutes: the one place it is written (module map, "The time zone a version's copyright year is read in"; A24). */
const OFFSET_MINUTES = 330;
const OFFSET_TEXT = '+05:30';

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * The RFC 3339 time a maker stamps on a version as `Version.createdAt`: the instant `ms` (milliseconds since the epoch, from the
 * caller's own injected `now()`) written at India's offset, so `validate` reads the year the user saw. Whole seconds, with a
 * fraction only when `ms` has one, so the answer is always the same instant. A part of a millisecond is dropped by flooring, as a
 * `Date` keeps whole milliseconds (`0.5` is the instant `0`). A non-finite `ms`, or one whose local year is outside 0000-9999 (so
 * the text would not be RFC 3339, as with a time given in microseconds by mistake), is a programming error and throws a `RangeError`.
 */
export function versionTime(ms: number): string {
  if (!Number.isFinite(ms)) throw new RangeError(`versionTime needs a finite number of milliseconds, got ${ms}`);
  const local = new Date(Math.floor(ms) + OFFSET_MINUTES * 60_000);
  if (Number.isNaN(local.getTime())) throw new RangeError(`versionTime cannot write ${ms} as a date`);
  if (local.getUTCFullYear() < 0 || local.getUTCFullYear() > 9999) throw new RangeError(`versionTime cannot write ${ms} as a year from 0000 to 9999`);
  const date = `${String(local.getUTCFullYear()).padStart(4, '0')}-${two(local.getUTCMonth() + 1)}-${two(local.getUTCDate())}`;
  const clock = `${two(local.getUTCHours())}:${two(local.getUTCMinutes())}:${two(local.getUTCSeconds())}`;
  const fraction = local.getUTCMilliseconds() === 0 ? '' : `.${String(local.getUTCMilliseconds()).padStart(3, '0')}`;
  return `${date}T${clock}${fraction}${OFFSET_TEXT}`;
}
