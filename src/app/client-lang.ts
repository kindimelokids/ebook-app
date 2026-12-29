import { pickLang, type Lang } from '../modules/languages/index.ts';

/**
 * The language of a page that is drawn in the browser, where no request is at hand: the language the layout gave the page,
 * else the `lang` cookie, else the browser's list. An error page is such a page, and its words come from `languages` too.
 */
export function clientLang(): Lang {
  const cookie = /(?:^|;\s*)lang=([^;]*)/.exec(document.cookie)?.[1];
  return pickLang({
    account: document.documentElement.lang || undefined,
    chosen: cookie,
    accept: typeof navigator === 'undefined' ? undefined : navigator.languages.join(','),
  });
}
