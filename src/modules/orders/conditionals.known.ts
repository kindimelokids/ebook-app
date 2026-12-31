/**
 * The conditionals of `orders`' screens that draw words (a file is a path from this folder), each with catalogue keys whose words its
 * branch draws: the rendered check (test/rendered-words.test.ts) must see each in Hindi. test/conditionals.test.ts fails for a
 * conditional found in this module and not listed here, one listed and gone, or a key its branch does not draw. `unreached` names
 * why the drive cannot get to one, instead of seeing its words. A card that adds a conditional to `orders` lists it here.
 */
export const KNOWN: { file: string; condition: string; reaches: string[]; unreached?: string }[] = [
  { file: 'order-form.tsx', condition: 'i % 2 === 1', reaches: ['form.make.standIn.body'] },
  { file: 'order-form.tsx', condition: 'sensitiveError', reaches: ['form.notYet.sensitive'] },
  { file: 'order-form.tsx', condition: 'typeError', reaches: ['form.error.type'] },
  { file: 'order-form.tsx', condition: 'tierError', reaches: ['form.error.tier'] },
  { file: 'order-form.tsx', condition: "extra === 'checklist'", reaches: ['extra.checklist.hint'] },
  { file: 'order-form.tsx', condition: "form.type === 'picture'", reaches: ['form.picture.notice.title'] },
  { file: 'order-form.tsx', condition: "told?.kind === 'problems'", reaches: ['form.error.title', 'form.error.note'] },
  {
    file: 'order-form.tsx',
    condition: "told?.kind === 'not-yet'",
    reaches: ['form.notYet.title', 'form.notYet.note', 'form.notYet.topic', 'form.notYet.sensitive', 'form.notYet.type', 'form.notYet.language'],
  },
  { file: 'order-form.tsx', condition: "told?.kind === 'topic'", reaches: ['form.refused.title'] },
  { file: 'order-form.tsx', condition: "told?.kind === 'try-again'", reaches: ['form.unavailable.title'] },
  { file: 'order-form.tsx', condition: "told?.kind === 'stand-in-ai'", reaches: ['form.make.standIn.title', 'form.make.standIn.body'] },
  // p6-f02-17: "Make my book" once the order went on (local mode).
  { file: 'order-form.tsx', condition: "told?.kind === 'on' && makeBook", reaches: ['form.make.title', 'form.make.body', 'form.make.button'] },
  // p6-f02-17: the order's page, read at the sample orders `seedOrders` makes (being made, made, failed on a check).
  {
    file: 'order-screen.tsx',
    condition: "state === 'running'",
    reaches: [
      'order.stage.contents', 'order.stage.chapters', 'order.stage.images', 'order.stage.checking', 'order.stage.files', 'order.stage.ready',
      'order.mark.done', 'order.mark.now', 'order.mark.next',
    ],
  },
  { file: 'order-screen.tsx', condition: 'row.count', reaches: ['order.count'] },
  { file: 'order-screen.tsx', condition: "state === 'succeeded'", reaches: ['order.ready.title', 'order.ready.body', 'order.ready.download'] },
  {
    file: 'order-screen.tsx',
    condition: "state === 'ended'",
    reaches: ['order.failed.title', 'order.failed.kind.check', 'order.failed.stage', 'order.failed.check', 'order.check.judge', 'order.failed.part', 'order.part.chapter', 'order.failed.note'],
  },
  // p6-f02-01 m2: the .ts helpers the screens draw their words with.
  { file: 'order-words.ts', condition: "partRef.kind === 'chapter'", reaches: ['order.part.chapter'] },
  { file: 'order-words.ts', condition: "partRef.kind === 'back-cover'", reaches: ['order.part.backCover'] },
  { file: 'order-words.ts', condition: "failure.kind === 'check'", reaches: ['order.failed.check', 'order.check.judge', 'order.check.page-count'] },
  { file: 'order-words.ts', condition: 'part !== null', reaches: ['order.failed.part'] },
  { file: 'problem-words.ts', condition: 'p.range === null || p.tier === null', reaches: ['form.error.pages.min'] },
  { file: 'problem-words.ts', condition: "p.field === 'pages' && p.reason !== 'missing'", reaches: ['form.error.pages.min', 'form.error.pages.whole'] },
  { file: 'problem-words.ts', condition: "p.reason === 'not-whole'", reaches: ['form.error.pages.whole'] },
  {
    file: 'problem-words.ts',
    condition: "p.reason === 'not-offered-yet'",
    reaches: ['form.notYet.topic', 'form.notYet.sensitive', 'form.notYet.type', 'form.notYet.language'],
  },
  {
    file: 'problem-words.ts',
    condition: "p.reason === 'not-offered'",
    reaches: ['form.error.language.notOffered'],
    unreached:
      'the language box offers only the languages on offer, so only a form sent by hand is told this; test/conditionals.test.ts reads its words, in English and in Hindi',
  },
  {
    file: 'problem-words.ts',
    condition: "p.reason === 'not-for-sale'",
    reaches: ['form.error.tier.notForSale'],
    unreached:
      'the form shows only the tiers on sale, so only a form sent by hand, or one kept while its tier was withdrawn, is told this; test/conditionals.test.ts reads its words, in English and in Hindi',
  },
];
