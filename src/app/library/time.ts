import type { Lang } from '../../modules/languages/index.ts';

/** The locale each offered language writes its dates in. */
const LOCALE: Record<Lang, string> = { en: 'en-GB', hi: 'hi-IN' };

/**
 * A time (ISO 8601) as the page's language writes it: day, short month, year and a 24-hour clock, in `timeZone` (an IANA name), or in
 * the runtime's own zone when none is given: the browser's, where the page is read.
 */
export function formatTime(iso: string, lang: Lang, timeZone?: string): string {
  return new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso));
}

/** A list of words joined as the page's language joins them ("legal and financial"). */
export function joinWords(words: string[], lang: Lang): string {
  return new Intl.ListFormat(LOCALE[lang], { type: 'conjunction' }).format(words);
}
