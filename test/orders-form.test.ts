import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BOOK_TYPES,
  TIERS,
  LEVELS,
  EXTRAS,
  emptyForm,
  extrasOffered,
  chooseType,
  toggleExtra,
  bookLanguages,
  MIN_PAGES,
  LEVEL_DEFAULT,
  levelFor,
  readPages,
  checkForm,
  parseForm,
  type FormState,
  type Problem,
} from '../src/modules/orders/form-model.ts';
import { problemText } from '../src/modules/orders/problem-words.ts';
import { t } from '../src/modules/languages/index.ts';
import { hi } from '../src/modules/languages/catalogue/index.ts';

test('the form offers the four book types, three tiers, four reader levels and five extras', () => {
  assert.deepEqual([...BOOK_TYPES], ['course', 'reference', 'howto', 'picture']);
  assert.deepEqual([...TIERS], ['basic', 'standard', 'premium']);
  assert.deepEqual([...LEVELS], ['child', 'teen', 'adult', 'expert']);
  assert.deepEqual([...EXTRAS], ['mcq', 'qna', 'checklist', 'tips', 'worksheets']);
});

test('book language: English and Hindi only, in their own names', () => {
  assert.deepEqual(bookLanguages(), [
    { code: 'en', name: 'English' },
    { code: 'hi', name: 'हिन्दी' },
  ]);
});

test('an empty form has no topic, nothing chosen, no extras and no tick; p6-f02-18 AC2: the author name starts empty', () => {
  assert.deepEqual(emptyForm(), {
    topic: '',
    author: '',
    sensitive: false,
    type: null,
    language: null,
    tier: null,
    pages: '',
    level: null,
    extras: [],
  });
});

test('all five extras are offered for a course, a case book and a how-to', () => {
  for (const type of ['course', 'reference', 'howto'] as const) {
    assert.deepEqual(extrasOffered(type), ['mcq', 'qna', 'checklist', 'tips', 'worksheets']);
  }
});

test('the picture book is offered no checklist, and every other extra', () => {
  assert.deepEqual(extrasOffered('picture'), ['mcq', 'qna', 'tips', 'worksheets']);
});

test('no type chosen yet offers the checklist too', () => {
  assert.ok(extrasOffered(null).includes('checklist'));
});

test('a checklist chosen before switching to a picture book is no longer chosen', () => {
  let f = chooseType(emptyForm(), 'course');
  f = toggleExtra(f, 'checklist');
  f = toggleExtra(f, 'tips');
  assert.deepEqual([...f.extras].sort(), ['checklist', 'tips']);
  f = chooseType(f, 'picture');
  assert.deepEqual(f.extras, ['tips']);
  f = chooseType(f, 'course');
  assert.deepEqual(f.extras, ['tips'], 'switching back does not bring it back');
});

test('a checklist cannot be added to a picture book', () => {
  const f = toggleExtra(chooseType(emptyForm(), 'picture'), 'checklist');
  assert.deepEqual(f.extras, []);
});

test('toggling an extra twice leaves it off; the form is not changed in place', () => {
  const a = emptyForm();
  const b = toggleExtra(a, 'mcq');
  assert.deepEqual(a.extras, []);
  assert.deepEqual(b.extras, ['mcq']);
  assert.deepEqual(toggleExtra(b, 'mcq').extras, []);
});

const full = (o: Partial<FormState> = {}): FormState => ({ ...emptyForm(), topic: 'Bees', author: 'Maya Rao', type: 'course', language: 'en', tier: 'basic', pages: '30', ...o });
const limits = { basic: 50, premium: 300 };

test('AC2 (p6-f02-08): the fewest pages is 24', () => {
  assert.equal(MIN_PAGES, 24);
});

test('AC3: readPages reads a whole number in 0-9 or in a script\'s own digits, and nothing else', () => {
  assert.equal(readPages('30'), 30);
  assert.equal(readPages(' 30 '), 30);
  assert.equal(readPages('३०'), 30);
  assert.equal(readPages('030'), 30);
  assert.equal(readPages('-5'), -5);
  for (const bad of ['', '  ', '30.5', '३०.५', 'abc', '3 0', '1e2', '0x10', '30,5', '+', '--5']) assert.equal(readPages(bad), null, JSON.stringify(bad));
});

test('AC1: an empty form lacks the topic, author name, type, language, tier and pages, in that order', () => {
  assert.deepEqual(
    checkForm(emptyForm(), limits).map((p) => `${p.field}:${p.reason}`),
    ['topic:missing', 'author:missing', 'type:missing', 'language:missing', 'tier:missing', 'pages:missing'],
  );
  assert.deepEqual(checkForm(full({ topic: '  \n ' }), limits), [{ field: 'topic', reason: 'missing' }]);
  assert.deepEqual(checkForm(full(), limits), []);
  assert.deepEqual(checkForm(full({ language: 'hi', type: 'picture', tier: 'premium', pages: '300' }), limits), []);
});

test('AC1: a book language the core does not offer is named, and so is a tier that is not for sale', () => {
  assert.deepEqual(checkForm(full({ language: 'fr' }), limits), [{ field: 'language', reason: 'not-offered' }]);
  assert.deepEqual(checkForm(full({ language: 'mr' }), limits), [{ field: 'language', reason: 'not-offered' }]);
  assert.deepEqual(checkForm(full({ tier: 'standard' }), limits), [{ field: 'tier', reason: 'not-for-sale' }]);
});

test('AC2: 24 to the tier\'s maximum is accepted; below or above is refused with the range', () => {
  for (const pages of ['24', '25', '50']) assert.deepEqual(checkForm(full({ pages }), limits), [], pages);
  assert.deepEqual(checkForm(full({ pages: '23' }), limits), [{ field: 'pages', reason: 'too-few', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(checkForm(full({ pages: '0' }), limits), [{ field: 'pages', reason: 'too-few', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(checkForm(full({ pages: '-5' }), limits), [{ field: 'pages', reason: 'too-few', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(checkForm(full({ pages: '51' }), limits), [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(checkForm(full({ pages: '99999999999999999999' }), limits), [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
});

test('AC2: a change to a tier whose maximum is below the count is refused; to one that holds it, accepted', () => {
  assert.deepEqual(checkForm(full({ tier: 'premium', pages: '120' }), limits), []);
  assert.deepEqual(checkForm(full({ tier: 'basic', pages: '120' }), limits), [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
  assert.deepEqual(checkForm(full({ tier: 'premium', pages: '301' }), limits), [{ field: 'pages', reason: 'too-many', tier: 'premium', range: [24, 300] }]);
});

test('AC3: a count that is not a whole number is refused as that, with the range; a script\'s own digits are read', () => {
  for (const pages of ['30.5', 'abc', '३०.५']) {
    assert.deepEqual(checkForm(full({ pages }), limits), [{ field: 'pages', reason: 'not-whole', tier: 'basic', range: [24, 50] }], pages);
  }
  assert.deepEqual(checkForm(full({ pages: '३०' }), limits), []);
  assert.deepEqual(checkForm(full({ pages: '५१' }), limits), [{ field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] }]);
});

test('AC3: with no tier to give a range, a count is still refused for not being whole or being below 24, with no range', () => {
  assert.deepEqual(checkForm(full({ tier: null, pages: 'abc' }), limits), [{ field: 'tier', reason: 'missing' }, { field: 'pages', reason: 'not-whole', tier: null, range: null }]);
  assert.deepEqual(checkForm(full({ tier: 'standard', pages: '3' }), limits), [{ field: 'tier', reason: 'not-for-sale' }, { field: 'pages', reason: 'too-few', tier: null, range: null }]);
  assert.deepEqual(checkForm(full({ tier: null, pages: '400' }), limits), [{ field: 'tier', reason: 'missing' }]);
});

test('AC4: the default reader level of each type', () => {
  assert.deepEqual(LEVEL_DEFAULT, { picture: 'child', reference: 'expert', course: 'adult', howto: 'adult' });
  assert.equal(levelFor(full({ type: 'picture' })), 'child');
  assert.equal(levelFor(full({ type: 'reference' })), 'expert');
  assert.equal(levelFor(full({ type: 'course' })), 'adult');
  assert.equal(levelFor(full({ type: 'howto' })), 'adult');
  assert.equal(levelFor(full({ type: 'course', level: 'teen' })), 'teen');
  assert.equal(levelFor(full({ type: null })), null);
  assert.equal(levelFor(full({ type: null, level: 'expert' })), 'expert');
});

test('p6-f02-18 AC3: an author name that is empty or only spaces is named, alone, after the topic', () => {
  for (const author of ['', ' ', '  \n\t ']) assert.deepEqual(checkForm(full({ author }), limits), [{ field: 'author', reason: 'missing' }], JSON.stringify(author));
  assert.deepEqual(checkForm(full({ author: 'M' }), limits), []);
  assert.deepEqual(checkForm(full({ topic: '', author: '' }), limits), [{ field: 'topic', reason: 'missing' }, { field: 'author', reason: 'missing' }]);
});

test('p6-f02-18 AC3: the missing author name is named in English and in Hindi, in the catalogue\'s words', () => {
  const missing = { field: 'author', reason: 'missing' } as const;
  assert.equal(problemText(missing, 'en'), t('form.error.author', 'en'));
  assert.equal(problemText(missing, 'hi'), t('form.error.author', 'hi'));
  assert.match(problemText(missing, 'en'), /author/i);
  assert.notEqual(problemText(missing, 'hi'), problemText(missing, 'en'));
});

test('p6-f02-18 AC3: parseForm keeps the author name as sent; a form with no author name, or one that is not text, is no form', () => {
  const ok = { topic: 't', author: '  Maya Rao ', sensitive: false, type: 'course', language: 'en', tier: 'basic', pages: '30', level: null, extras: [] };
  assert.equal(parseForm(ok)?.author, '  Maya Rao ');
  const { author: _author, ...none } = ok;
  for (const bad of [none, { ...ok, author: null }, { ...ok, author: 5 }, { ...ok, author: ['Maya'] }]) assert.equal(parseForm(bad), null, JSON.stringify(bad));
});

test('AC1: parseForm lets a language the core does not offer through, for the draft to refuse by name; any other fault is still no form', () => {
  const ok = { topic: 't', author: 'a', sensitive: false, type: 'course', language: 'fr', tier: 'basic', pages: '30', level: null, extras: [] };
  assert.equal(parseForm(ok)?.language, 'fr');
  assert.equal(parseForm({ ...ok, language: 7 }), null);
  assert.equal(parseForm({ ...ok, tier: 'gold' }), null);
});

test('round 1 High 1: with no tier to give a range, the page-count message is "at least 24 pages" in each language, and says so without a range', () => {
  const none = { field: 'pages', reason: 'too-few', tier: null, range: null } as const;
  assert.equal(problemText(none, 'en'), 'At least 24 pages.');
  assert.equal(problemText(none, 'hi'), 'कम से कम 24 पन्ने।');
  const notWhole = { field: 'pages', reason: 'not-whole', tier: null, range: null } as const;
  assert.equal(problemText(notWhole, 'en'), 'The number of pages must be a whole number. At least 24 pages.');
  assert.equal(problemText(notWhole, 'hi'), `${t('form.error.pages.whole', 'hi')} कम से कम 24 पन्ने।`);
  const ranged: Problem = { field: 'pages', reason: 'too-many', tier: 'basic', range: [24, 50] };
  assert.equal(problemText(ranged, 'en'), 'Basic: 24 to 50 pages.');
  assert.equal(problemText(ranged, 'hi'), 'बेसिक: 24 से 50 पन्ने।');
});

test('round 1 High 1: no word of the form\'s messages is English in Hindi, each placeholder aside', () => {
  const keys = Object.keys(hi).filter((k) => k.startsWith('form.error.'));
  assert.ok(keys.length >= 12, `only ${keys.length} messages found`);
  for (const key of keys) {
    const words = (hi as Record<string, string>)[key].replace(/\{\w+\}/g, '');
    assert.doesNotMatch(words, /\p{Script=Latin}/u, key);
  }
});
