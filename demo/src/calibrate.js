// Measures the fit with sample text in real Chrome: how often does a book land in N to N+2, for a writer
// that misses its word target by bias (every chapter the same way) plus or minus 15% noise? No API calls.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromeRender, makeBook } from './book.js';
import { SIZES } from './budget.js';
import { SampleWriter } from './sample-writer.js';

const out = fileURLToPath(new URL('../out/', import.meta.url));
await mkdir(out, { recursive: true });
const seeds = Number(process.argv[2] ?? 1);
const jobs = SIZES.flatMap((n) => [-0.25, -0.15, 0, 0.15, 0.25].flatMap((bias) => Array.from({ length: seeds }, (_, s) => ({ n, bias, seed: s + 1 }))));
let met = 0;
const all = jobs.length;
// Three at once: each is one Chrome process at a time.
await Promise.all([1, 2, 3].map(async (lane) => {
  for (let job; (job = jobs.shift());) {
    const { n, bias, seed } = job;
    const b = await makeBook({ topic: 'calibration', pages: n, writer: new SampleWriter({ seed, bias, noise: 0.15 }), render: chromeRender(`${out}calibrate-${lane}.pdf`) });
    console.log([n, `bias ${bias * 100}%`, `seed ${seed}`, `counts ${b.counts.join(' > ')}`, b.check.ok ? 'met' : 'MISSED', `${b.chapters} ch`, `${b.words} words`, `${b.rewrites} rewrites`].join(' | '));
    met += b.check.ok;
  }
}));
console.log(`${met} of ${all} books landed in N to N+2 within 2 fit renders.`);
