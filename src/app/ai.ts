import { createAiText, settingsFromEnv, type AiText, type AiTextOptions, type Env } from '../modules/ai-text/index.ts';
import { localAdapter, localSettings } from './local-ai.ts';

/**
 * Which text AI the settings give: in local mode the stand-in, unless `AI_LIVE=on`; outside local mode the live one. `makeAi` builds
 * by this rule, and `orders` is told it, so a book is never made on the stand-in, which cannot write one (p6-f02-17).
 */
export const textAiOf = (env: Env): 'live' | 'stand-in' => (env.APP_MODE === 'local' && env.AI_LIVE !== 'on' ? 'stand-in' : 'live');

/**
 * The text AI by setting. Outside local mode it is the real one, over the provider the settings name. In local mode it is the fake one,
 * which makes no call and reads no key, even when a key is set (so `npm test` and `npm run dev` are never paid for); only
 * `AI_LIVE=on` asks for the real one there, for a test that means to call the provider.
 */
export function makeAi(env: Env, options: Pick<AiTextOptions, 'fetch' | 'record'> = {}): AiText {
  if (textAiOf(env) === 'stand-in') return createAiText({ ...options, settings: localSettings, adapter: localAdapter });
  return createAiText({ ...options, settings: settingsFromEnv(env) });
}
