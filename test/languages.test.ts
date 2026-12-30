import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, OFFERED, dir, digitsToAscii, pickLang, t } from '../src/modules/languages/index.ts';

test('knows nine languages and offers English and Hindi only in the core', () => {
  assert.equal(LANGS.length, 9);
  assert.deepEqual(
    LANGS.map((l) => l.code).sort(),
    ['bn', 'en', 'hi', 'kn', 'ml', 'mr', 'ta', 'te', 'ur'],
  );
  assert.deepEqual([...OFFERED], ['en', 'hi']);
  assert.deepEqual(
    LANGS.filter((l) => l.offered).map((l) => l.code),
    ['en', 'hi'],
  );
});

test('p6-f02-17: each language\'s script and direction are the book schema\'s own pair for its code', async () => {
  const { readFileSync } = await import('node:fs');
  const schema = JSON.parse(readFileSync(new URL('../src/modules/book-model/book-schema.json', import.meta.url), 'utf8'));
  const pairs = (schema.$defs.Language.enum as { code: string; script: string; direction: string }[]).map((l) => `${l.code} ${l.script} ${l.direction}`).sort();
  assert.deepEqual(LANGS.map((l) => `${l.code} ${l.script} ${l.dir}`).sort(), pairs);
});

test('each language is named in its own words, and Urdu runs right to left', () => {
  const name = (c: string) => LANGS.find((l) => l.code === c)?.name;
  assert.equal(name('en'), 'English');
  assert.equal(name('hi'), 'हिन्दी');
  assert.equal(dir('en'), 'ltr');
  assert.equal(dir('hi'), 'ltr');
  assert.equal(dir('ur'), 'rtl');
});

test('pickLang: first offered language of the browser list, by q then written order', () => {
  assert.equal(pickLang({ accept: 'hi-IN,hi;q=0.9,en;q=0.8' }), 'hi');
  assert.equal(pickLang({ accept: 'fr,hi;q=0.8,en;q=0.5' }), 'hi');
  assert.equal(pickLang({ accept: 'en;q=0.5,hi;q=0.9' }), 'hi');
  assert.equal(pickLang({ accept: 'hi;q=0.5,en;q=0.5' }), 'hi');
  assert.equal(pickLang({ accept: 'en,hi' }), 'en');
});

test('pickLang: English when the list holds nothing the app offers, or nothing', () => {
  assert.equal(pickLang({ accept: 'fr,de;q=0.8,ta' }), 'en');
  assert.equal(pickLang({ accept: '' }), 'en');
  assert.equal(pickLang({}), 'en');
  assert.equal(pickLang({ accept: 'hi;q=0' }), 'en');
  assert.equal(pickLang({ accept: '*' }), 'en');
});

test('pickLang: an account language, then a chosen one, beat the browser, when offered', () => {
  assert.equal(pickLang({ account: 'hi', chosen: 'en', accept: 'en' }), 'hi');
  assert.equal(pickLang({ chosen: 'hi', accept: 'en' }), 'hi');
  assert.equal(pickLang({ account: 'ta', chosen: 'hi', accept: 'en' }), 'hi');
  assert.equal(pickLang({ account: 'ta', chosen: 'ur', accept: 'hi' }), 'hi');
});

test('t: Hindi shows the Hindi entries, English the English ones', () => {
  assert.equal(t('nav.newBook', 'en'), 'New book');
  assert.equal(t('nav.newBook', 'hi'), 'नई किताब');
  assert.notEqual(t('form.topic.label', 'hi'), t('form.topic.label', 'en'));
});

test('p6-f02-18 AC4: the author field\'s label, hint and message are in English and in Hindi', () => {
  assert.equal(t('form.author.label', 'en'), 'Author name');
  for (const key of ['form.author.label', 'form.author.hint', 'form.error.author'] as const) {
    assert.notEqual(t(key, 'hi'), t(key, 'en'), key);
    assert.match(t(key, 'hi'), /[\u0900-\u097F]/, key);
  }
});

test('t: fills {params}, and refuses an unknown key or a language with no words', () => {
  assert.equal(t('rail.label', 'en', { n: 1, total: 4 }), 'Step 1 of 4');
  assert.throws(() => t('no.such.key' as never, 'en'), /no\.such\.key/);
  assert.throws(() => t('nav.newBook', 'ta' as never), /ta/);
});

test('every English key has a Hindi entry, and the reverse', async () => {
  const en = await import('../src/modules/languages/catalogue/en.ts');
  const hi = await import('../src/modules/languages/catalogue/hi.ts');
  assert.deepEqual(Object.keys(hi.default).sort(), Object.keys(en.default).sort());
  for (const [k, v] of Object.entries(hi.default)) assert.ok((v as string).length > 0, k);
});

test('the Hindi entries are Hindi: each holding a letter of its own holds a Devanagari one', async () => {
  const hi = (await import('../src/modules/languages/catalogue/hi.ts')).default as Record<string, string>;
  for (const [k, v] of Object.entries(hi)) {
    if (!/\p{L}/u.test(v.replace(/\{\w+\}/g, ''))) continue;
    assert.match(v, /[\u0900-\u097F]/, `${k} has no Devanagari`);
  }
});

test('p6-f03-04: an entry with no letter of its own is the same in English and Hindi, so the exemption above hides no English', async () => {
  const en = (await import('../src/modules/languages/catalogue/en.ts')).default as Record<string, string>;
  const hi = (await import('../src/modules/languages/catalogue/hi.ts')).default as Record<string, string>;
  const letterless = Object.keys(hi).filter((k) => !/\p{L}/u.test(hi[k].replace(/\{\w+\}/g, '')));
  assert.deepEqual(letterless, ['book.copyright']);
  for (const k of letterless) assert.equal(hi[k], en[k]);
});

test('AC3 (p6-f02-08): digitsToAscii turns every script digit of the nine languages into 0-9 and leaves the rest as it is', () => {
  const ten = (zero: number) => Array.from({ length: 10 }, (_, i) => String.fromCodePoint(zero + i)).join('');
  for (const [script, zero] of [['Devanagari', 0x966], ['Bengali', 0x9e6], ['Tamil', 0xbe6], ['Telugu', 0xc66], ['Kannada', 0xce6], ['Malayalam', 0xd66], ['Arabic-Indic', 0x660], ['Urdu', 0x6f0]] as const) {
    assert.equal(digitsToAscii(ten(zero)), '0123456789', script);
  }
  assert.equal(digitsToAscii('३०'), '30');
  assert.equal(digitsToAscii(' 30.5 abc क'), ' 30.5 abc क');
  assert.equal(digitsToAscii('p३ ५'), 'p3 5');
  assert.equal(digitsToAscii(''), '');
});

test('p6-f02-16.m1 AC1: the Hindi "not offered yet" note says nothing was priced (कीमत), not that nothing was decided (तय)', () => {
  assert.match(t('form.notYet.note', 'hi'), /कीमत/);
  assert.doesNotMatch(t('form.notYet.note', 'hi'), /तय/);
  assert.match(t('form.notYet.note', 'en'), /priced/);
});
