import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { MakeRequest, PresetLook } from '../../types.ts';

export type DrawInput = { preset: PresetLook; request: MakeRequest };

const QUALITY = 85;
const NOISE = 16;
const DESCRIPTION_WORDS = 8;
const SHAPES = 7;

/** The seed of a picture: the same preset, place, description, size, attempt and references always give the same number. */
export function seedOf({ preset, request }: DrawInput): number {
  const { placeRef, description, widthPx, heightPx, attempt, references } = request;
  const digest = createHash('sha256').update(JSON.stringify([preset.presetId, placeRef, description, widthPx, heightPx, attempt, references])).digest();
  return digest.readUInt32BE(0);
}

/** mulberry32: a small seeded generator, so a picture is a function of its request. */
function generator(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** What an SVG text cannot hold: a control character other than tab, newline and carriage return (so also vertical tab and form feed), U+FFFE, U+FFFF, or half a surrogate pair. */
const UNDRAWABLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** The description's first `DESCRIPTION_WORDS` words as written, white space between them included: the only part of it the picture draws. */
const drawnText = (description: string): string => description.match(new RegExp(`\\S+(?:\\s+\\S+){0,${DESCRIPTION_WORDS - 1}}`))?.[0] ?? '';

/** Why this request's text cannot be drawn, or null when it can: the SVG parser rejects such a character, so it is a failure to answer, not an error to throw. Only the drawn words of the description are checked, and NUL anywhere in it, which the database refuses. */
export function undrawable({ placeRef, description, references }: MakeRequest): string | null {
  if (description.includes('\u0000') || UNDRAWABLE.test(drawnText(description))) return 'the description holds a character a picture cannot carry';
  if (UNDRAWABLE.test(placeRef)) return 'the place name holds a character a picture cannot carry';
  if (references.some((r) => r.name !== undefined && UNDRAWABLE.test(r.name))) return 'a reference name holds a character a picture cannot carry';
  return null;
}

const escapeXml = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

/** The gradient and its per-pixel noise: raw RGB, so the file is photo-sized and not a few kilobytes of flat colour. */
function background({ preset, request }: DrawInput, seed: number): Buffer {
  const { widthPx: w, heightPx: h } = request;
  const next = generator(seed);
  const angle = next() * Math.PI;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const corners = [0, w * dx, h * dy, w * dx + h * dy];
  const low = Math.min(...corners);
  const span = Math.max(...corners) - low || 1;
  const from = rgb(preset.palette[0]);
  const to = rgb(preset.palette[1]);
  const out = Buffer.alloc(w * h * 3);
  let noise = (seed ^ 0x9e3779b9) >>> 0 || 1;
  let i = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = (x * dx + y * dy - low) / span;
      noise ^= noise << 13;
      noise >>>= 0;
      noise ^= noise >>> 17;
      noise ^= noise << 5;
      noise >>>= 0;
      for (let c = 0; c < 3; c++) {
        const jitter = ((noise >>> (c * 5)) & 31) - NOISE;
        out[i++] = Math.max(0, Math.min(255, Math.round(from[c] + (to[c] - from[c]) * t + jitter)));
      }
    }
  }
  return out;
}

/** Flat shapes in the preset's two accent colours, placed by the seed: another attempt moves them. */
function shapesSvg({ preset, request }: DrawInput, seed: number): string {
  const { widthPx: w, heightPx: h } = request;
  const next = generator(seed ^ 0x51ed270b);
  const side = Math.min(w, h);
  const parts: string[] = [];
  for (let i = 0; i < SHAPES; i++) {
    const colour = preset.palette[2 + (i % 2)];
    const opacity = (0.55 + next() * 0.35).toFixed(2);
    const cx = (next() * w).toFixed(1);
    const cy = (next() * h).toFixed(1);
    const size = side * (0.08 + next() * 0.22);
    const kind = Math.floor(next() * 3);
    const turn = (next() * 360).toFixed(0);
    if (kind === 0) parts.push(`<circle cx="${cx}" cy="${cy}" r="${(size / 2).toFixed(1)}" fill="${colour}" fill-opacity="${opacity}"/>`);
    else if (kind === 1) parts.push(`<rect x="${(Number(cx) - size / 2).toFixed(1)}" y="${(Number(cy) - size / 2).toFixed(1)}" width="${size.toFixed(1)}" height="${size.toFixed(1)}" fill="${colour}" fill-opacity="${opacity}" transform="rotate(${turn} ${cx} ${cy})"/>`);
    else parts.push(`<polygon points="${cx},${(Number(cy) - size / 2).toFixed(1)} ${(Number(cx) + size / 2).toFixed(1)},${(Number(cy) + size / 2).toFixed(1)} ${(Number(cx) - size / 2).toFixed(1)},${(Number(cy) + size / 2).toFixed(1)}" fill="${colour}" fill-opacity="${opacity}" transform="rotate(${turn} ${cx} ${cy})"/>`);
  }
  return parts.join('');
}

/** What `references` names in the strip at the foot (ADR 0005 §What a placeholder picture is, row References). */
const referenceNames = (request: MakeRequest): string[] => request.references.map((r) => (r.kind === 'style' ? 'style ref' : `character: ${r.name ?? 'unnamed'}`));

/**
 * The SVG laid over the gradient: seeded shapes, the diagonal PLACEHOLDER band with the preset's name, the place label with its size and
 * attempt and the description's first words, the reference strip when there are references, and the corner mark. It never draws a caption.
 */
export function overlaySvg(input: DrawInput & { seed?: number }): string {
  const { preset, request } = input;
  const { widthPx: w, heightPx: h } = request;
  const seed = input.seed ?? seedOf(input);
  const u = Math.max(Math.min(w, h) / 20, 10);
  const words = request.description.trim().split(/\s+/).slice(0, DESCRIPTION_WORDS).join(' ');
  const font = 'font-family="Helvetica, Arial, sans-serif"';
  const strip = referenceNames(request);
  const lines = [
    `<text x="${3.4 * u}" y="${2.4 * u}" ${font} font-size="${2.2 * u}" font-weight="bold" fill="#FFFFFF" stroke="#000000" stroke-width="${u * 0.12}" paint-order="stroke">${escapeXml(request.placeRef)}</text>`,
    `<text x="${3.4 * u}" y="${4.1 * u}" ${font} font-size="${1.4 * u}" fill="#FFFFFF" stroke="#000000" stroke-width="${u * 0.1}" paint-order="stroke">${w} × ${h} px · attempt ${request.attempt}</text>`,
    `<text x="${3.4 * u}" y="${5.7 * u}" ${font} font-size="${1.2 * u}" fill="#FFFFFF" stroke="#000000" stroke-width="${u * 0.1}" paint-order="stroke">${escapeXml(words)}</text>`,
  ];
  const band =
    `<g transform="rotate(-18 ${w / 2} ${h / 2})"><rect x="${-w}" y="${h / 2 - 1.5 * u}" width="${3 * w}" height="${3 * u}" fill="#000000" fill-opacity="0.55"/>` +
    `<text x="${w / 2}" y="${h / 2 + 0.7 * u}" ${font} font-size="${2 * u}" font-weight="bold" letter-spacing="${u * 0.2}" text-anchor="middle" fill="#FFFFFF">PLACEHOLDER · ${escapeXml(preset.name)}</text></g>`;
  const foot = strip.length
    ? `<rect x="0" y="${h - 2.2 * u}" width="${w}" height="${2.2 * u}" fill="#000000" fill-opacity="0.6"/><text x="${u}" y="${h - 0.7 * u}" ${font} font-size="${1.1 * u}" fill="#FFFFFF">${escapeXml(strip.join(' · '))}</text>`
    : '';
  const corner = `<rect x="0" y="0" width="${2.4 * u}" height="${2.4 * u}" fill="#111111"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${shapesSvg(input, seed)}${band}${lines.join('')}${foot}${corner}</svg>`;
}

/** Draws the picture: an sRGB JPEG of exactly the asked pixel size. The same input gives the same bytes. */
export async function drawPicture(input: DrawInput): Promise<Uint8Array> {
  const { widthPx: width, heightPx: height } = input.request;
  const seed = seedOf(input);
  const jpeg = await sharp(background(input, seed), { raw: { width, height, channels: 3 } })
    .composite([{ input: Buffer.from(overlaySvg({ ...input, seed })), top: 0, left: 0 }])
    .toColourspace('srgb')
    .jpeg({ quality: QUALITY })
    .toBuffer();
  return new Uint8Array(jpeg);
}
