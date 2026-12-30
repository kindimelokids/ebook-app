import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { put, remove } from '../blob-store/index.ts';
import { migrate, query, tx } from '../db/index.ts';
import { record, type CostRef } from '../metering/index.ts';
import { checkRequest } from './request.ts';
import type { ImageSettings, MakeAnswer, MakeRequest, Preset, StyleGuide } from './types.ts';

const migrations = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

let open: ImageSettings | null = null;

const connected = (): ImageSettings => {
  if (!open) throw new Error('The image maker is not connected: call connect(settings) at start-up, with settingsFromEnv(process.env).');
  return open;
};

/** Opens the image maker with its adapter and the cost of a picture in paise. Start-up calls it once; a second call throws. */
export function connect(settings: ImageSettings): void {
  if (open) throw new Error('The image maker is already connected.');
  open = settings;
}

/** Forgets the settings; the next `connect` may open others. */
export function close(): void {
  open = null;
}

/** Creates this module's tables and seeds the preset styles. Start-up calls it once, after `db.connect`. */
export const setup = (): Promise<void> => migrate('images', migrations);

const presetOf = (row: Record<string, unknown>): Preset => ({
  presetId: row.preset_id as string,
  name: row.name as string,
  palette: row.palette as string[],
  isDefault: row.is_default as boolean,
});

const guideOf = (row: Record<string, unknown>): StyleGuide => ({
  guideId: row.guide_id as string,
  bookId: row.book_id as string,
  presetId: row.preset_id as string,
  model: row.model as string,
});

/** The preset styles on offer, in their order; exactly one is the default, the one an order that names none gets. */
export async function presets(): Promise<Preset[]> {
  return (await query('select preset_id, name, palette, is_default from images_presets order by sort')).map(presetOf);
}

/**
 * A book's one style guide: its preset and the model its pictures are made with. The first call makes it, with the connected adapter's model and
 * `presetId` (the default when none is named); every later call, at once or after, answers that guide unchanged (feature 06 AC2, AC3).
 */
export async function styleGuide(bookId: string, presetId?: string | null): Promise<StyleGuide> {
  const { adapter } = connected();
  const existing = await query('select guide_id, book_id, preset_id, model from images_guides where book_id = $1', [bookId]);
  if (existing.length) return guideOf(existing[0]);
  const chosen = await query(presetId ? 'select preset_id from images_presets where preset_id = $1' : 'select preset_id from images_presets where is_default', presetId ? [presetId] : []);
  if (!chosen.length) throw new RangeError(`There is no preset style "${presetId}".`);
  await query('insert into images_guides (guide_id, book_id, preset_id, model) values ($1, $2, $3, $4) on conflict (book_id) do nothing', [randomUUID(), bookId, chosen[0].preset_id, adapter.model]);
  return guideOf((await query('select guide_id, book_id, preset_id, model from images_guides where book_id = $1', [bookId]))[0]);
}

/**
 * Makes the picture of one image place in the book's style. A made picture is stored under `images/` at a new key, its asset row kept and one
 * image metered against `costRef`, the row and the metering together; a picture that cannot be made answers the adapter's typed failure
 * and keeps and meters nothing.
 */
export async function make(guide: StyleGuide, request: MakeRequest, costRef: CostRef): Promise<MakeAnswer> {
  const { adapter, costMinorPerImage } = connected();
  checkRequest(request);
  const [preset] = await query('select preset_id, name, palette from images_presets where preset_id = $1', [guide.presetId]);
  if (!preset) throw new Error(`The style guide of book ${guide.bookId} names a preset that is gone: "${guide.presetId}".`);
  const answer = await adapter.make({ preset: { presetId: preset.preset_id as string, name: preset.name as string, palette: preset.palette as string[] }, model: guide.model, request });
  if (!answer.ok) return answer;
  const assetId = randomUUID();
  const key = `${guide.bookId}/${assetId}.jpg`;
  if ((await put('images', key, answer.bytes)) !== 'created') throw new Error(`The key images/${key} was already used.`);
  try {
    await tx(async () => {
      await query(
        `insert into images_assets (asset_id, book_id, guide_id, place_ref, attempt, description, stand_in, width_px, height_px, model, blob_key)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [assetId, guide.bookId, guide.guideId, request.placeRef, request.attempt, request.description, answer.standIn, request.widthPx, request.heightPx, guide.model, key],
      );
      await record(costRef, 'image', { images: 1, standIn: answer.standIn, model: guide.model }, costMinorPerImage);
    });
  } catch (error) {
    // The database error is the one to report: a clean-up that fails too leaves an orphan under `<bookId>/`; its error stays on the database error as `cause`.
    await remove('images', key).catch((cleanup: unknown) => {
      if (error instanceof Error && error.cause === undefined) error.cause = cleanup;
    });
    throw error;
  }
  return { ok: true, assetId, bytes: answer.bytes, standIn: answer.standIn };
}
