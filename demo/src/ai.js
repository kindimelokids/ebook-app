// Picks the client for the configured provider. Both clients answer json({ label, system, prompt, schema }) and keep calls[].
import { aiConfig, readEnvFiles } from './ai-config.js';
import { ClaudeClient } from './claude.js';
import { OpenAIClient } from './openai-client.js';

export function makeClient(config) {
  return config.format === 'anthropic'
    ? new ClaudeClient({ apiKey: config.apiKey, model: config.model, baseUrl: config.baseUrl })
    : new OpenAIClient(config);
}

// The shell's variables win over ebook-app/.env.local.
export const loadAiConfig = (demoDir) => aiConfig({ ...readEnvFiles(demoDir), ...process.env });
