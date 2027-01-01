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
    condition: 'entries.length === 0',
    reaches: ['library.empty.title', 'library.empty.body', 'library.empty.start'],
    unreached:
      'the drive reads My Library as the local user, who has the books seedLibrary makes, and a visitor is sent to sign in, so no read meets an empty shelf; test/library-being-made.test.ts reads its words, in English and in Hindi',
  },
];
