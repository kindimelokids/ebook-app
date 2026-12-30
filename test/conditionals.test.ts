import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findConditionals, listProblems, LISTS, type Conditional, type Listed } from './helpers/conditionals.ts';

test('AC15 (d): every conditional that draws words is in its module\'s or route folder\'s list (conditionals.known.ts), each with words its branch draws', () => {
  assert.deepEqual(listProblems(findConditionals(), LISTS), []);
});

/** A throwaway app: `files` (path -> source) under a temporary folder, read by `findConditionals` with the keys given. */
function probe(files: Record<string, string>, keys: string[]): Conditional[] {
  const dir = mkdtempSync(join(tmpdir(), 'conditionals-'));
  try {
    const all = { 'src/modules/languages/index.ts': 'export const t = (key: string, lang: string): string => key + lang;\n', ...files };
    for (const [path, source] of Object.entries(all)) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), source);
    }
    return findConditionals(dir, keys);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const KEYS = ['m.hello', 'm.other', 'm.back', 'm.hint', 'm.helper', 'm.server'];

/** The reviewer's probes of p6-f02-01 m1 round 2 finding 1, each behind a condition no value the drive tries reaches, and what must not count. */
const SCREEN = `import { t } from '../languages/index.ts';
import { helperWords, plainHelper } from './helper.ts';
function Field(props: { hint?: string; tone?: 'warn' | 'err' }) {
  return <label className={props.tone}>{props.hint && <span>{props.hint}</span>}</label>;
}
export function Screen({ lit, hintOn, toneOn, classOn, titleOn, msgOn, count, quoteError }: Record<string, boolean> & { count: number }) {
  const revMsg = <p>{t('m.other', 'en')}</p>;
  return (
    <div>
      {lit && 'LiteralFar words'}
      <Field hint={hintOn ? 'Retry soon' : ''} />
      <Field hint={t('m.hint', 'en')} />
      <Field tone={toneOn ? 'warn' : 'err'} />
      <span className={classOn ? 'on' : undefined}>{t('m.back', 'en')}</span>
      <span title={titleOn ? 'Shown title' : undefined}>x</span>
      {msgOn && revMsg}
      {count > 3 && count}
      {helperWords(count)}
      {plainHelper(count)}
      {quoteError && <b>{t('m.hello', 'en')}</b>}
    </div>
  );
}
`;
const HELPER = `import { t } from '../languages/index.ts';
export function helperWords(n: number): string {
  if (n > 100000) return t('m.helper', 'en');
  return '';
}
export function plainHelper(n: number): string {
  if (n > 200000) return 'English from a helper';
  return '';
}
`;
const SERVER = `import { t } from '../languages/index.ts';
export function notAScreen(n: number): string {
  if (n > 1) return t('m.server', 'en');
  return '';
}
`;
let cached: Conditional[] | undefined;
const found = () => (cached ??= probe({ 'src/modules/m/screen.tsx': SCREEN, 'src/modules/m/helper.ts': HELPER, 'src/modules/m/server.ts': SERVER }, KEYS));
const conditions = (cs: Conditional[]) => cs.map((c) => `${c.file}: ${c.condition}`).sort();

test('p6-f02-01 m2 AC1 (a)-(c): a plain string branch, a branch that is a variable, and a conditional in a .ts helper a screen uses are found', () => {
  const cs = conditions(found());
  for (const c of [
    'src/modules/m/screen.tsx: lit', // (a) {c && 'x'}
    'src/modules/m/screen.tsx: hintOn', // (a) hint={c ? 'x' : ''}, a prop the component shows
    'src/modules/m/screen.tsx: titleOn', // (a) an attribute a visitor sees
    'src/modules/m/screen.tsx: msgOn', // (b) {c && msg}, msg holding JSX
    'src/modules/m/helper.ts: n > 100000', // (c) a .ts helper the screen imports
    'src/modules/m/screen.tsx: quoteError',
    'src/modules/m/screen.tsx: props.hint',
  ]) assert.ok(cs.includes(c), `${c} was not found; found ${cs.join(' | ')}`);
});

test('p6-f02-01 m2 AC1: what draws no words is not a conditional to list: a class name, a prop the component does not show, a number, a .ts file no screen imports', () => {
  const cs = conditions(found());
  for (const c of ['src/modules/m/screen.tsx: classOn', 'src/modules/m/screen.tsx: toneOn', 'src/modules/m/screen.tsx: count > 3', 'src/modules/m/server.ts: n > 1']) {
    assert.ok(!cs.includes(c), `${c} draws no words but was found`);
  }
});

test(
  'Limits, plainly (p6-f02-01 m2 AC1): conditionals are found by the shape of the code, so these are not: a `switch`; a `.map` or ' +
    '`.filter` over state; a lookup table; `||` and `??`; a plain string (no JSX, no `t(`) that a `.ts` helper returns; a `.ts` file of ' +
    'another module, or one reached only through an index; and the words a function of another module draws are not tied to a branch. ' +
    'A key two branches draw proves only that one of them was reached. The rendered check still reads every word such a state shows ' +
    'once the drive reaches it',
  () => {
    const cs = conditions(found());
    assert.ok(!cs.includes('src/modules/m/helper.ts: n > 200000'), 'a plain string from a helper is found now: take it off the limits');
  },
);

const lists = (entries: Listed['entries'], list = 'src/modules/m/conditionals.known.ts'): Listed[] => [{ list, entries }];

test('p6-f02-01 m2 AC2: an entry that names no key, or a key its branch does not draw, fails; a key it draws passes', () => {
  const cs = found().filter((c) => c.condition === 'quoteError');
  assert.equal(cs.length, 1);
  const quote = { file: 'screen.tsx', condition: 'quoteError' };
  assert.deepEqual(listProblems(cs, lists([{ ...quote, reaches: ['m.hello'] }]), KEYS), []);
  assert.match(listProblems(cs, lists([{ ...quote, reaches: [] }]), KEYS).join('\n'), /quoteError: names no key/);
  assert.match(listProblems(cs, lists([{ ...quote, reaches: ['m.back'] }]), KEYS).join('\n'), /"m\.back" is not a word its branch draws/);
  assert.match(listProblems(cs, lists([{ ...quote, reaches: ['m.nope'] }]), KEYS).join('\n'), /"m\.nope" is not a catalogue key/);
});

test('p6-f02-01 m2 AC2: a key reaches a branch through a variable, a helper it calls, and a prop its pages pass', () => {
  const by = (c: string) => found().find((x) => x.condition === c)?.owns ?? [];
  assert.deepEqual(by('msgOn'), ['m.other']);
  assert.deepEqual(by('n > 100000'), ['m.helper']);
  assert.deepEqual(by('props.hint'), ['m.hint']);
});

test('p6-f02-01 m2 AC5: a conditional is listed in its own module\'s list; one not listed, one gone, a list at src/app\'s root and a screen file at src/app\'s root fail', () => {
  const cs = found().filter((c) => c.condition === 'quoteError');
  assert.match(listProblems(cs, [], KEYS).join('\n'), /quoteError \(line \d+\) is not in src\/modules\/m\/conditionals\.known\.ts/);
  assert.match(listProblems([], lists([{ file: 'screen.tsx', condition: 'gone', reaches: ['m.hello'] }]), KEYS).join('\n'), /gone is listed and is not in the code/);
  assert.match(listProblems([], lists([], 'src/app/conditionals.known.ts'), KEYS).join('\n'), /src\/app\/conditionals\.known\.ts: a list goes at the top of a module/);
  assert.match(listProblems([], lists([], 'src/modules/m/deeper/conditionals.known.ts'), KEYS).join('\n'), /deeper\/conditionals\.known\.ts: a list goes/);
  const atRoot = { file: 'src/app/error-screen.tsx', condition: 'c', line: 3, owns: ['m.hello'] };
  assert.match(listProblems([atRoot], [], KEYS).join('\n'), /src\/app\/error-screen\.tsx:3 \(c\): no list can hold it/);
  const inRoute = { file: 'src/app/new/page.tsx', condition: 'c', line: 3, owns: ['m.hello'] };
  assert.deepEqual(listProblems([inRoute], lists([{ file: 'page.tsx', condition: 'c', reaches: ['m.hello'] }], 'src/app/new/conditionals.known.ts'), KEYS), []);
});

test('p6-f02-01 m2: a conditional the drive cannot reach is named with the reason, never listed bare: a short reason fails', () => {
  const cs = found().filter((c) => c.condition === 'quoteError');
  const entry = { file: 'screen.tsx', condition: 'quoteError', reaches: ['m.hello'] };
  assert.deepEqual(listProblems(cs, lists([{ ...entry, unreached: 'only a form sent by hand is told this; test/x.test.ts reads the words' }]), KEYS), []);
  assert.match(listProblems(cs, lists([{ ...entry, unreached: 'n/a' }]), KEYS).join('\n'), /quoteError: says too little about why the drive cannot reach it/);
});
