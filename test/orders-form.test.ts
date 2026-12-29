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
} from '../src/modules/orders/form-model.ts';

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

test('an empty form has no topic, nothing chosen, no extras and no tick', () => {
  assert.deepEqual(emptyForm(), {
    topic: '',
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
