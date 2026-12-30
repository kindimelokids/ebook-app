import test from 'node:test';
import assert from 'node:assert/strict';
import { bookHtml } from '../src/html.js';
import { makeBook } from '../src/book.js';
import { SampleWriter } from '../src/sample-writer.js';
import { bodyWords, checkChapter } from '../src/writer.js';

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

const fakeRender = (counts, log) => async (html, { probes, chapters }) => {
  log.push(probes);
  return { pages: counts.shift(), chapters: Array.from({ length: chapters }, () => ({ fill: 0.5 })), pageOf: {} };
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

test('the marks used for measuring leave the layout alone', async () => {
  const { outline, chapters } = await book();
  const boxes = (h) => h.match(/class="at"/g).length;
  const plain = bookHtml(outline, chapters);
  assert.equal(boxes(plain), boxes(bookHtml(outline, chapters, { probes: true })));
  assert.ok(!plain.includes('p.invalid'));
});

test('a writer that runs long is asked for less, so its rewrite lands on target', async () => {
  const writer = new SampleWriter({ seed: 1, bias: 0.25 });
  const landed = [];
  const shorten = writer.shorten.bind(writer);
  writer.shorten = async (o, i, c, words) => {
    const r = await shorten(o, i, c, words);
    landed.push({ asked: words, got: bodyWords(r), before: bodyWords(c) });
    return r;
  };
  await makeBook({ topic: 'Bees', pages: 24, writer, render: fakeRender([27, 25, 25], []) });
  assert.equal(landed.length, 2);
  for (const { asked, got, before } of landed) {
    const wanted = before - 380; // one page less, from half full to 55% full, at 400 words a page
    assert.ok(Math.abs(got - wanted) < 15, `wanted ${wanted}, asked ${asked}, got ${got}`);
  }
});

test('when one chapter fails, the book waits for the calls in flight and starts no more', async () => {
  const started = [];
  let running = 0;
  const writer = new SampleWriter({ seed: 1 });
  writer.chapter = async (o, i) => {
    started.push(i);
    running++;
    try {
      await new Promise((r) => setTimeout(r, i === 0 ? 1 : 40));
      if (i === 0) throw new Error('chapter 1 was rejected twice');
      return { sections: [] };
    } finally { running--; }
  };
  await assert.rejects(makeBook({ topic: 'Bees', pages: 60, writer, render: fakeRender([60], []) }), /chapter 1 was rejected twice/);
  assert.equal(running, 0, 'every billed call has ended before the book reports its failure');
  assert.deepEqual(started, [0, 1, 2, 3]);
});
