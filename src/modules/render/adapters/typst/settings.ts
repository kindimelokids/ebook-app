import type { RenderSettings } from '../../types.ts';

/** The settings that place the engine on this host: the Typst binary and the theme's font folder (the owner's step, milestones §A). */
export const SETTINGS = { binary: 'RENDER_TYPST_PATH', fonts: 'RENDER_FONT_DIR' } as const;

/** Reads the two settings. An unset or empty one is `undefined`, for the start-up check to name. No setting names the expected sha256. */
export function settingsFromEnv(env: Readonly<Record<string, string | undefined>>): RenderSettings {
  const value = (name: string) => (env[name] ? env[name] : undefined);
  return { binaryPath: value(SETTINGS.binary), fontDir: value(SETTINGS.fonts) };
}
