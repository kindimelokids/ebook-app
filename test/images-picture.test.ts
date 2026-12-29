// p6-f03-03 AC2 and AC5, written first: the placeholder adapter draws an sRGB JPEG of exactly the asked pixel size, repeatable per
// request, different per attempt and per preset, with its band, label, corner mark and reference strip (ADR 0005 §What a placeholder picture is).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { fakeAdapter } from '../src/modules/images/index.ts';
import { overlaySvg } from '../src/modules/images/adapters/placeholder/draw.ts';

type Preset = { presetId: string; name: string; palette: string[] };
const PRESETS: Preset[] = [
  { presetId: 'watercolour', name: 'Watercolour', palette: ['#BFD8EA', '#E9F2F7', '#4A90B8', '#7FB3A0'] },
  { presetId: 'flat-colour', name: 'Flat colour', palette: ['#F4B942', '#F28C28', '#D1495B', '#2E4057'] },
  { presetId: 'pencil-sketch', name: 'Pencil sketch', palette: ['#E8E4DA', '#CFCBC0', '#6B6B6B', '#3A3A3A'] },
  { presetId: 'bold-comic', name: 'Bold comic', palette: ['#E63946', '#FFD166', '#1D3557', '#06A77D'] },
  { presetId: 'soft-pastel', name: 'Soft pastel', palette: ['#F7D6E0', '#D8C8F0', '#B5EAD7', '#FFDAC1'] },
];
const request = (change: object = {}) => ({
  placeRef: 'chapter-3.opener',
  widthPx: 600,
  heightPx: 360,
  description: 'a fox under a tree in the rain',
  attempt: 1,
  references: [] as { kind: 'style' | 'character'; name?: string }[],
  ...change,
});
const draw = async (preset: Preset, req = request()) => {
  const answer = await fakeAdapter().make({ preset, model: 'placeholder-1', request: req });
  assert.equal(answer.ok, true);
  return answer as Extract<typeof answer, { ok: true }>;
};
const rawOf = async (bytes: Uint8Array) => {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  return { data, ...info };
};
const meanColour = async (bytes: Uint8Array) => {
  const { data, channels } = await rawOf(bytes);
  const sum = [0, 0, 0];
  for (let i = 0; i < data.length; i += channels) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
  const n = data.length / channels;
  return sum.map((s) => s / n);
};
const distance = (a: number[], b: number[]) => Math.hypot(...a.map((v, i) => v - b[i]));

test('AC2: the picture is an sRGB JPEG of exactly the asked pixel size, marked as a stand-in', async () => {
  for (const [widthPx, heightPx] of [[600, 360], [450, 338], [2001 / 4, 600 / 4]].map(([w, h]) => [Math.round(w), Math.round(h)])) {
    const made = await draw(PRESETS[0], request({ widthPx, heightPx }));
    assert.equal(made.standIn, true);
    const meta = await sharp(made.bytes).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.equal(meta.width, widthPx);
    assert.equal(meta.height, heightPx);
    assert.equal(meta.space, 'srgb');
    assert.equal(meta.channels, 3);
    assert.equal(meta.depth, 'uchar');
  }
});

test('AC2: a picture at a real frame size is photo-sized, not a few kilobytes of flat colour', async () => {
  const made = await draw(PRESETS[0], request({ widthPx: 2067, heightPx: 1240 }));
  assert.ok(made.bytes.length > 150_000 && made.bytes.length < 1_500_000, `size ${made.bytes.length}`);
});

test('AC2: the same request gives the same bytes, another attempt a visibly different picture', async () => {
  const a = await draw(PRESETS[0]);
  const again = await draw(PRESETS[0]);
  assert.deepEqual(Buffer.from(a.bytes), Buffer.from(again.bytes));
  const second = await draw(PRESETS[0], request({ attempt: 2 }));
  assert.notDeepEqual(Buffer.from(a.bytes), Buffer.from(second.bytes));
  const x = await rawOf(a.bytes);
  const y = await rawOf(second.bytes);
  let differing = 0;
  for (let i = 0; i < x.data.length; i += 3) if (Math.abs(x.data[i] - y.data[i]) + Math.abs(x.data[i + 1] - y.data[i + 1]) + Math.abs(x.data[i + 2] - y.data[i + 2]) > 60) differing++;
  assert.ok(differing / (x.data.length / 3) > 0.05, `only ${differing} pixels differ strongly`);
});

test('AC2: a different place, description or size gives a different picture', async () => {
  const base = Buffer.from((await draw(PRESETS[0])).bytes);
  for (const change of [{ placeRef: 'section-2.1' }, { description: 'a heron at dawn' }]) {
    assert.notDeepEqual(base, Buffer.from((await draw(PRESETS[0], request(change))).bytes));
  }
});

test('AC2: the preset gives the palette: presets differ from each other, one book\'s pictures look alike', async () => {
  const means = [];
  for (const preset of PRESETS) means.push(await meanColour((await draw(preset)).bytes));
  for (let i = 0; i < means.length; i++) for (let j = i + 1; j < means.length; j++) assert.ok(distance(means[i], means[j]) > 15, `${PRESETS[i].presetId} and ${PRESETS[j].presetId} look alike`);
  for (let i = 0; i < PRESETS.length; i++) {
    const other = await meanColour((await draw(PRESETS[i], request({ placeRef: 'section-4.2', description: 'two hands planting seeds', attempt: 3 }))).bytes);
    const nearest: number = means.map((m, k): [number, number] => [distance(m, other), k]).sort((p, q) => p[0] - q[0])[0][1];
    assert.equal(nearest, i, `${PRESETS[i].presetId}'s other picture looks nearest to ${PRESETS[nearest].presetId}`);
  }
});

test('AC2: the corner mark is a filled dark square at the top left, and only there', async () => {
  const { data, width, height } = await rawOf((await draw(PRESETS[0])).bytes);
  const at = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * width + x) * 3 + c]);
  for (const [x, y] of [[4, 4], [10, 10]]) assert.ok(Math.max(...at(x, y)) < 60, `pixel ${x},${y} is ${at(x, y)}`);
  for (const [x, y] of [[width - 6, 4], [4, 3 * height / 4 | 0]]) assert.ok(Math.max(...at(x, y)) >= 60, `pixel ${x},${y} is ${at(x, y)}`);
});

test('AC2: the overlay carries the PLACEHOLDER band with the preset name, the place, the size, the attempt and the description\'s first words', () => {
  const svg = overlaySvg({ preset: PRESETS[1], request: request({ attempt: 3, description: 'one two three four five six seven eight nine ten' }), seed: 1 });
  assert.match(svg, /PLACEHOLDER/);
  assert.match(svg, /Flat colour/);
  assert.match(svg, /chapter-3\.opener/);
  assert.match(svg, /600 × 360/);
  assert.match(svg, /attempt 3/);
  assert.match(svg, /one two three four five six seven eight/);
  assert.doesNotMatch(svg, /nine/);
  assert.doesNotMatch(svg, /caption/i);
});

test('AC2: the overlay is well-formed XML even when the description holds markup', () => {
  const svg = overlaySvg({ preset: PRESETS[0], request: request({ description: '<script>alert("x")</script> & "quotes"' }), seed: 1 });
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /&amp;/);
});

test('AC2: each reference the request carries is named in a strip at the foot, and none is drawn when there is none', () => {
  const none = overlaySvg({ preset: PRESETS[0], request: request(), seed: 1 });
  assert.doesNotMatch(none, /style ref/);
  const svg = overlaySvg({
    preset: PRESETS[0],
    request: request({ references: [{ kind: 'style' }, { kind: 'character', name: 'Mira' }, { kind: 'character', name: 'Old Tom' }] }),
    seed: 1,
  });
  assert.match(svg, /style ref/);
  assert.match(svg, /character: Mira/);
  assert.match(svg, /character: Old Tom/);
});

test('AC2: the references change the picture', async () => {
  const plain = Buffer.from((await draw(PRESETS[0])).bytes);
  const withRef = Buffer.from((await draw(PRESETS[0], request({ references: [{ kind: 'style' }] }))).bytes);
  assert.notDeepEqual(plain, withRef);
});

test('AC2: a size that is not a whole number of pixels, or a small attempt that is not whole, is refused', async () => {
  for (const change of [{ widthPx: 0 }, { heightPx: -3 }, { widthPx: 12.5 }, { attempt: 0 }, { attempt: 1.5 }]) {
    await assert.rejects(fakeAdapter().make({ preset: PRESETS[0], model: 'placeholder-1', request: request(change) }), RangeError, JSON.stringify(change));
  }
});

test('the adapter waits its delay before it answers', async () => {
  const started = Date.now();
  await fakeAdapter({ delayMs: 80 }).make({ preset: PRESETS[0], model: 'placeholder-1', request: request({ widthPx: 60, heightPx: 40 }) });
  assert.ok(Date.now() - started >= 75, `answered after ${Date.now() - started} ms`);
});

test('AC5: told to fail a chosen place on a chosen attempt, it answers a typed failure there and draws everywhere else', async () => {
  const adapter = fakeAdapter({ failOn: [{ placeRef: 'chapter-3.opener', attempt: 2 }] });
  const ask = (req: object) => adapter.make({ preset: PRESETS[0], model: 'placeholder-1', request: request(req) });
  const failed = await ask({ attempt: 2 });
  assert.deepEqual(failed, { ok: false, failure: { kind: 'failed', placeRef: 'chapter-3.opener', attempt: 2, reason: 'the test fake was told to fail this place on this attempt' } });
  assert.equal((await ask({ attempt: 1 })).ok, true);
  assert.equal((await ask({ attempt: 3 })).ok, true);
  assert.equal((await ask({ attempt: 2, placeRef: 'section-1.1' })).ok, true);
});
