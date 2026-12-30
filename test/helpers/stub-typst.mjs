#!/usr/bin/env node
// p6-f03-17c AC3: a stand-in for the Typst 0.15.1 binary, for worker starts on a host with no Typst. `--version` answers as 0.15.1;
// `compile ... <out>` writes a plain PDF of PAGES pages to its last argument; `eval` prints no overflow marks. It reads no font and
// draws nothing. Only the stub worker entry (worker-stub-entry.ts) passes its sha256 to the start-up check; the real entry refuses it.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const VERSION = '0.15.1';
const PAGES = 2;

/** A PDF of `pages` empty pages, as plain as a PDF gets. */
function plainPdf(pages) {
  const kids = Array.from({ length: pages }, (_, i) => `${i + 3} 0 R`).join(' ');
  const objects = ['<</Type/Catalog/Pages 2 0 R/Lang(en)>>', `<</Type/Pages/Count ${pages}/Kids[${kids}]>>`];
  for (let i = 0; i < pages; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>');
  return `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('')}trailer\n<</Root 1 0 R>>\n%%EOF\n`;
}

const args = process.argv.slice(2);
if (args[0] === '--version') process.stdout.write(`typst ${VERSION} (stub)\n`);
else if (args[0] === 'compile') writeFileSync(resolve(args[args.length - 1]), plainPdf(PAGES));
else if (args[0] === 'eval') process.stdout.write('[]');
else {
  process.stderr.write(`error: the stub Typst does not know ${JSON.stringify(args[0])}\n`);
  process.exit(2);
}
