import test from 'node:test';
import assert from 'node:assert/strict';
import { ClaudeWriter } from '../src/writer.js';

const plan = { chapters: 1, sectionsPerChapter: 1 };
const outline = { title: 't', subtitle: 's', backCover: ['b'], chapters: [{ title: 'c', lead: 'l', goals: ['g'], sections: [{ title: 'x', covers: 'y' }] }] };
const broken = () => Object.assign(new Error('the answer for outline was not valid JSON'), { retryable: true });

test('an answer that is not valid JSON is asked for once more, with the reason', async () => {
  const prompts = [];
  const answers = [() => { throw broken(); }, () => outline];
  const writer = new ClaudeWriter({ json: async (r) => { prompts.push(r.prompt); return answers.shift()(); } });
  assert.deepEqual(await writer.outline('Bees', plan), outline);
  assert.match(prompts[1], /A first try was rejected: the answer for outline was not valid JSON/);
});

test('a second broken answer fails the book', async () => {
  const writer = new ClaudeWriter({ json: async () => { throw broken(); } });
  await assert.rejects(writer.outline('Bees', plan), /rejected twice/);
});

test('an error that is not about the answer is not retried', async () => {
  let n = 0;
  const writer = new ClaudeWriter({ json: async () => { n++; throw new Error('API error 401'); } });
  await assert.rejects(writer.outline('Bees', plan), /401/);
  assert.equal(n, 1);
});
