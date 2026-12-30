import type { Page } from './chrome.ts';

export type Explored = {
  /** The `[data-step]` sections that were shown at some point. */
  reached: string[];
  /** Steps the drive could not open: the button it pressed, and the fields as they stood. */
  stuck: string[];
};

type Kind = 'radio' | 'check' | 'select' | 'number' | 'text';
type Control = { kind: Kind; name: string; idx: number; values: string[] };

const q = JSON.stringify;

/**
 * Numbers around plausible limits, one that is not whole, one in a script's own digits and a Hindi letter (never a Latin one: a value
 * the page shows back would be an English word to find); a text is Hindi for the same reason.
 */
const NUMBERS = ['', '0', '1', '23', '24', '25', '100', '499', '500', '501', '1000', '99999', '-5', '30.5', '३०', 'क'];
const TEXTS = ['', 'क', 'क'.repeat(3000)];
/** What a field holds when a button is pressed: a plausible value, tried in turn when the step does not open. */
const BASELINE_NUMBERS = ['30', '24', '100', '500'];
const BASELINE_TEXT = 'कोई विषय';
/**
 * Topics a button that is no step button is pressed with, after the baseline: each holds a word that the app's local text AI answers
 * in its own way (`LOCAL_WORDS` in `src/app/local-ai.ts`: refused, a failed call, sensitive), so what the form says to each is read.
 */
const PRESS_TOPICS = ['प्रतिबंधित विषय', 'अनुपलब्ध विषय', 'चिकित्सा विषय'];
/** The last press is made with every text, number and select blank: a form with fields left out is told which. */
const BLANK = '\0blank';
/**
 * A press is also made with every box ticked and every radio and select at its last choice, the text and numbers plausible: a form is told
 * what a choice other than the first changes (a ticked box, a later type or language: what `p6-f02-16` refuses as not offered yet).
 */
const LAST = '\0last';

const FORM = (f: number) => `const form = document.forms[${f}]; const els = [...form.querySelectorAll('input, select, textarea')]
  .filter((e) => !['hidden', 'submit', 'button', 'reset', 'image', 'file'].includes(e.type));`;

const FIND = `const find = (kind, name, value, idx) => kind === 'radio' || kind === 'check'
  ? els.find((e) => e.type === (kind === 'radio' ? 'radio' : 'checkbox') && e.name === name && e.value === value)
  : (name ? els.find((e) => e.name === name && e.type !== 'radio' && e.type !== 'checkbox') : els[idx]);`;

const listControls = (f: number) => `(() => { ${FORM(f)}
  const out = []; const done = new Set();
  els.forEach((el, idx) => {
    if (el.type === 'radio') {
      if (done.has(el.name)) return;
      done.add(el.name);
      out.push({ kind: 'radio', name: el.name, idx, values: els.filter((r) => r.type === 'radio' && r.name === el.name).map((r) => r.value) });
    } else if (el.type === 'checkbox') out.push({ kind: 'check', name: el.name, idx, values: ['on', 'off'], value: el.value });
    else if (el.tagName === 'SELECT') out.push({ kind: 'select', name: el.name, idx, values: [...el.options].map((o) => o.value) });
    else if (el.type === 'number' || el.inputMode === 'numeric') out.push({ kind: 'number', name: el.name, idx, values: [] });
    else out.push({ kind: 'text', name: el.name, idx, values: [] });
  });
  return out; })()`;

type Listed = Control & { value?: string };

const apply = (f: number, c: Listed, v: string) => `(() => { ${FORM(f)} ${FIND}
  const el = find(${q(c.kind)}, ${q(c.name)}, ${q(c.kind === 'check' ? c.value : v)}, ${c.idx});
  if (!el) return false;
  if (el.type === 'radio') { if (!el.checked) el.click(); return true; }
  if (el.type === 'checkbox') { if (el.checked !== (${q(v)} === 'on')) el.click(); return true; }
  if (el.tagName === 'SELECT') { el.value = ${q(v)}; el.dispatchEvent(new Event('change', { bubbles: true })); return true; }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${q(v)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return true; })()`;

const valuesOf = (c: Control) => (c.kind === 'number' ? NUMBERS : c.kind === 'text' ? TEXTS : c.values);

/** A select holds its first real option, so a book in a language other than the page's is covered (the reason a refusal gives is in the page's). */
const baselineOf = (c: Control, k: number) =>
  c.kind === 'number' ? BASELINE_NUMBERS[k % BASELINE_NUMBERS.length]
  : c.kind === 'text' ? BASELINE_TEXT
  : c.kind === 'check' ? 'off'
  : (c.values.find((v) => v !== '') ?? '');

const FIELDS = (f: number) => `(() => { ${FORM(f)}
  return els.filter((e) => (e.type !== 'radio' && e.type !== 'checkbox') || e.checked)
    .map((e) => (e.name || e.type) + '=' + String(e.value).slice(0, 12)).join(', '); })()`;

const VISIBLE_STEP = `(document.querySelector('[data-step]:not([hidden])')?.dataset.step ?? null)`;

/**
 * The buttons a visitor can press in a step: the step's own, then those of the form outside every step (p6-f02-01 m2: one there is
 * pressed with the fields of each step at a plausible value); in a form with no steps, all of them.
 */
const PRESSABLE = (step: string | null) => `const all = (root) => [...root.querySelectorAll('button, input[type=submit], input[type=button]')]
  .filter((b) => !b.disabled && b.checkVisibility());
  const pressable = ${step === null
    ? 'all(form)'
    : `[...all(form.querySelector('[data-step=${q(step)}]') ?? form), ...all(form).filter((b) => !b.closest('[data-step]'))]`};`;

/** The buttons a visitor can press in a step (or in the form, when it has no steps), as `{ go, label }`. */
const buttons = (f: number, step: string | null) => `(() => { ${FORM(f)} ${PRESSABLE(step)}
  return pressable.map((b) => ({ go: b.dataset.go ?? null, label: (b.textContent || b.value || '').trim().slice(0, 30) })); })()`;

const press = (f: number, step: string | null, i: number) => `(() => { ${FORM(f)} ${PRESSABLE(step)}
  const b = pressable[${i}];
  if (!b) return false;
  b.click();
  return true; })()`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil(page: Page, js: string, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await page.eval<boolean>(`Boolean(${js})`)) return true;
    await sleep(60);
  }
  return false;
}

/**
 * Drives every `<form>` of a page and reads after every change, so that a state is read or the suite names it:
 *  - each control alone, at each of its values, and (with `pairs`) each two controls together at every pair of values,
 *    hidden controls included (a value is set the way the page's own scripts see it);
 *  - every enabled button a visitor can press, in each step (those of the form outside every step too), with the fields at a
 *    plausible value, and what follows;
 *  - a button that such a press makes appear (one that goes away as soon as a field changes: "Make my book" once the order went
 *    on, p6-f02-17), pressed once as the form then stands, and what follows;
 *  - every `[data-step]` reached through the buttons; a step no button opens with any plausible value is named in `stuck`.
 * It does not know a rule that needs three controls together, a value no list above meets (a rule at more than 99999 pages, or at
 * exactly 5000; one at 5000 and up is met by 99999), a control that is not an input, select or textarea (a slider drawn with divs), or
 * a button that appears only after another was pressed twice (test/explore.test.ts, "Limits, plainly").
 */
export async function explore(
  page: Page,
  collect: (where: string) => Promise<void>,
  { pairs = true }: { pairs?: boolean } = {},
): Promise<Explored> {
  const reached = new Set<string>();
  const stuck: string[] = [];
  const url = await page.eval<string>('location.href');
  await page.eval('window.__explored = true');
  const forms = await page.eval<number>('document.forms.length');

  /** After a press the page may have moved on (a submit): open it again, as at the start. */
  const keepPage = async () => {
    if (await page.eval<boolean>('window.__explored === true')) return;
    await page.open(url);
    await page.waitFor(`document.readyState === 'complete'`);
    if (await page.eval<boolean>('Boolean(window.next)')) {
      await waitUntil(page, `Object.keys(document.forms[0] ?? {}).some((k) => k.startsWith('__reactFiber'))`, 10_000);
    }
    await page.eval('window.__explored = true');
  };

  for (let f = 0; f < forms; f++) {
    const controls = (await page.eval<Listed[]>(listControls(f))) ?? [];

    /**
     * The form as it opened, nothing chosen yet: each button that is no step button is pressed once, even in a step that is hidden (a
     * click on it works the same), so that what a form says to an empty order is read, radios included: the drive cannot clear one later.
     */
    for (const label of await page.eval<string[]>(`(() => { ${FORM(f)} return [...form.querySelectorAll('button')].filter((b) => !b.dataset.go && !b.disabled).map((b) => (b.textContent || '').trim().slice(0, 30)); })()`)) {
      await page.eval(`(() => { ${FORM(f)} [...form.querySelectorAll('button')].find((b) => !b.dataset.go && !b.disabled && (b.textContent || '').trim().slice(0, 30) === ${q(label)})?.click(); })()`);
      await sleep(120);
      await waitUntil(page, `!document.querySelector('[aria-busy=true]')`, 8000);
      await keepPage();
      await collect(`form as opened, pressed "${label}"`);
    }

    /** Number boxes first: while no tier is chosen, a count has no range to be shown against. */
    const inOrder = [...controls].sort((a, b) => Number(b.kind === 'number') - Number(a.kind === 'number'));
    for (const c of inOrder) {
      for (const v of valuesOf(c)) {
        if (await page.eval<boolean>(apply(f, c, v))) await collect(`${c.name || c.kind}=${v.slice(0, 12)}`);
      }
    }
    if (pairs) {
      for (let i = 0; i < controls.length; i++) {
        for (let j = i + 1; j < controls.length; j++) {
          for (const a of valuesOf(controls[i])) {
            if (!(await page.eval<boolean>(apply(f, controls[i], a)))) continue;
            for (const b of valuesOf(controls[j])) {
              if (await page.eval<boolean>(apply(f, controls[j], b))) {
                await collect(`${controls[i].name || controls[i].kind}=${a.slice(0, 12)} with ${controls[j].name || controls[j].kind}=${b.slice(0, 12)}`);
              }
            }
          }
        }
      }
    }

    const setBaseline = async (k: number) => {
      for (const c of controls) await page.eval(apply(f, c, baselineOf(c, k)));
    };

    /**
     * Presses once each button that is no step button and was not in `before`, the buttons of the step before a press, as the form
     * stands (no field is set first: a change would take the button away), and reads what follows.
     */
    const pressAppeared = async (id: string | null, before: { go: string | null; label: string }[], after: string) => {
      const known = new Set(before.map((x) => x.label));
      const appeared = (await page.eval<{ go: string | null; label: string }[]>(buttons(f, id))).filter((x) => !x.go && !known.has(x.label)).map((x) => x.label);
      for (const label of appeared) {
        const k = (await page.eval<{ go: string | null; label: string }[]>(buttons(f, id))).findIndex((x) => !x.go && x.label === label);
        if (k < 0) continue;
        await page.eval(press(f, id, k));
        await sleep(120);
        await waitUntil(page, `!document.querySelector('[aria-busy=true]')`, 8000);
        await keepPage();
        await collect(`${after}, then pressed "${label}"`);
      }
    };

    const visit = async (id: string | null): Promise<void> => {
      if (id !== null) reached.add(id);
      await setBaseline(0);
      await collect(id === null ? 'form' : `step ${id}`);
      for (let i = 0; i < 60; i++) {
        const list = await page.eval<{ go: string | null; label: string }[]>(buttons(f, id));
        if (i >= list.length) break;
        const b = list[i];
        if (b.go && reached.has(b.go)) continue;
        let opened: string | null = null;
        if (b.go) {
          for (let k = 0; k < BASELINE_NUMBERS.length && opened === null; k++) {
            await setBaseline(k);
            await page.eval(press(f, id, i));
            if (await waitUntil(page, `${VISIBLE_STEP} === ${q(b.go)}`, 1200)) opened = b.go;
            else if ((await page.eval<string | null>(VISIBLE_STEP)) !== id) opened = await page.eval<string | null>(VISIBLE_STEP);
          }
          if (opened === null) {
            stuck.push(`step ${b.go}: pressing "${b.label}" in step ${id} did not open it with any plausible value; fields: ${await page.eval<string>(FIELDS(f))}`);
            continue;
          }
        } else {
          let moved: string | null = null;
          for (const topic of [null, ...PRESS_TOPICS, BLANK, LAST]) {
            await setBaseline(0);
            const field = controls.find((c) => c.kind === 'text');
            if (topic === BLANK) {
              for (const c of controls) if (c.kind === 'text' || c.kind === 'number' || c.kind === 'select') await page.eval(apply(f, c, ''));
            } else if (topic === LAST) {
              for (const c of controls) if (c.kind === 'check' || c.kind === 'radio' || c.kind === 'select') await page.eval(apply(f, c, c.kind === 'check' ? 'on' : c.values[c.values.length - 1]));
            } else if (topic !== null && field) await page.eval(apply(f, field, topic));
            await page.eval(press(f, id, i));
            await sleep(120);
            await waitUntil(page, `!document.querySelector('[aria-busy=true]')`, 8000);
            await keepPage();
            const how = topic === null ? '' : topic === BLANK ? ' with fields blank' : topic === LAST ? ' with every box ticked and every last choice' : ` with "${topic}"`;
            await collect(`${id === null ? 'form' : `step ${id}`}, pressed "${b.label}"${how}`);
            await pressAppeared(id, list, `${id === null ? 'form' : `step ${id}`}, pressed "${b.label}"${how}`);
            const now = await page.eval<string | null>(VISIBLE_STEP);
            if (id !== null && now !== id && now !== null) {
              moved = now;
              break;
            }
          }
          if (moved === null) continue;
          opened = moved;
        }
        if (!reached.has(opened)) await visit(opened);
        const backIndex = (await page.eval<{ go: string | null }[]>(buttons(f, opened))).findIndex((x) => x.go === id);
        if (id === null || backIndex < 0) return;
        await page.eval(press(f, opened, backIndex));
        await waitUntil(page, `${VISIBLE_STEP} === ${q(id)}`, 1200);
      }
    };
    await visit(await page.eval<string | null>(VISIBLE_STEP));
  }
  return { reached: [...reached], stuck };
}
