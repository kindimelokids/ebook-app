import { dir, LANGS, t, type Lang } from '../languages/index.ts';
import { AppShell, Notice } from '../ui-kit/index.ts';
import { failureWords, stageRows } from './order-words.ts';
import type { OrderView } from './orders.ts';

/** The order's place on the rail: making while it runs or after it failed, ready once its book is kept. */
const RAIL_AT = { running: 3, succeeded: 4, ended: 3 } as const;

/**
 * An accepted order's page, in the language the page is shown in: its topic, then while the book is made each stage marked done, in
 * progress or to come with the chapter and picture counts; once made, that the book is ready, with the link to its version's PDF (the
 * local download); once ended, that it could not be made, with the failure in plain words. It offers no control: an accepted order is not
 * cancelled, paused, changed or tried again (feature-03 AC4; milestone A has no retry). The page around it refreshes it while it runs.
 */
export function OrderScreen({ lang, view }: { lang: Lang; view: OrderView }) {
  const progress = view.progress ?? { state: 'running' as const, stage: 'contents' as const, chapters: { done: 0, total: 0 }, images: { done: 0, total: 0 } };
  const state = progress.state;
  const steps = [t('rail.idea', lang), t('rail.price', lang), t('rail.making', lang), t('rail.ready', lang)];
  const pdf = view.progress?.versionId ? `/library/versions/${encodeURIComponent(view.progress.versionId)}/screen.pdf` : undefined;
  return (
    <div dir={dir(lang)}>
      <AppShell
        brand={t('app.name', lang)}
        nav={[{ href: '/new', label: t('nav.newBook', lang), icon: 'plus', on: false }]}
        navLabel={t('nav.main', lang)}
        langName={LANGS.find((l) => l.code === lang)?.name ?? lang}
        rail={{ label: t('rail.label', lang, { n: RAIL_AT[state], total: steps.length }), steps, current: RAIL_AT[state] }}
      >
        <section className="stack wrap" data-order={view.orderId} data-state={state}>
          <h2>{t('order.title', lang)}</h2>
          <p>
            <b>{t('order.topic', lang)}</b> <span className="topic">{view.topic}</span>
          </p>
          {state === 'running' && (
            <ol className="card stack stages" data-stages="">
              {stageRows(progress).map((row) => (
                <li key={row.stage} data-stage={row.stage} data-mark={row.mark}>
                  <b>{t(`order.stage.${row.stage}`, lang)}</b> <span className="mark">{t(`order.mark.${row.mark}`, lang)}</span>
                  {row.count && <span className="count"> {t('order.count', lang, row.count)}</span>}
                </li>
              ))}
            </ol>
          )}
          {state === 'succeeded' && (
            <Notice marker="book-ready" title={t('order.ready.title', lang)}>
              {t('order.ready.body', lang)}{' '}
              <a className="btn" href={pdf} data-download="">
                {t('order.ready.download', lang)}
              </a>
            </Notice>
          )}
          {state === 'ended' && (
            <Notice tone="warn" marker="book-failed" title={t('order.failed.title', lang)}>
              {[...failureWords(view.progress?.failure, lang), t('order.failed.note', lang)].join(' ')}
            </Notice>
          )}
        </section>
      </AppShell>
    </div>
  );
}
