/**
 * The conditionals of My Library's screen that draw words (a file is a path from this folder), each with catalogue keys whose words its
 * branch draws: the rendered check (test/rendered-words.test.ts) must see each in Hindi, on the books `seedLibrary` makes.
 * test/conditionals.test.ts fails for a conditional found in this folder and not listed here, one listed and gone, or a key its branch
 * does not draw. A card that adds a conditional to `src/app/library` lists it here.
 */
export const KNOWN: { file: string; condition: string; reaches: string[]; unreached?: string }[] = [
  // p6-f03-15: a book being made, linked to its order's page, and a made one, ready (A11 `#s-progress`, `#s-success`).
  { file: 'library-screen.tsx', condition: 'entry.orderId !== null', reaches: ['library.making.watch'] },
  {
    file: 'library-screen.tsx',
    condition: 'entry.made',
    reaches: ['library.ready.cover', 'library.ready.line', 'order.ready.download', 'library.making.cover', 'library.making.line'],
  },
  {
    file: 'library-screen.tsx',
    // p6-f08-06: the shelf is empty only with no book and no failed order, refunded.
    condition: 'entries.length === 0 && refunded.length === 0',
    reaches: ['library.empty.title', 'library.empty.body', 'library.empty.start'],
    unreached:
      'the drive reads My Library as the local user, who has the books seedLibrary makes, and a visitor is sent to sign in, so no read meets an empty shelf; test/library-being-made.test.ts and test/library-list.test.ts read its words, in English and in Hindi',
  },
  // p6-f08-05: a book's page (A12 `#s-success`): its versions, the newest marked, each one's check and any disclaimer page, its download.
  { file: 'book-screen.tsx', condition: 'latest', reaches: ['library.book.latest'] },
  { file: 'book-screen.tsx', condition: 'version.passed', reaches: ['library.book.passed'] },
  {
    file: 'book-screen.tsx',
    condition: 'version.disclaimer',
    reaches: ['library.book.disclaimer.tick', 'library.book.disclaimer.aiJudge'],
    unreached:
      'seedLibrary keeps its made version with the record {passed: true}, which has no disclaimer page; test/library-book-page.test.ts reads both reasons, in English and in Hindi',
  },
  {
    file: 'book-screen.tsx',
    condition: "disclaimer.addedBecause === 'tick'",
    reaches: ['library.book.disclaimer.tick'],
    unreached:
      'seedLibrary keeps its made version with the record {passed: true}, which has no disclaimer page; test/library-book-page.test.ts reads the words of the tick, in English and in Hindi',
  },
  { file: 'book-screen.tsx', condition: 'book.versions.length === 0', reaches: ['library.making.line', 'library.book.versions'] },
  { file: 'book-screen.tsx', condition: 'book.orderId !== null', reaches: ['library.making.watch'] },
  {
    file: 'download-button.tsx',
    condition: "state === 'failed'",
    reaches: ['library.book.downloadFailed'],
    unreached:
      'the drive presses only the buttons of a form, and the download is none; test/library-book-page.test.ts presses it for a version whose file is gone and reads the words',
  },
];
