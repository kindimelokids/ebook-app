import { fakeAdapter, type AiSettings } from '../modules/ai-text/index.ts';

/**
 * The words that make the local text AI answer in a chosen way, so that a refusal, a failed check and a sensitive topic can be reached
 * without a provider. Devanagari, so that a test that types them into a Hindi page adds no English word to it.
 */
export const LOCAL_WORDS = { refuse: 'प्रतिबंधित', unavailable: 'अनुपलब्ध', medical: 'चिकित्सा' } as const;

const topicOf = (prompt: string): string => {
  const written = /<topic>\n([\s\S]*?)\n<\/topic>/.exec(prompt)?.[1] ?? '""';
  try {
    return String(JSON.parse(written));
  } catch {
    return '';
  }
};

/**
 * The text AI of local mode, with no network and no key: a topic check answers "none" for every topic, bar the three words above
 * (refused in the first category listed in the prompt, sensitive as medical, or a failed call).
 */
export const localAdapter = fakeAdapter(({ prompt }) => {
  const topic = topicOf(prompt);
  if (topic.includes(LOCAL_WORDS.unavailable)) throw new Error('the local text AI was asked to fail');
  if (topic.includes(LOCAL_WORDS.refuse)) return { category: /^- ([\w-]+):/m.exec(prompt)?.[1] ?? 'none', kind: 'none' };
  if (topic.includes(LOCAL_WORDS.medical)) return { category: 'none', kind: 'medical' };
  return { category: 'none', kind: 'none' };
});

/** One route for every purpose, with a key that is no key: it is never sent anywhere. */
export const localSettings: AiSettings = {
  usdToInr: 1,
  routeFor: () => ({ provider: 'local', model: 'local', baseUrl: 'http://localhost.invalid', thinking: false, schemaMode: 'json', price: null, apiKey: 'local-stand-in-key' }),
};
