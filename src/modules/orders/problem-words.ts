import { t, type Lang } from '../languages/index.ts';
import { MIN_PAGES, type Problem } from './form-model.ts';

/** The page-count sentence a page-count problem ends with: the tier's range ("Basic: 24 to 50 pages"), or the least when no tier gives one. */
const rangeSentence = (p: Extract<Problem, { field: 'pages'; range: unknown }>, lang: Lang): string =>
  p.range === null || p.tier === null
    ? t('form.error.pages.min', lang, { min: MIN_PAGES })
    : t('form.error.pages.range', lang, { tier: t(`tier.${p.tier}`, lang), min: p.range[0], max: p.range[1] });

/** What a form is told about one problem, in the language of the page: the field named, or the range of the tier shown. Digits are 0-9. */
export function problemText(p: Problem, lang: Lang): string {
  if (p.field === 'pages' && p.reason !== 'missing') {
    return p.reason === 'not-whole' ? `${t('form.error.pages.whole', lang)} ${rangeSentence(p, lang)}` : rangeSentence(p, lang);
  }
  if (p.reason === 'not-offered-yet') return t(`form.notYet.${p.field}`, lang);
  if (p.reason === 'not-offered') return t('form.error.language.notOffered', lang);
  if (p.reason === 'not-for-sale') return t('form.error.tier.notForSale', lang);
  return t(`form.error.${p.field}`, lang);
}
