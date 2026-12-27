import test from 'node:test';
import assert from 'node:assert/strict';
import { bookHtml } from '../src/html.js';
import { makeBook } from '../src/book.js';
import { SampleWriter } from '../src/sample-writer.js';
import { checkChapter } from '../src/writer.js';

const book = async () => {
  const w = new SampleWriter({ seed: 1 });
  const outline = await w.outline('Bees', { chapters: 2, sectionsPerChapter: 2 });
  const chapters = await Promise.all(outline.chapters.map((_, i) => w.chapter(outline, i, 300)));
  return { outline, chapters };
};

test('text from the model cannot become markup or break the page CSS', async () => {
  const { outline, chapters } = await book();
  outline.title = '<script>alert(1)</script>';
  outline.chapters[0].title = 'He said "stop"; } body{display:none} \\ </style>';
  const html = bookHtml(outline, chapters);
  assert.ok(!html.includes('<script>'));
  assert.equal(html.match(/<\/style>/g).length, 1);
  assert.ok(!html.includes('"Chapter 1: He said "'));
});

test('contents lists every chapter and section with the measured page', async () => {
  const { outline, chapters } = await book();
  const html = bookHtml(outline, chapters, { pageOf: { c0: 5, 'c0.s0': 6, c1: 9, key: 14 } });
  assert.match(html, /href="#c0"[^]*?>5</);
  assert.match(html, /href="#key"[^]*?>14</);
  assert.equal(html.match(/class="row se"/g).length, 4);
});

test('a chapter with a broken quiz is rejected', async () => {
  const { chapters } = await book();
  assert.equal(checkChapter(chapters[0]), null);
  assert.match(checkChapter({ ...chapters[0], mcqs: [] }), /quiz/);
  const q = chapters[0].mcqs[0];
  assert.match(checkChapter({ ...chapters[0], mcqs: chapters[0].mcqs.with(0, { ...q, answer: 7 }) }), /quiz/);
});

const fakeRender = (counts, log) => async (html, { probes }) => {
  log.push(probes);
  return { pages: counts.shift(), chapters: Array.from({ length: 4 }, () => ({ fill: 0.5 })), pageOf: {} };
};

test('a book that fits at once is rendered once, then numbered', async () => {
  const log = [];
  const r = await makeBook({ topic: 'Bees', pages: 24, writer: new SampleWriter({ seed: 1 }), render: fakeRender([25, 25], log) });
  assert.deepEqual(log, [true, false]);
  assert.equal(r.fitRenders, 1);
  assert.ok(r.check.ok);
});

test('after two fit renders a miss is reported, not hidden', async () => {
  const log = [];
  const r = await makeBook({ topic: 'Bees', pages: 24, writer: new SampleWriter({ seed: 1 }), render: fakeRender([30, 29, 29], log) });
  assert.deepEqual(log, [true, true, false]);
  assert.equal(r.check.ok, false);
  assert.match(r.check.message, /29 pages/);
});
