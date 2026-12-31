import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { COUNTS, findConditionals, listProblems, LISTS, type Conditional, type Listed } from './helpers/conditionals.ts';
import { t, type Key } from '../src/modules/languages/index.ts';
import { en, hi } from '../src/modules/languages/catalogue/index.ts';
import { problemText } from '../src/modules/orders/problem-words.ts';

/** The app's conditionals, found once for the whole file (p6-f02-01 m5 AC5: a second scan of the app costs seconds of every run). */
let appScan: Conditional[] | undefined;
const appConditionals = () => (appScan ??= findConditionals());

test('AC15 (d): every conditional that draws words is in its module\'s or route folder\'s list (conditionals.known.ts), each with words its branch draws', () => {
  assert.deepEqual(listProblems(appConditionals(), LISTS), []);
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

/** A throwaway app holding `tests` (path -> source), for `listProblems` to look the tests an `unreached` reason names up in. */
function withTests<T>(tests: Record<string, string>, run: (base: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'conditionals-tests-'));
  try {
    for (const [path, source] of Object.entries(tests)) {
      mkdirSync(join(dir, dirname(path)), { recursive: true });
      writeFileSync(join(dir, path), source);
    }
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const quoteEntry = { file: 'screen.tsx', condition: 'quoteError', reaches: ['m.hello'] };
const quoteProblems = (unreached: string, tests: Record<string, string>) =>
  withTests(tests, (base) =>
    listProblems(found().filter((c) => c.condition === 'quoteError'), lists([{ ...quoteEntry, unreached }]), KEYS, base).join('\n'),
  );

test('p6-f02-01 m2: a conditional the drive cannot reach is named with the reason, never listed bare: a short reason fails', () => {
  const cs = found().filter((c) => c.condition === 'quoteError');
  const reads = { 'test/x.test.ts': "assert.ok(page.has('m.hello'));" };
  assert.equal(quoteProblems('only a form sent by hand is told this; test/x.test.ts reads the words', reads), '');
  assert.match(listProblems(cs, lists([{ ...quoteEntry, unreached: 'n/a' }]), KEYS).join('\n'), /quoteError: says too little about why the drive cannot reach it/);
});

test('p6-f02-01 m3 AC1: an unreached reason that names no test file fails', () => {
  assert.match(quoteProblems('only a form sent by hand is told this; some test reads its words, trust us', {}), /quoteError: names no test file/);
  assert.match(quoteProblems('only a form sent by hand is told this; src/x.test.ts and test/x.ts read it', {}), /quoteError: names no test file/);
});

test('p6-f02-01 m3 AC1: an unreached reason that names a test file that does not exist fails (the reviewer\'s probe: test/nope.test.ts)', () => {
  const reason = 'only a quote the server refuses gets this; test/nope.test.ts reads its words';
  assert.match(quoteProblems(reason, {}), /quoteError: test\/nope\.test\.ts does not exist/);
  assert.match(quoteProblems(reason, { 'test/other.test.ts': 'm.hello' }), /test\/nope\.test\.ts does not exist/);
});

test('p6-f02-01 m3 AC1: an unreached reason whose test does not read the words of a key fails; one that reads each key (or its words) passes', () => {
  const reason = 'only a quote the server refuses gets this; test/x.test.ts reads its words';
  assert.match(quoteProblems(reason, { 'test/x.test.ts': "assert.ok(true, 'nothing about the page');" }), /quoteError: "m\.hello": no test it names reads its words/);
  const two = { ...quoteEntry, reaches: ['m.hello', 'm.back'] };
  const cs = found().filter((c) => c.condition === 'quoteError');
  const one = withTests({ 'test/x.test.ts': "t('m.hello', 'en')" }, (base) => listProblems(cs, lists([{ ...two, unreached: reason }]), KEYS, base).join('\n'));
  assert.match(one, /"m\.back": no test it names reads its words/);
  assert.doesNotMatch(one, /"m\.hello": no test it names reads/);
  const both = withTests({ 'test/x.test.ts': "t('m.hello'); t('m.back')" }, (base) => listProblems(cs, lists([{ ...two, unreached: reason }]), KEYS, base).join('\n'));
  assert.doesNotMatch(both, /no test it names reads/);
  const named = withTests({ 'test/x.test.ts': "t('m.hello')", 'test/y.test.ts': "t('m.back')" }, (base) =>
    listProblems(cs, lists([{ ...two, unreached: 'only a quote the server refuses gets this; test/x.test.ts and test/y.test.ts read its words' }]), KEYS, base).join('\n'),
  );
  assert.doesNotMatch(named, /no test it names reads/);
});

/** What `listProblems` says of the quoteError entry, reaching `key`, whose reason names `file`, holding `source`. */
const readBy = (source: string, key = 'm.hello', file = 'test/x.test.ts') =>
  withTests({ [file]: source }, (base) =>
    listProblems(
      [{ file: 'src/modules/m/screen.tsx', condition: 'quoteError', line: 1, owns: [key] }],
      lists([{ ...quoteEntry, reaches: [key], unreached: `only a quote the server refuses gets this; ${file} reads its words` }]),
      [key],
      base,
    ).join('\n'),
  );

test('p6-f02-01 m5 AC1: a test reads a key only by writing the whole key as a string; its words, in English or in Hindi, are not enough', () => {
  for (const source of ["t('m.hello', 'en')", 't("m.hello", "hi")', 'say(`m.hello`)', "const keys = ['m.other', 'm.hello'];"]) {
    assert.doesNotMatch(readBy(source), /no test it names reads/, source);
  }
  // A real key, for its words, built so this file does not write it whole (round 1 L1: a reason naming this file would prove it).
  const key = ['form', 'error', 'type'].join('.');
  for (const words of [(en as Record<string, string>)[key], (hi as Record<string, string>)[key]]) {
    assert.match(readBy(`assert.match(page, /${words}/); assert.ok(page.includes(${JSON.stringify(words)}));`, key), /no test it names reads/, words);
  }
});

test('p6-f02-01 m5 AC1: the reviewer\'s probe: form.back said to be read by test/billing.test.ts, which only holds "Back" inside retryBackoff, fails', () => {
  const back = ['form', 'back'].join('.'); // built, not written whole (round 1 L1)
  const cs = [{ file: 'src/modules/orders/order-form.tsx', condition: 'quoteError', line: 1, owns: [back] }];
  const entry = { file: 'order-form.tsx', condition: 'quoteError', reaches: [back], unreached: 'only a quote the server refuses gets this; test/billing.test.ts reads its words' };
  assert.match(listProblems(cs, lists([entry], 'src/modules/orders/conditionals.known.ts')).join('\n'), /"form\.back": no test it names reads/);
});

test('p6-f02-01 m5 round 1 L1: this file writes no catalogue key whole but the two its m3 test reads, so a reason naming it proves no other key', () => {
  const readHere = ['form.error.language.notOffered', 'form.error.tier.notForSale'];
  const others = Object.keys(en).filter((k) => !readHere.includes(k));
  const cs = [{ file: 'src/modules/orders/order-form.tsx', condition: 'quoteError', line: 1, owns: others }];
  const entry = { file: 'order-form.tsx', condition: 'quoteError', reaches: others, unreached: 'only a quote the server refuses gets this; test/conditionals.test.ts reads its words' };
  const unread = new Set(
    listProblems(cs, lists([entry], 'src/modules/orders/conditionals.known.ts'))
      .map((p) => /"([^"]+)": no test it names reads/.exec(p)?.[1])
      .filter((k) => k !== undefined),
  );
  assert.deepEqual(others.filter((k) => !unread.has(k)), [], 'catalogue keys this file writes whole: build a fixture\'s key so it is not one string');
  assert.ok(unread.has(['form', 'back'].join('.')), 'the reviewer\'s probe naming this file must fail too');
});

test('p6-f02-01 m5 AC2: a key in a comment, a key that is only the start of a longer key, or one in a template with a hole, is not read', () => {
  for (const source of [
    '// m.hello',
    "// t('m.hello', 'en')",
    "/* t('m.hello', 'en') */",
    "/** t('m.hello') */ export {};",
    "t('m.hello.more', 'en')",
    "t('m.hellos')",
    'say(`m.hello${x}`)',
    "assert.match(page, /m.hello/)",
  ]) {
    assert.match(readBy(source), /"m\.hello": no test it names reads/, source);
  }
});

test('p6-f02-01 m5 AC2: a test file named in a reason sits directly in test/; one in a subfolder of test/, which npm test does not run, fails', () => {
  const problems = readBy("assert.fail(t('m.hello'))", 'm.hello', 'test/sub/x.test.ts');
  assert.match(problems, /test\/sub\/x\.test\.ts is in a subfolder of test\//);
  assert.match(problems, /"m\.hello": no test it names reads/);
  assert.doesNotMatch(readBy("assert.fail(t('m.hello'))"), /subfolder|no test it names reads/);
});

test('p6-f02-01 m3 AC1: the unreached entries of the app each name a test that reads their words', () => {
  const unreached = LISTS.flatMap(({ entries }) => entries).filter((e) => e.unreached !== undefined);
  assert.ok(unreached.length >= 2, 'the two entries of orders are gone: this test is now about nothing');
  assert.deepEqual(listProblems(appConditionals(), LISTS).filter((p) => /names no test file|does not exist|no test it names reads|subfolder/.test(p)), []);
  assert.equal(COUNTS.appScans, 1, 'the app was scanned again: read the scan AC15 (d) makes');
});

test('p6-f02-01 m3 AC1: the words of the two messages only a form sent by hand is told are read here, in English and in Hindi', () => {
  for (const lang of ['en', 'hi'] as const) {
    assert.equal(problemText({ field: 'language', reason: 'not-offered' }, lang), t('form.error.language.notOffered', lang));
    assert.equal(problemText({ field: 'tier', reason: 'not-for-sale' }, lang), t('form.error.tier.notForSale', lang));
  }
  assert.equal(t('form.error.language.notOffered', 'en'), 'That book language is not offered. Choose one from the list.');
  assert.equal(t('form.error.tier.notForSale', 'en'), 'That choice is not for sale yet. Choose another.');
  for (const key of ['form.error.language.notOffered', 'form.error.tier.notForSale'] as Key[]) assert.notEqual(t(key, 'hi'), t(key, 'en'), key);
});

/** Function A calls B, then returns JSX; B calls A. Where the cycle is entered must not change what either draws. */
const CYCLE_A_FIRST = `export function Screen({ c, d }: { c: boolean; d: boolean }) {
  return (
    <div>
      {d && A()}
      {c && B()}
    </div>
  );
}
const render = (_: unknown): void => {};
function A(): number {
  B();
  render(<i>cycle</i>);
  return 1;
}
function B(): number {
  A();
  return 1;
}
`;
const CYCLE_B_FIRST = CYCLE_A_FIRST.replace('{d && A()}\n      {c && B()}', '{c && B()}\n      {d && A()}');

test('p6-f02-01 m3 AC2: draws gives the same answer whatever order a cycle of functions is visited in', () => {
  const cs = probe({ 'src/modules/m/a-first.tsx': CYCLE_A_FIRST, 'src/modules/m/b-first.tsx': CYCLE_B_FIRST }, KEYS);
  const seen = conditions(cs);
  for (const file of ['a-first', 'b-first']) {
    for (const c of ['c', 'd']) assert.ok(seen.includes(`src/modules/m/${file}.tsx: ${c}`), `${file}: {${c} && ...} was not found; found ${seen.join(' | ')}`);
  }
});

test('p6-f02-01 m5 AC3: a function that calls back into one still being read, then calls one that is done, still draws what that read finds (mutant M10)', () => {
  // The reviewer's fixture: B goes back into A, then calls D, which draws nothing and is read to the end inside B's read.
  const late = `export function Screen({ a, b }: { a: boolean; b: boolean }) {
  return (
    <div>
      {a && A()}
      {b && B()}
    </div>
  );
}
const render = (_: unknown): void => {};
function A(): number {
  B();
  render(<i>x</i>);
  return 1;
}
function B(): number {
  A();
  D();
  return 1;
}
function D(): number {
  return 1;
}
`;
  // A three-function cycle: Q waits on P through R; it must not settle on its own once R is done.
  const deep = `export function Screen({ p, q }: { p: boolean; q: boolean }) {
  return (
    <div>
      {p && P()}
      {q && Q()}
    </div>
  );
}
const render = (_: unknown): void => {};
function P(): number {
  Q();
  render(<i>x</i>);
  return 1;
}
function Q(): number {
  R();
  return 1;
}
function R(): number {
  P();
  return 1;
}
`;
  const seen = conditions(probe({ 'src/modules/m/late.tsx': late, 'src/modules/m/deep.tsx': deep }, KEYS));
  for (const c of ['late.tsx: a', 'late.tsx: b', 'deep.tsx: p', 'deep.tsx: q']) {
    assert.ok(seen.includes(`src/modules/m/${c}`), `${c} was not found; found ${seen.join(' | ')}`);
  }
});

/**
 * The reviewer's probe of finding 4: `layers` layers of two helpers, each calling both helpers of the next layer, the last calling a
 * recursive helper that draws nothing. Every path through the layers reaches it.
 */
const layered = (layers: number) => {
  const fns = ['function R(n: number): number {\n  return n > 0 ? R(n - 1) : 0;\n}'];
  for (let i = 0; i < layers; i++) {
    for (const side of ['a', 'b']) {
      const body = i === layers - 1 ? 'R(3)' : `L${i + 1}a() + L${i + 1}b()`;
      fns.push(`function L${i}${side}(): number {\n  return ${body};\n}`);
    }
  }
  return `export function Screen({ c }: { c: boolean }) {\n  return <div>{c && L0a() + L0b()}</div>;\n}\n${fns.join('\n')}\n`;
};

test('p6-f02-01 m5 AC4: a recursive helper reached through many paths is read once: 20 layers of helpers cost a count of reads of draws that grows with the helpers, not the paths', () => {
  const layers = 20;
  const before = COUNTS.drawsReads;
  const started = Date.now();
  probe({ 'src/modules/m/layers.tsx': layered(layers) }, KEYS);
  const reads = COUNTS.drawsReads - before;
  // Each function body and each branch is read at most once: about 2 per helper and a few more, never 2^20.
  assert.ok(reads > 0 && reads <= 4 * (2 * layers + 1) + 10, `draws read ${reads} times for ${2 * layers + 1} helpers`);
  assert.ok(Date.now() - started < 60_000, `the probe took ${Date.now() - started} ms`);
});

test('p6-f02-01 m5 round 1 L2: a cycle and a self-recursion that draw nothing are not reported, whichever read reaches them first', () => {
  // T draws and calls S first; S only calls itself. U and V call each other and draw nothing; R counts down.
  const quiet = `export function Screen({ c, d, e, f }: { c: boolean; d: boolean; e: boolean; f: boolean }) {
  return (
    <div>
      {d && T()}
      {c && S()}
      {e && U()}
      {f && R(3)}
    </div>
  );
}
const render = (_: unknown): void => {};
function T(): number {
  S();
  render(<i>x</i>);
  return 1;
}
function S(): number {
  S();
  return 1;
}
function U(): number {
  V();
  return 1;
}
function V(): number {
  U();
  return 1;
}
function R(n: number): number {
  return n > 0 ? R(n - 1) : 0;
}
`;
  assert.deepEqual(conditions(probe({ 'src/modules/m/quiet.tsx': quiet }, KEYS)), ['src/modules/m/quiet.tsx: d']);
});
