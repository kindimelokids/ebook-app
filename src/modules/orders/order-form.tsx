'use client';

import { useEffect, useState } from 'react';
import { digitsToAscii, t, type Lang } from '../languages/index.ts';
import type { DraftAnswer, MakeAnswer } from './orders.ts';
import { Button, Check, Field, FieldError, Hint, Notice, Tile } from '../ui-kit/index.ts';
import {
  BOOK_TYPES,
  LEVELS,
  STEPS,
  TIERS,
  bookLanguages,
  checkForm,
  chooseType,
  emptyForm,
  extrasOffered,
  toggleExtra,
  type FormState,
  type Limits,
  type Problem,
  type Step,
} from './form-model.ts';
import { problemText } from './problem-words.ts';

const [TOPIC, SHAPE, EXTRAS] = STEPS;

/** Asks the server to keep the form as the user's order (`orderId` when it kept one before) and check its topic. Rejects when it cannot be reached. */
export type GoOn = (form: FormState, orderId?: string) => Promise<DraftAnswer>;

/** Asks the server to make the book of the user's order `orderId` now, in local mode ("Make my book"). Rejects when it cannot be reached. */
export type MakeBook = (orderId: string) => Promise<MakeAnswer>;

/** The settings the owner sets for the real text AI, and where: names typed as they are, never translated. */
const SETTINGS = { setting: 'AI_LIVE=on', file: '.env.local' } as const;

/** A sentence of the catalogue with each `{setting}` and `{file}` in it as the name itself, marked as a name no language translates. */
function withNames(text: string) {
  return text.split(/\{(setting|file)\}/).map((part, i) =>
    i % 2 === 1 ? (
      <code key={i} translate="no" dir="ltr">
        {SETTINGS[part as keyof typeof SETTINGS]}
      </code>
    ) : (
      part
    ),
  );
}

/**
 * What the form is told when it asks to go on: the order goes on, a field is missing or the page count is out of range (each problem
 * named), the topic is refused with its reason, the check could not be made, or the order is one not offered yet (each field named).
 */
type Told =
  | { kind: 'on'; orderId: string }
  | { kind: 'problems'; problems: Problem[] }
  | { kind: 'topic'; reason: string }
  | { kind: 'try-again' }
  | { kind: 'not-yet'; problems: Problem[] }
  | { kind: 'stand-in-ai' };

/** An order the user kept before and opens again: its id and the form as entered. */
export type Initial = { orderId: string; form: FormState };

/**
 * What the form is told about the server's answer. "Make my book" refused on the local stand-in AI says what to set; refused as not
 * local (the app's mode changed under an open page) it is told as a try that could not be made, like a check that could not run.
 */
function toldOf(answer: MakeAnswer): Told {
  if (!('refused' in answer)) return { kind: 'on', orderId: answer.orderId };
  if (answer.refused === 'incomplete') return { kind: 'problems', problems: answer.problems };
  if (answer.refused === 'not-offered-yet') return { kind: 'not-yet', problems: answer.problems };
  if (answer.refused === 'stand-in-ai') return { kind: 'stand-in-ai' };
  return answer.refused === 'topic' ? { kind: 'topic', reason: answer.reason } : { kind: 'try-again' };
}

const unreachable: GoOn = () => Promise.reject(new Error('this form has no way to the server'));

/**
 * The order form: topic and author name, shape and extras in three steps; the last asks to go on to the price, and an incomplete form, a page count out of
 * the tier's range, a topic that is refused or not checkable, or an order not offered yet stops there. `tiers` are those on sale with their maximum pages (none until given: nothing is offered that cannot be sold); `initial`
 * is a kept order opened again. With `makeBook` (local mode only: the page passes it), an order that went on offers "Make my book" where
 * the price will be; made, the browser goes to the order's page; refused, the form says why, as it does for going on.
 */
export function OrderForm({ lang, tiers = {}, initial, goOn = unreachable, makeBook }: { lang: Lang; tiers?: Limits; initial?: Initial; goOn?: GoOn; makeBook?: MakeBook }) {
  const [form, setForm] = useState<FormState>(() => initial?.form ?? emptyForm());
  const [step, setStep] = useState<Step>(TOPIC);
  const [ready, setReady] = useState(false);
  const [orderId, setOrderId] = useState<string | undefined>(initial?.orderId);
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
      if ('orderId' in answer) {
        setOrderId(answer.orderId);
        window.history.replaceState(null, '', `${window.location.pathname}?order=${encodeURIComponent(answer.orderId)}`);
      } else if (answer.refused === 'not-found') {
        setOrderId(undefined);
        window.history.replaceState(null, '', window.location.pathname);
      }
      result = toldOf(answer);
    } catch {
      result = { kind: 'try-again' };
    }
    setAsked({ form: sent, told: result });
    setBusy(false);
  }

  /** "Make my book" for the order that went on: the order's page once it is made; else what stops it, told as going on's answers are. */
  async function askToMake(make: MakeBook, id: string) {
    const sent = form;
    setBusy(true);
    let result: Told;
    try {
      const answer = await make(id);
      if (!('refused' in answer)) {
        window.location.assign(`/orders/${encodeURIComponent(answer.orderId)}`);
        return;
      }
      result = toldOf(answer);
    } catch {
      result = { kind: 'try-again' };
    }
    setAsked({ form: sent, told: result });
    setBusy(false);
  }

  /** What the form was last told, while the form is still as it was then: a changed field makes the answer old. */
  const told = asked !== null && asked.form === form ? asked.told : null;

  /**
   * What stops the form, as it stands: the server's answer while the form is as it was then, else the page count out of range as soon as
   * it is typed (a field not yet filled in is not a fault until the user asks to go on).
   */
  const problems =
    told?.kind === 'problems' || told?.kind === 'not-yet' ? told.problems : checkForm(form, tiers).filter((p) => p.field === 'pages' && p.reason !== 'missing');
  const errorAt = (field: Problem['field']) => problems.filter((p) => p.field === field).map((p) => problemText(p, lang))[0];
  const typeError = errorAt('type');
  const tierError = errorAt('tier');
  const sensitiveError = errorAt('sensitive');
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
        <Field label={t('form.topic.label', lang)} hint={t('form.topic.hint', lang)} error={errorAt('topic')} errorFor="topic">
          <textarea
            className="in"
            name="topic"
            value={form.topic}
            placeholder={t('form.topic.placeholder', lang)}
            onChange={(e) => update({ topic: e.target.value })}
          />
        </Field>
        <Field label={t('form.author.label', lang)} hint={t('form.author.hint', lang)} error={errorAt('author')} errorFor="author">
          <input
            className="in"
            type="text"
            name="author"
            autoComplete="name"
            value={form.author}
            onChange={(e) => update({ author: e.target.value })}
          />
        </Field>
        <Check
          name="sensitive"
          label={t('form.sensitive.label', lang)}
          hint={t('form.sensitive.hint', lang)}
          checked={form.sensitive}
          onChange={() => update({ sensitive: !form.sensitive })}
        />
        {sensitiveError && <FieldError field="sensitive">{sensitiveError}</FieldError>}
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
        {typeError && <FieldError field="type">{typeError}</FieldError>}
        <Field label={t('form.language.label', lang)} hint={t('form.language.hint', lang)} error={errorAt('language')} errorFor="language">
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
          {TIERS.filter((tier) => tiers[tier] !== undefined).map((tier) => (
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
        {tierError && <FieldError field="tier">{tierError}</FieldError>}
        <Field label={t('form.pages.label', lang)} hint={t('form.pages.hint', lang)} error={errorAt('pages')} errorFor="pages">
          <input
            className="in"
            type="text"
            name="pages"
            dir="ltr"
            inputMode="numeric"
            value={form.pages}
            onChange={(e) => update({ pages: digitsToAscii(e.target.value) })}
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
        {told?.kind === 'problems' && (
          <Notice tone="warn" marker="form-incomplete" title={t('form.error.title', lang)}>
            {told.problems.map((p) => problemText(p, lang)).join(' ')} {t('form.error.note', lang)}
          </Notice>
        )}
        {told?.kind === 'not-yet' && (
          <Notice tone="warn" marker="not-offered-yet" title={t('form.notYet.title', lang)}>
            {told.problems.map((p) => problemText(p, lang)).join(' ')} {t('form.notYet.note', lang)}
          </Notice>
        )}
        {told?.kind === 'topic' && (
          <Notice tone="err" marker="topic-refused" title={t('form.refused.title', lang)}>
            {told.reason} {t('form.refused.note', lang)}
            <a className="btn soft sm" href="/refused-topics">
              {t('form.refused.list', lang)}
            </a>
          </Notice>
        )}
        {told?.kind === 'try-again' && (
          <Notice tone="warn" marker="check-unavailable" title={t('form.unavailable.title', lang)}>
            {t('form.unavailable.body', lang)}
          </Notice>
        )}
        {told?.kind === 'stand-in-ai' && (
          <Notice tone="warn" marker="stand-in-ai" title={t('form.make.standIn.title', lang)}>
            {withNames(t('form.make.standIn.body', lang))}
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
        {told?.kind === 'on' && makeBook && (
          <div className="card stack" data-make="">
            <b>{t('form.make.title', lang)}</b>
            <span>{t('form.make.body', lang)}</span>
            <div className="row">
              <button type="button" className="btn" data-make-book="" disabled={busy} onClick={() => askToMake(makeBook, told.orderId)}>
                {t('form.make.button', lang)}
              </button>
            </div>
          </div>
        )}
      </section>
    </form>
  );
}
