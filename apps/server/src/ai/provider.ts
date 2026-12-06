import type { AiModelInfo } from '@thiran/shared';
import type { AppConfig } from '../config.js';
import { createAnthropicProvider } from './anthropic.js';
import { createGeminiProvider } from './gemini.js';
import { createMockProvider } from './mock.js';
import { createOpenAiProvider } from './openai.js';
import type { AiProvider } from './types.js';

const MODEL_LABELS: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
  'claude-fable-5-2': 'Claude Fable 5.2',
  'gpt-4o': 'GPT-4o',
  'gpt-4o-mini': 'GPT-4o mini',
  'o3-mini': 'o3-mini',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
};

export function modelInfo(config: AppConfig): AiModelInfo[] {
  return config.AI_MODELS.map((id) => ({ id, label: MODEL_LABELS[id] ?? id }));
}

export function createProvider(config: AppConfig): AiProvider {
  if (config.AI_PROVIDER === 'mock') return createMockProvider();
  if (config.AI_PROVIDER === 'openai') {
    return createOpenAiProvider({
      apiKey: config.OPENAI_API_KEY,
      baseUrl: config.OPENAI_BASE_URL,
      maxTokens: config.AI_MAX_TOKENS,
      timeoutMs: config.AI_TIMEOUT_MS,
    });
  }
  if (config.AI_PROVIDER === 'gemini') {
    return createGeminiProvider({
      apiKey: config.GEMINI_API_KEY,
      baseUrl: config.GEMINI_BASE_URL,
      maxTokens: config.AI_MAX_TOKENS,
      timeoutMs: config.AI_TIMEOUT_MS,
    });
  }
  return createAnthropicProvider({
    apiKey: config.ANTHROPIC_API_KEY,
    maxTokens: config.AI_MAX_TOKENS,
    effort: config.AI_EFFORT,
    timeoutMs: config.AI_TIMEOUT_MS,
  });
}
