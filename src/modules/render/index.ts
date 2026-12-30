/**
 * `render`: makes a file from a composed document and counts its pages, behind the renderer port (module map row `render`;
 * ADR 0003). Its engine lives in `adapters/`; nothing of it crosses this file. Start-up calls `checkEngine` once and passes
 * the engine it answers to `createRender`.
 */
export { checkEngine, createRender, settingsFromEnv } from './render.ts';
export type { Engine, Overflow, RenderOptions, RenderRequest, RenderSettings, Rendered } from './types.ts';
