/** A preset style as the adapter sees it: its id, its name and the four colours its pictures are drawn in. */
export type PresetLook = { presetId: string; name: string; palette: string[] };
/** A preset style as `presets()` lists it; `isDefault` marks the one used when an order names none. */
export type Preset = PresetLook & { isDefault: boolean };

/** One reference picture a request carries (f06 AC2, AC5): the style's reference, or a main character's. */
export type Reference = { kind: 'style' | 'character'; name?: string };

/** What a caller asks for: the picture of one image place, at that frame's pixel size. */
export type MakeRequest = { placeRef: string; widthPx: number; heightPx: number; description: string; attempt: number; references: Reference[] };

/** A picture that could not be made. `kind` grows as real adapters learn more ways to fail. */
export type ImageFailure = { kind: 'failed'; placeRef: string; attempt: number; reason: string };

/** The image-AI port: vendor-neutral. It answers bytes and the stand-in mark, or a typed failure; it never throws for a picture it cannot make. */
export type Adapter = {
  /** The model its pictures are made with, recorded in a book's style guide. */
  model: string;
  make: (input: { preset: PresetLook; model: string; request: MakeRequest }) => Promise<{ ok: true; bytes: Uint8Array; standIn: boolean } | { ok: false; failure: ImageFailure }>;
};

/** What `connect` takes: the adapter, and what metering records for each picture in paise. */
export type ImageSettings = { adapter: Adapter; costMinorPerImage: number };

/** A book's one style guide: its preset and the model its pictures are made with, fixed when the guide is made. */
export type StyleGuide = { guideId: string; bookId: string; presetId: string; model: string };

export type MakeAnswer = { ok: true; assetId: string; bytes: Uint8Array; standIn: boolean } | { ok: false; failure: ImageFailure };
