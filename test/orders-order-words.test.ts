// p6-f05-12 ...m1-counts-reason-words, written first: an attempt that fails on the `counts` check is told by that check's words, never "other".
// The words are pinned as literals, copied from the f02 catalogues, so a later change to any of them fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failureWords } from '../src/modules/orders/order-words.ts';
import { t, type Lang } from '../src/modules/languages/index.ts';
import type { AttemptFailure } from '../src/modules/generation/index.ts';

const failing = (check: string): AttemptFailure => ({ stage: 'checking', kind: 'check', check, partRef: 'book', reason: 'x' }) as AttemptFailure;
const checkLine = (check: string, lang: Lang) => failureWords(failing(check), lang)[2];

const COUNTS: Record<Lang, string> = { en: 'the number of multiple-choice or open questions', hi: 'बहुविकल्पीय या खुले प्रश्नों की गिनती' };

const BEFORE: Record<string, Record<Lang, string>> = {
  judge: { en: 'the AI review of the text', hi: 'एआई द्वारा पाठ की समीक्षा' },
  sensitive: { en: 'books on medical, legal or financial topics are not made yet', hi: 'चिकित्सा, कानून या पैसे के विषयों पर किताबें अभी नहीं बनतीं' },
  schema: { en: "the book's structure", hi: 'किताब की बनावट' },
  'page-count': { en: 'the number of pages', hi: 'पन्नों की गिनती' },
  overflow: { en: 'text that did not fit its box', hi: 'ऐसा पाठ जो अपने खाने में नहीं समाया' },
  'image-missing': { en: 'a missing picture', hi: 'एक छूटी हुई तस्वीर' },
  'free-checks': { en: 'the checks of the finished book', hi: 'तैयार किताब की जाँचें' },
  other: { en: 'a check of the finished book', hi: 'तैयार किताब की एक जाँच' },
};

test('AC1: a failure on counts is told with the counts words in English and Hindi, never the other words', () => {
  for (const lang of ['en', 'hi'] as const) {
    assert.equal(t('order.check.counts', lang), COUNTS[lang], lang);
    assert.equal(checkLine('counts', lang), t('order.failed.check', lang, { check: COUNTS[lang] }), lang);
    assert.ok(!checkLine('counts', lang)!.includes(BEFORE.other![lang]), lang);
  }
});

test('AC2: every other check still reads as before, and an unknown check is still "other"', () => {
  for (const lang of ['en', 'hi'] as const) {
    for (const [check, words] of Object.entries(BEFORE)) {
      if (check === 'other') continue;
      assert.equal(t(`order.check.${check}` as never, lang), words[lang], `${check} ${lang}`);
      assert.equal(checkLine(check, lang), t('order.failed.check', lang, { check: words[lang] }), `${check} ${lang}`);
    }
    assert.equal(t('order.check.other', lang), BEFORE.other![lang], lang);
    assert.equal(checkLine('some-new-check', lang), t('order.failed.check', lang, { check: BEFORE.other![lang] }));
  }
});
