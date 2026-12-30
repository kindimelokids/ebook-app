// What the page and the command line share: check the order, pick the writer, make the book, keep its record.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeRender, makeBook } from './book.js';
import { SIZES } from './budget.js';
import { costUsd } from './ai-config.js';
import { loadAiConfig, makeClient } from './ai.js';
import { SampleWriter } from './sample-writer.js';
import { BookWriter } from './writer.js';

const DEMO = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(DEMO, 'out');
export const sampleText = process.env.DEMO_SAMPLE_TEXT === '1';

export function checkOrder({ topic, pages }) {
  const clean = typeof topic === 'string' ? topic.replace(/[\s<>]+/g, ' ').trim() : '';
  if (clean.length < 3 || clean.length > 200) throw new Error('Type a topic of 3 to 200 characters.');
  if (!SIZES.includes(pages)) throw new Error('Choose 24, 60 or 120 pages.');
  return { topic: clean, pages };
}

// `deps` lets a test hand in its own config, client, writer, render and folder; nothing is read or called for real then.
export async function fillOrder(order, { id, progress, deps = {} }) {
  const config = deps.config ?? (sampleText ? null : loadAiConfig(DEMO));
  const sample = config === null;
  const client = deps.client ?? (sample ? { calls: [] } : makeClient(config));
  const writer = deps.writer ?? (sample ? new SampleWriter({ seed: 1, noise: 0.15 }) : new BookWriter(client));
  const out = deps.outDir ?? OUT;
  await mkdir(out, { recursive: true });
  const pdf = join(out, `${id}.pdf`);
  const started = Date.now();
  const record = { ...order, provider: config?.provider ?? 'sample text', model: config?.model ?? 'sample text' };
  try {
    Object.assign(record, await makeBook({ ...order, writer, render: (deps.render ?? chromeRender)(pdf), progress }));
  } catch (e) {
    record.error = e.message;
    throw e;
  } finally {
    // A failed book costs money too, so its record is kept.
    Object.assign(record, {
      seconds: Math.round((Date.now() - started) / 1000),
      tokens: { input: client.calls.reduce((s, c) => s + c.input, 0), output: client.calls.reduce((s, c) => s + c.output, 0) },
      // null when the provider's price is not set (AI_PRICE_INPUT / AI_PRICE_OUTPUT).
      costUsd: sample ? 0 : (cost => (cost === null ? null : Number(cost.toFixed(4))))(costUsd(client.calls, config.price)),
      calls: client.calls,
    });
    await writeFile(join(out, `${id}.json`), JSON.stringify(record, null, 2));
  }
  return { pdf, record };
}
