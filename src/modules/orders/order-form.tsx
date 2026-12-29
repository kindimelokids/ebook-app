'use client';

import { useEffect, useState } from 'react';
import { t, type Lang } from '../languages/index.ts';
import type { DraftAnswer } from './orders.ts';
import { Button, Check, Field, Hint, Notice, Tile } from '../ui-kit/index.ts';
import {
  BOOK_TYPES,
  LEVELS,
  STEPS,
  TIERS,
  bookLanguages,
  chooseType,
  emptyForm,
  extrasOffered,
  toggleExtra,
  type FormState,
  type Step,
} from './form-model.ts';

const [TOPIC, SHAPE, EXTRAS] = STEPS;

/** Asks the server to keep the form as the user's order (`orderId` when it kept one before) and check its topic. Rejects when it cannot be reached. */
export type GoOn = (form: FormState, orderId?: string) => Promise<DraftAnswer>;

/** What the form is told when it asks to go on: the order goes on, the topic is refused with its reason, or the check could not be made. */
type Told = { kind: 'on'; orderId: string } | { kind: 'topic'; reason: string } | { kind: 'try-again' };

const unreachable: GoOn = () => Promise.reject(new Error('this form has no way to the server'));

/** The order form: topic, shape and extras in three steps; the last asks to go on to the price, and a topic that is refused or not checkable stops there. */
export function OrderForm({ lang, goOn = unreachable }: { lang: Lang; goOn?: GoOn }) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [step, setStep] = useState<Step>(TOPIC);
  const [ready, setReady] = useState(false);
  const [orderId, setOrderId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState<{ form: FormState; told: Told } | null>(null);
  useEffect(() => setReady(true), []);

  /** The order is kept in the server under `orderId`: a refused or unavailable try is made again on the same order. */
  async function askToGoOn() {
    const sent = form;
    setBusy(true);
    let result: Told;
    try {
      const answer = await goOn(sent, orderId);
      if ('orderId' in answer) setOrderId(answer.orderId);
      else if (answer.refused === 'not-found') setOrderId(undefined);
      result = 'refused' in answer ? (answer.refused === 'topic' ? { kind: 'topic', reason: answer.reason } : { kind: 'try-again' }) : { kind: 'on', orderId: answer.orderId };
    } catch {
      result = { kind: 'try-again' };
    }
    setAsked({ form: sent, told: result });
    setBusy(false);
  }

  /** What the form was last told, while the form is still as it was then: a changed field makes the answer old. */
  const told = asked !== null && asked.form === form ? asked.told : null;

  const update = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const shown = (s: Step) => !ready || step === s;

  return (
    <form
      className="stack wrap"
      data-order-form=""
      data-ready={ready ? 'true' : undefined}
      data-order-id={told?.kind === 'on' ? told.orderId : undefined}
      aria-busy={busy}
      onSubmit={(e) => e.preventDefault()}
    >
      <div className="seg">
        {STEPS.map((s, i) => (
          <span key={s} className={s === step ? 'on' : undefined}>{`${i + 1} ${t(`step.${s}`, lang)}`}</span>
        ))}
      </div>

      <section className="stack" data-step={TOPIC} hidden={!shown(TOPIC)}>
        <Field label={t('form.topic.label', lang)} hint={t('form.topic.hint', lang)}>
          <textarea
            className="in"
            name="topic"
            value={form.topic}
            placeholder={t('form.topic.placeholder', lang)}
            onChange={(e) => update({ topic: e.target.value })}
          />
        </Field>
        <Check
          name="sensitive"
          label={t('form.sensitive.label', lang)}
          hint={t('form.sensitive.hint', lang)}
          checked={form.sensitive}
          onChange={() => update({ sensitive: !form.sensitive })}
        />
        <Hint>{t('form.topic.note', lang)}</Hint>
        <div className="row">
          <Button goto={SHAPE} onClick={() => setStep(SHAPE)}>
            {t('form.next.shape', lang)}
          </Button>
        </div>
      </section>

      <section className="stack" data-step={SHAPE} hidden={!shown(SHAPE)}>
        <h3>{t('form.type.heading', lang)}</h3>
        <div className="grid">
          {BOOK_TYPES.map((type) => (
            <Tile
              key={type}
              name="type"
              value={type}
              label={t(`type.${type}`, lang)}
              checked={form.type === type}
              onChange={() => setForm((f) => chooseType(f, type))}
            />
          ))}
        </div>
        <Field label={t('form.language.label', lang)} hint={t('form.language.hint', lang)}>
          <select
            className="in"
            name="language"
            value={form.language ?? ''}
            onChange={(e) => update({ language: bookLanguages().find((l) => l.code === e.target.value)?.code ?? null })}
          >
            <option value="">{t('form.language.choose', lang)}</option>
            {bookLanguages().map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
        <h3>{t('form.tier.heading', lang)}</h3>
        <div className="grid">
          {TIERS.map((tier) => (
            <Tile
              key={tier}
              name="tier"
              value={tier}
              label={t(`tier.${tier}`, lang)}
              checked={form.tier === tier}
              onChange={() => update({ tier })}
            />
          ))}
        </div>
        <Field label={t('form.pages.label', lang)} hint={t('form.pages.hint', lang)}>
          <input
            className="in"
            type="number"
            name="pages"
            dir="ltr"
            inputMode="numeric"
            value={form.pages}
            onChange={(e) => update({ pages: e.target.value })}
          />
        </Field>
        <h3>{t('form.level.heading', lang)}</h3>
        <div className="seg">
          {LEVELS.map((level) => (
            <label key={level} className="seg-opt">
              <input
                className="sr"
                type="radio"
                name="level"
                value={level}
                checked={form.level === level}
                onChange={() => update({ level })}
              />
              {t(`level.${level}`, lang)}
            </label>
          ))}
        </div>
        <div className="row">
          <Button kind="ghost" goto={TOPIC} onClick={() => setStep(TOPIC)}>
            {t('form.back', lang)}
          </Button>
          <Button goto={EXTRAS} onClick={() => setStep(EXTRAS)}>
            {t('form.next.extras', lang)}
          </Button>
        </div>
      </section>

      <section className="stack" data-step={EXTRAS} hidden={!shown(EXTRAS)}>
        <h3>{t('form.extras.heading', lang)}</h3>
        <div className="card">
          {extrasOffered(form.type).map((extra) => (
            <Check
              key={extra}
              name="extras"
              value={extra}
              label={t(`extra.${extra}`, lang)}
              hint={extra === 'checklist' ? t('extra.checklist.hint', lang) : undefined}
              checked={form.extras.includes(extra)}
              onChange={() => setForm((f) => toggleExtra(f, extra))}
            />
          ))}
        </div>
        {form.type === 'picture' && (
          <Notice marker="picture-no-checklist" title={t('form.picture.notice.title', lang)}>
            {t('form.picture.notice.body', lang)}
          </Notice>
        )}
        {told?.kind === 'topic' && (
          <Notice tone="warn" marker="topic-refused" title={t('form.refused.title', lang)}>
            {told.reason} {t('form.refused.note', lang)}
            <a className="btn ghost" href="/refused-topics">
              {t('form.refused.list', lang)}
            </a>
          </Notice>
        )}
        {told?.kind === 'try-again' && (
          <Notice tone="warn" marker="check-unavailable" title={t('form.unavailable.title', lang)}>
            {t('form.unavailable.body', lang)}
          </Notice>
        )}
        <div className="row">
          <Button kind="ghost" goto={SHAPE} onClick={() => setStep(SHAPE)}>
            {t('form.back', lang)}
          </Button>
          <button type="button" className="btn" data-go-on="" disabled={busy} onClick={askToGoOn}>
            {t('form.next.price', lang)}
          </button>
        </div>
      </section>
    </form>
  );
}
