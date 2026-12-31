// p6-f05-12 ...m1-counts-reason-words, written first: an attempt that fails on the `counts` check is told by that check's words, never "other".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureWords } from '../src/modules/orders/order-words.ts';
import { t, type Lang } from '../src/modules/languages/index.ts';
import type { AttemptFailure } from '../src/modules/generation/index.ts';

const failing = (check: string): AttemptFailure => ({ stage: 'checking', kind: 'check', check, partRef: 'book', reason: 'x' }) as AttemptFailure;
const checkLine = (check: string, lang: Lang) => failureWords(failing(check), lang)[2];

test('AC1: a failure on counts is told with the counts words in English and Hindi, never the other words', () => {
  for (const lang of ['en', 'hi'] as const) {
    const counts = t('order.check.counts', lang);
    assert.notEqual(counts, t('order.check.other', lang), lang);
    assert.equal(checkLine('counts', lang), t('order.failed.check', lang, { check: counts }), lang);
    assert.ok(!checkLine('counts', lang)!.includes(t('order.check.other', lang)), lang);
  }
  assert.match(t('order.check.counts', 'en'), /quiz|question/i);
});

test('AC2: every other check still reads as before, and an unknown check is still "other"', () => {
  const before = ['judge', 'sensitive', 'schema', 'page-count', 'overflow', 'image-missing', 'free-checks'];
  for (const lang of ['en', 'hi'] as const) {
    for (const check of before) assert.equal(checkLine(check, lang), t('order.failed.check', lang, { check: t(`order.check.${check}` as never, lang) }), check);
    assert.equal(checkLine('some-new-check', lang), t('order.failed.check', lang, { check: t('order.check.other', lang) }));
  }
});
