export type AiProviderId = 'gemini' | 'openai' | 'anthropic';

export interface ProviderModelOption {
  id: string;
  label: string;
}

export interface AiProviderConfig {
  provider: AiProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface ProviderMetadata {
  id: AiProviderId;
  name: string;
  defaultBaseUrl: string;
  defaultModel: string;
  requiresBaseUrl: boolean;
  keyPlaceholder: string;
  baseUrlPlaceholder: string;
}

export const AI_PROVIDER_META: Record<AiProviderId, ProviderMetadata> = {
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    defaultBaseUrl: '',
    defaultModel: 'gemini-4-hydrogen',
    requiresBaseUrl: false,
    keyPlaceholder: 'AIza...',
    baseUrlPlaceholder: '',
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    requiresBaseUrl: true,
    keyPlaceholder: 'sk-...',
    baseUrlPlaceholder: 'https://api.openai.com/v1',
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    requiresBaseUrl: true,
    keyPlaceholder: 'sk-ant-...',
    baseUrlPlaceholder: 'https://api.anthropic.com',
  },
};

export const AI_PROVIDER_LIST: ProviderMetadata[] = [
  AI_PROVIDER_META.gemini,
  AI_PROVIDER_META.openai,
  AI_PROVIDER_META.anthropic,
];

const PREFS_STORAGE_KEY = 'graphstory_ai_provider_prefs_v1';
const SESSION_KEYS_STORAGE_KEY = 'graphstory_ai_provider_keys_v1';

export function normalizeAiProviderId(raw: unknown): AiProviderId {
  if (raw === 'openai' || raw === 'anthropic' || raw === 'gemini') {
    return raw;
  }
  return 'gemini';
}

export function createDefaultProviderConfig(provider: AiProviderId = 'gemini'): AiProviderConfig {
  const meta = AI_PROVIDER_META[provider];
  return {
    provider,
    apiKey: '',
    baseUrl: meta.defaultBaseUrl,
    model: meta.defaultModel,
  };
}

export function getActiveModelDisplayLabel(config: AiProviderConfig): string {
  const providerName = AI_PROVIDER_META[config.provider].name;
  const modelName = config.model.trim() || AI_PROVIDER_META[config.provider].defaultModel;
  return `${providerName} · ${modelName}`;
}

export interface StoredProviderDrafts {
  activeProvider: AiProviderId;
  configs: Record<AiProviderId, AiProviderConfig>;
}

export function createInitialProviderDrafts(): StoredProviderDrafts {
  const base: StoredProviderDrafts = {
    activeProvider: 'gemini',
    configs: {
      gemini: createDefaultProviderConfig('gemini'),
      openai: createDefaultProviderConfig('openai'),
      anthropic: createDefaultProviderConfig('anthropic'),
    },
  };

  if (typeof window === 'undefined') return base;

  try {
    const rawPrefs = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (rawPrefs) {
      const parsed = JSON.parse(rawPrefs) as {
        activeProvider?: unknown;
        configs?: Partial<Record<AiProviderId, { baseUrl?: unknown; model?: unknown }>>;
      };
      base.activeProvider = normalizeAiProviderId(parsed.activeProvider);
      for (const pid of ['gemini', 'openai', 'anthropic'] as AiProviderId[]) {
        const entry = parsed.configs?.[pid];
        if (entry) {
          if (typeof entry.baseUrl === 'string' && AI_PROVIDER_META[pid].requiresBaseUrl) {
            base.configs[pid].baseUrl = entry.baseUrl;
          }
          if (typeof entry.model === 'string' && entry.model.trim()) {
            base.configs[pid].model = entry.model.trim();
          }
        }
      }
    }

    const rawKeys = window.sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY);
    if (rawKeys) {
      const parsedKeys = JSON.parse(rawKeys) as Partial<Record<AiProviderId, unknown>>;
      for (const pid of ['gemini', 'openai', 'anthropic'] as AiProviderId[]) {
        const k = parsedKeys?.[pid];
        if (typeof k === 'string') {
          base.configs[pid].apiKey = k;
        }
      }
    }
  } catch {
    // Ignore storage read errors in restricted environments
  }

  return base;
}

export function saveProviderDrafts(drafts: StoredProviderDrafts): void {
  if (typeof window === 'undefined') return;
  try {
    const prefsPayload = {
      activeProvider: drafts.activeProvider,
      configs: {
        gemini: { model: drafts.configs.gemini.model },
        openai: {
          baseUrl: drafts.configs.openai.baseUrl,
          model: drafts.configs.openai.model,
        },
        anthropic: {
          baseUrl: drafts.configs.anthropic.baseUrl,
          model: drafts.configs.anthropic.model,
        },
      },
    };
    window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefsPayload));

    const keysPayload = {
      gemini: drafts.configs.gemini.apiKey,
      openai: drafts.configs.openai.apiKey,
      anthropic: drafts.configs.anthropic.apiKey,
    };
    window.sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, JSON.stringify(keysPayload));
  } catch {
    // Ignore storage quota/privacy errors
  }
}
