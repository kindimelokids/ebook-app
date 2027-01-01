/**
 * The conditionals of A13, the refused link's page, that draw words (a file is a path from this folder), each with catalogue keys whose
 * words its branch draws. test/conditionals.test.ts fails for a conditional found in this folder and not listed here, one listed and
 * gone, or a key its branch does not draw. A card that adds a conditional to `src/app/link-refused` lists it here.
 */
export const KNOWN: { file: string; condition: string; reaches: string[]; unreached?: string }[] = [
  // p6-f08-04: an expired link (A13 `#s-recov`) or any other (`#s-fatal`).
  {
    file: 'link-refused-screen.tsx',
    condition: "reason === 'expired'",
    reaches: [
      'library.link.expired.title',
      'library.link.expired.lead',
      'library.link.expired.notice',
      'library.link.expired.body',
      'library.link.expired.action',
      'library.link.invalid.title',
      'library.link.invalid.notice',
      'library.link.invalid.body',
      'library.link.invalid.action',
    ],
    unreached:
      'the drive reads /link-refused with no reason, so it meets only the fatal branch, never ?reason=expired; test/library-link.test.ts reads the words of both branches, in English and in Hindi',
  },
];
