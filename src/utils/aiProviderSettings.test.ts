import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_PROVIDER_META,
  createDefaultProviderConfig,
  getActiveModelDisplayLabel,
  normalizeAiProviderId,
} from './aiProviderSettings.ts';

test('normalizeAiProviderId validates provider enum and falls back to gemini', () => {
  assert.equal(normalizeAiProviderId('openai'), 'openai');
  assert.equal(normalizeAiProviderId('anthropic'), 'anthropic');
  assert.equal(normalizeAiProviderId('gemini'), 'gemini');
  assert.equal(normalizeAiProviderId('unknown'), 'gemini');
  assert.equal(normalizeAiProviderId(undefined), 'gemini');
});

test('provider metadata matches per-provider Base URL requirements', () => {
  assert.equal(AI_PROVIDER_META.gemini.requiresBaseUrl, false);
  assert.equal(AI_PROVIDER_META.openai.requiresBaseUrl, true);
  assert.equal(AI_PROVIDER_META.anthropic.requiresBaseUrl, true);

  const openaiDefault = createDefaultProviderConfig('openai');
  assert.equal(openaiDefault.baseUrl, 'https://api.openai.com/v1');

  const anthropicDefault = createDefaultProviderConfig('anthropic');
  assert.equal(anthropicDefault.baseUrl, 'https://api.anthropic.com');

  const geminiDefault = createDefaultProviderConfig('gemini');
  assert.equal(geminiDefault.baseUrl, '');
});

test('getActiveModelDisplayLabel formats provider and selected model', () => {
  assert.equal(
    getActiveModelDisplayLabel({
      provider: 'openai',
      apiKey: '',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
    }),
    'OpenAI · gpt-4o-mini'
  );
});
