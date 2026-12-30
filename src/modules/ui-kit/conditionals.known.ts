/**
 * The conditionals of `ui-kit`'s components that draw words (a file is a path from this folder). `ui-kit` has no words of its own, so
 * each draws the words its callers pass: each entry names catalogue keys a caller passes, which the rendered check
 * (test/rendered-words.test.ts) must see in Hindi. test/conditionals.test.ts fails for a conditional found in this module and not
 * listed here, one listed and gone, or a key no caller passes to that branch. A card that adds a conditional to `ui-kit` lists it here.
 */
export const KNOWN: { file: string; condition: string; reaches: string[]; unreached?: string }[] = [
  { file: 'components.tsx', condition: 'nav.length > 0', reaches: ['nav.newBook'] },
  { file: 'components.tsx', condition: 'rail', reaches: ['rail.idea'] },
  { file: 'components.tsx', condition: 'nav.length > 0', reaches: ['nav.newBook'] },
  { file: 'components.tsx', condition: 'props.hint', reaches: ['form.topic.hint', 'form.author.hint'] },
  { file: 'components.tsx', condition: 'props.hint', reaches: ['form.sensitive.hint'] },
  {
    file: 'components.tsx',
    condition: 'props.error',
    reaches: ['form.error.topic', 'form.error.author', 'form.error.language', 'form.error.pages', 'form.error.pages.whole', 'form.error.pages.min'],
  },
];
