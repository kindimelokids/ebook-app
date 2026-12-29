'use client';

import { useEffect, useState } from 'react';
import { t, type Lang } from '../languages/index.ts';
import { Button, Check, Field, Hint, Notice, Tile } from '../ui-kit/index.ts';
import {
  BOOK_TYPES,
  LEVELS,
  TIERS,
  bookLanguages,
  chooseType,
  emptyForm,
  extrasOffered,
  toggleExtra,
  type FormState,
} from './form-model.ts';

type Step = 'topic' | 'shape' | 'extras';
const STEPS: Step[] = ['topic', 'shape', 'extras'];

/** The order form: topic, shape and extras in three steps. Nothing is stored yet: nothing is sent. */
export function OrderForm({ lang }: { lang: Lang }) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [step, setStep] = useState<Step>('topic');
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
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

      <section className="stack" data-step="topic" hidden={!shown('topic')}>
        <Field label={t('form.topic.label', lang)} hint={t('form.topic.hint', lang)}>
          <textarea
            className="in"
            name="topic"
            value={form.topic}
            placeholder={t('form.topic.placeholder', lang)}
            onChange={(e) => set('topic', e.target.value)}
          />
        </Field>
        <Check
          name="sensitive"
          label={t('form.sensitive.label', lang)}
          hint={t('form.sensitive.hint', lang)}
          checked={form.sensitive}
          onChange={() => set('sensitive', !form.sensitive)}
        />
        <Hint>{t('form.topic.note', lang)}</Hint>
        <div className="row">
          <Button goto="shape" onClick={() => setStep('shape')}>
            {t('form.next.shape', lang)}
          </Button>
        </div>
      </section>

      <section className="stack" data-step="shape" hidden={!shown('shape')}>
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
            onChange={(e) => set('language', bookLanguages().find((l) => l.code === e.target.value)?.code ?? null)}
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
              onChange={() => set('tier', tier)}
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
            onChange={(e) => set('pages', e.target.value)}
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
                onChange={() => set('level', level)}
              />
              {t(`level.${level}`, lang)}
            </label>
          ))}
        </div>
        <div className="row">
          <Button kind="ghost" goto="topic" onClick={() => setStep('topic')}>
            {t('form.back', lang)}
          </Button>
          <Button goto="extras" onClick={() => setStep('extras')}>
            {t('form.next.extras', lang)}
          </Button>
        </div>
      </section>

      <section className="stack" data-step="extras" hidden={!shown('extras')}>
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
          <Button kind="ghost" goto="shape" onClick={() => setStep('shape')}>
            {t('form.back', lang)}
          </Button>
        </div>
      </section>
    </form>
  );
}
