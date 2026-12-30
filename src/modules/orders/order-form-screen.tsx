import { dir, LANGS, t, type Lang } from '../languages/index.ts';
import { AppShell } from '../ui-kit/index.ts';
import type { Limits } from './form-model.ts';
import { OrderForm, type GoOn, type Initial, type MakeBook } from './order-form.tsx';

/**
 * The new-book screen: the order form in the app's frame, in the language the page is shown in. `tiers` are those on sale, each with its
 * maximum pages; `initial` is a kept order opened again; `goOn` asks the server to go on with the form; `makeBook`, given in local mode
 * only, makes the book of an order that went on ("Make my book").
 */
export function OrderFormScreen({ lang, tiers, initial, goOn, makeBook }: { lang: Lang; tiers?: Limits; initial?: Initial; goOn?: GoOn; makeBook?: MakeBook }) {
  const steps = [t('rail.idea', lang), t('rail.price', lang), t('rail.making', lang), t('rail.ready', lang)];
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[{ href: '/new', label: t('nav.newBook', lang), icon: 'plus', on: true }]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
        rail={{ label: t('rail.label', lang, { n: 1, total: steps.length }), steps, current: 1 }}
      >
        <OrderForm lang={lang} tiers={tiers} initial={initial} goOn={goOn} makeBook={makeBook} />
      </AppShell>
    </div>
  );
}
