// p6-f03-03 AC4, written first: the adapter is chosen by setting. An unset, empty or unknown IMAGE_PROVIDER is refused naming the setting or the
// folders that exist, and `placeholder` is refused under VERCEL_ENV=production (ADR 0005 Decisions 3, 6, §Choosing the adapter by setting).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsFromEnv } from '../src/modules/images/index.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('AC4: IMAGE_PROVIDER=placeholder gives the placeholder adapter, model placeholder-1, at no cost', () => {
  const settings = settingsFromEnv({ IMAGE_PROVIDER: 'placeholder' });
  assert.equal(settings.adapter.model, 'placeholder-1');
  assert.equal(settings.costMinorPerImage, 0);
});

test('AC4: an unset or empty IMAGE_PROVIDER is refused, naming the setting and the folders that exist', () => {
  for (const env of [{}, { IMAGE_PROVIDER: '' }, { IMAGE_PROVIDER: undefined }]) {
    assert.throws(() => settingsFromEnv(env), (error: Error) => /IMAGE_PROVIDER/.test(error.message) && /placeholder/.test(error.message), JSON.stringify(env));
  }
});

test('AC4: an unknown IMAGE_PROVIDER is refused, naming the folders that exist', () => {
  for (const name of ['google', 'Placeholder', '../placeholder', 'placeholder/']) {
    assert.throws(
      () => settingsFromEnv({ IMAGE_PROVIDER: name }),
      (error: Error) => error.message.includes('IMAGE_PROVIDER') && error.message.includes(`"${name}"`) && /folders?.*placeholder/.test(error.message),
      name,
    );
  }
});

test('AC4: placeholder is refused when the host reports production, and allowed on preview, development or none', () => {
  assert.throws(() => settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', VERCEL_ENV: 'production' }), (error: Error) => /VERCEL_ENV/.test(error.message) && /IMAGE_PROVIDER/.test(error.message));
  for (const VERCEL_ENV of ['preview', 'development', '', undefined]) assert.doesNotThrow(() => settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', VERCEL_ENV }), String(VERCEL_ENV));
});

test('IMAGE_MODEL names the model, defaulting to the adapter\'s own', () => {
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_MODEL: 'placeholder-2' }).adapter.model, 'placeholder-2');
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_MODEL: '' }).adapter.model, 'placeholder-1');
});

test('IMAGE_PRICE_PER_IMAGE is dollars a picture, kept as whole paise rounded up at IMAGE_USD_INR (default 93.5)', () => {
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.04' }).costMinorPerImage, 374);
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.04', IMAGE_USD_INR: '100' }).costMinorPerImage, 400);
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '' }).costMinorPerImage, 0);
});

test('a price that is not a whole number of paise is rounded up, never down ($0.039 at 93.5 is 364.65 paise, kept as 365)', () => {
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.039' }).costMinorPerImage, 365);
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.03011', IMAGE_USD_INR: '100' }).costMinorPerImage, 302);
  assert.equal(settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PRICE_PER_IMAGE: '0.001' }).costMinorPerImage, 10);
});

test('a bad price, rate or delay stops start-up naming the setting', () => {
  const bad: [string, string][] = [['IMAGE_PRICE_PER_IMAGE', '-1'], ['IMAGE_PRICE_PER_IMAGE', 'free'], ['IMAGE_USD_INR', '0'], ['IMAGE_USD_INR', 'x'], ['IMAGE_PLACEHOLDER_DELAY_MS', '-5'], ['IMAGE_PLACEHOLDER_DELAY_MS', '1.5'], ['IMAGE_PLACEHOLDER_DELAY_MS', 'soon']];
  for (const [name, value] of bad) assert.throws(() => settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', [name]: value }), (error: Error) => error.message.includes(name), `${name}=${value}`);
});

test('IMAGE_PLACEHOLDER_DELAY_MS makes the adapter wait before it answers', async () => {
  const { adapter } = settingsFromEnv({ IMAGE_PROVIDER: 'placeholder', IMAGE_PLACEHOLDER_DELAY_MS: '80' });
  const started = Date.now();
  await adapter.make({
    preset: { presetId: 'x', name: 'X', palette: ['#111111', '#222222', '#333333', '#444444'] },
    model: 'placeholder-1',
    request: { placeRef: 'cover', widthPx: 60, heightPx: 40, description: 'd', attempt: 1, references: [] },
  });
  assert.ok(Date.now() - started >= 75);
});

test('the image-encoding dependency is in package.json, pinned to one exact version', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.match(pkg.dependencies.sharp ?? '', /^\d+\.\d+\.\d+$/);
});
