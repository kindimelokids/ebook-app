import { createAiText, settingsFromEnv, type AiText, type AiTextOptions, type Env } from '../modules/ai-text/index.ts';
import { localAdapter, localSettings } from './local-ai.ts';

/**
 * The text AI by setting. Outside local mode it is the real one, over the provider the settings name. In local mode it is the fake one,
 * which makes no call and reads no key, even when a key is set (so `npm test` and `npm run dev` are never paid for); only
 * `AI_LIVE=on` asks for the real one there, for a test that means to call the provider.
 */
export function makeAi(env: Env, options: Pick<AiTextOptions, 'fetch' | 'record'> = {}): AiText {
  if (env.APP_MODE === 'local' && env.AI_LIVE !== 'on') return createAiText({ ...options, settings: localSettings, adapter: localAdapter });
  return createAiText({ ...options, settings: settingsFromEnv(env) });
}
