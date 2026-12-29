import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launchChrome, type Browser } from './helpers/chrome.ts';
import { COLLECT_SEEN, type Seen } from './helpers/rendered.ts';
import { explore } from './helpers/explore.ts';
import { findConditionals, KNOWN } from './helpers/conditionals.ts';

let chrome: Browser;
before(async () => {
  chrome = await launchChrome();
}, { timeout: 60_000 });
after(async () => {
  await chrome?.close();
});

/** Opens a page of plain HTML and scripts, drives it, and returns every text the drive saw and what it reached. */
async function drive(body: string) {
  const page = await chrome.page({ width: 800 });
  await page.open(`data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8">${body}`)}`);
  const texts: string[] = [];
  const result = await explore(page, async () => void texts.push(...(await page.eval<Seen[]>(COLLECT_SEEN)).map((s) => s.text)));
  return { ...result, saw: (word: string) => texts.some((t) => t.includes(word)) };
}

test('AC15 (a): a state that needs two controls at once is reached: basic and more than 50 pages', { timeout: 120_000 }, async () => {
  const r = await drive(`<form>
    <input type="radio" name="tier" value="basic"><input type="radio" name="tier" value="standard"><input type="radio" name="tier" value="premium">
    <input type="number" name="pages"><div id="out"></div></form>
    <script>const f = document.forms[0]; const upd = () => { document.getElementById('out').textContent =
      f.tier.value === 'basic' && Number(f.pages.value) > 50 ? 'Basic is 24 to 50 pages' : ''; };
      f.addEventListener('input', upd); f.addEventListener('change', upd);</script>`);
  assert.ok(r.saw('Basic is 24 to 50 pages'), 'the state of two controls was not reached');
});

test('AC15 (b): a state behind a button that leads to no step is reached', { timeout: 120_000 }, async () => {
  const r = await drive(`<form><button type="button" id="b">Send</button><div id="o"></div></form>
    <script>document.getElementById('b').onclick = () => { document.getElementById('o').textContent = 'Could not send'; };</script>`);
  assert.ok(r.saw('Could not send'), 'the button was not pressed');
});

test('AC15 (c): a form with no marker and no step is driven, and the error that input brings is read', { timeout: 120_000 }, async () => {
  const r = await drive(`<form><input name="email"><div id="o"></div></form>
    <script>const f = document.forms[0]; f.addEventListener('input', () => {
      document.getElementById('o').textContent = f.email.value.length > 100 ? 'Too long' : /[^0-9]/.test(f.email.value) ? 'Not valid' : ''; });</script>`);
  assert.ok(r.saw('Not valid') && r.saw('Too long'), 'the input of a plain form was not tried');
});

test('AC15 (c): every form of a page is driven, not only the first', { timeout: 120_000 }, async () => {
  const r = await drive(`<form><input name="a"></form><form><button type="button" id="b">Go</button><p id="o"></p></form>
    <script>document.getElementById('b').onclick = () => { document.getElementById('o').textContent = 'Second form pressed'; };</script>`);
  assert.ok(r.saw('Second form pressed'));
});

const gated = (limit: number) => `<form><section data-step="a"><input type="number" name="pages">
  <button type="button" data-go="b" id="next">Next</button></section><section data-step="b" hidden>Step B</section></form>
  <script>const f = document.forms[0]; document.getElementById('next').onclick = () => {
    if (Number(f.pages.value) >= ${limit}) { document.querySelector('[data-step=a]').hidden = true; document.querySelector('[data-step=b]').hidden = false; } };</script>`;

test('AC15 / Medium 2: a button that wants valid input is pressed with valid input, whatever the drive typed last', { timeout: 120_000 }, async () => {
  const r = await drive(gated(24));
  assert.deepEqual(r.reached.sort(), ['a', 'b']);
  assert.deepEqual(r.stuck, []);
});

test('AC15 / Medium 2: a step no input opens is named, with the field it was waiting on, and nothing times out', { timeout: 120_000 }, async () => {
  const r = await drive(gated(1000000));
  assert.deepEqual(r.reached, ['a']);
  assert.equal(r.stuck.length, 1);
  assert.match(r.stuck[0], /step b/);
  assert.match(r.stuck[0], /pages/);
});

test('AC15 (d): the conditionals in the source are listed, so one the drive cannot reach is named', () => {
  const key = (c: { file: string; condition: string }) => `${c.file}: ${c.condition}`;
  const found = findConditionals().map(key).sort();
  assert.deepEqual(found, KNOWN.map(key).sort(), 'a conditional that draws words is not in KNOWN (test/helpers/conditionals.ts), or one listed is gone');
});
