// What the page and the command line share: check the order, pick the writer, make the book, keep its record.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeRender, makeBook } from './book.js';
import { SIZES } from './budget.js';
import { ClaudeClient, MODEL, costUsd, readApiKey } from './claude.js';
import { SampleWriter } from './sample-writer.js';
import { ClaudeWriter } from './writer.js';

const DEMO = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(DEMO, 'out');
export const sampleText = process.env.DEMO_SAMPLE_TEXT === '1';

export function checkOrder({ topic, pages }) {
  const clean = typeof topic === 'string' ? topic.replace(/[\s<>]+/g, ' ').trim() : '';
  if (clean.length < 3 || clean.length > 200) throw new Error('Type a topic of 3 to 200 characters.');
  if (!SIZES.includes(pages)) throw new Error('Choose 24, 60 or 120 pages.');
  return { topic: clean, pages };
}

export async function fillOrder(order, { id, progress }) {
  const client = sampleText ? { calls: [] } : new ClaudeClient({ apiKey: readApiKey(DEMO) });
  const writer = sampleText ? new SampleWriter({ seed: 1, noise: 0.15 }) : new ClaudeWriter(client);
  await mkdir(OUT, { recursive: true });
  const pdf = join(OUT, `${id}.pdf`);
  const started = Date.now();
  const record = { ...order, model: sampleText ? 'sample text' : MODEL };
  try {
    Object.assign(record, await makeBook({ ...order, writer, render: chromeRender(pdf), progress }));
  } catch (e) {
    record.error = e.message;
    throw e;
  } finally {
    // A failed book costs money too, so its record is kept.
    Object.assign(record, {
      seconds: Math.round((Date.now() - started) / 1000),
      tokens: { input: client.calls.reduce((s, c) => s + c.input, 0), output: client.calls.reduce((s, c) => s + c.output, 0) },
      costUsd: Number(costUsd(client.calls).toFixed(4)),
      calls: client.calls,
    });
    await writeFile(join(OUT, `${id}.json`), JSON.stringify(record, null, 2));
  }
  return { pdf, record };
}
