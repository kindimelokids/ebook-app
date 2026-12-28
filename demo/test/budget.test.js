import test from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, checkPages, planBook, planAdjustments } from '../src/budget.js';

test('only the three sizes on offer can be planned', () => {
  assert.deepEqual(SIZES, [24, 60, 120]);
  assert.throws(() => planBook(30), /24, 60 or 120/);
});

test('a bigger book gets more chapters and more words', () => {
  const [a, b, c] = SIZES.map(planBook);
  assert.ok(a.chapters < b.chapters && b.chapters < c.chapters);
  assert.ok(a.chapters * a.wordsPerChapter < b.chapters * b.wordsPerChapter);
  for (const p of [a, b, c]) assert.ok(p.wordsPerChapter >= 300, 'a chapter has something to say');
});

test('page check accepts N to N+2 and states a miss', () => {
  assert.deepEqual([23, 24, 25, 26, 27].map((p) => checkPages(24, p).ok), [false, true, true, true, false]);
  assert.match(checkPages(24, 27).message, /27 pages.*24 to 26/);
});

const ch = (fill, words = 700) => ({ fill, words });

test('nothing changes when the book already fits', () => {
  assert.deepEqual(planAdjustments(24, 25, [ch(0.5), ch(0.5)]), []);
});

test('a short book grows in the chapters nearest to spilling over', () => {
  const adj = planAdjustments(24, 23, [ch(0.2), ch(0.9), ch(0.8), ch(0.3)]);
  assert.deepEqual(adj.map((a) => a.chapter), [1, 2]);
  assert.ok(adj.every((a) => a.pages === 1 && a.words > 0));
});

test('a long book shrinks in the chapters whose last page is emptiest', () => {
  const adj = planAdjustments(24, 27, [ch(0.2), ch(0.9), ch(0.1), ch(0.5)]);
  assert.deepEqual(adj.map((a) => a.chapter), [2, 0]);
  assert.ok(adj.every((a) => a.pages === -1 && a.words < 0));
});

test('a gap larger than the chapter count is shared out, with every page accounted for', () => {
  const adj = planAdjustments(24, 19, [ch(0.5), ch(0.6), ch(0.7), ch(0.8)]);
  assert.equal(adj.reduce((s, a) => s + a.pages, 0), 6);
});

test('a cut never empties a chapter', () => {
  const adj = planAdjustments(24, 30, [ch(0.5, 320), ch(0.5, 320)]);
  for (const a of adj) assert.ok(320 + a.words >= 150);
});
