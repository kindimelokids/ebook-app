'use client';

import { useEffect, useState } from 'react';
import { t, type Lang } from '../languages/index.ts';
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

/** The order form: topic, shape and extras in three steps. Nothing is stored yet: nothing is sent. */
export function OrderForm({ lang }: { lang: Lang }) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [step, setStep] = useState<Step>(TOPIC);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const update = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));
  const shown = (s: Step) => !ready || step === s;

  return (
    <form
      className="stack wrap"
      data-order-form=""
      data-ready={ready ? 'true' : undefined}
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
        <div className="row">
          <Button kind="ghost" goto={SHAPE} onClick={() => setStep(SHAPE)}>
            {t('form.back', lang)}
          </Button>
        </div>
      </section>
    </form>
  );
}
