import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  PlugZap,
  X,
} from 'lucide-react';
import {
  AI_PROVIDER_LIST,
  AI_PROVIDER_META,
  getActiveModelDisplayLabel,
  type AiProviderConfig,
  type AiProviderId,
  type ProviderModelOption,
  type StoredProviderDrafts,
} from '../utils/aiProviderSettings';

interface ModelSettingsModalProps {
  isOpen: boolean;
  drafts: StoredProviderDrafts;
  activeConfig: AiProviderConfig;
  verifiedModelsByProvider: Partial<Record<AiProviderId, ProviderModelOption[]>>;
  onClose: () => void;
  onSave: (
    nextDrafts: StoredProviderDrafts,
    nextModelsByProvider: Partial<Record<AiProviderId, ProviderModelOption[]>>
  ) => void;
}

export const ModelSettingsModal: React.FC<ModelSettingsModalProps> = ({
  isOpen,
  drafts,
  activeConfig,
  verifiedModelsByProvider,
  onClose,
  onSave,
}) => {
  const [selectedProvider, setSelectedProvider] = useState<AiProviderId>(drafts.activeProvider);
  const [localConfigs, setLocalConfigs] = useState<Record<AiProviderId, AiProviderConfig>>(
    drafts.configs
  );
  const [modelsMap, setModelsMap] =
    useState<Partial<Record<AiProviderId, ProviderModelOption[]>>>(verifiedModelsByProvider);
  const [verifiedSignatureMap, setVerifiedSignatureMap] = useState<
    Partial<Record<AiProviderId, string>>
  >({});

  const [showApiKey, setShowApiKey] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [checkSuccessMsg, setCheckSuccessMsg] = useState<string | null>(null);
  const checkRequestIdRef = useRef(0);
  const selectedProviderRef = useRef(selectedProvider);
  selectedProviderRef.current = selectedProvider;
  const localConfigsRef = useRef(localConfigs);
  localConfigsRef.current = localConfigs;

  const buildSignature = (cfg: AiProviderConfig) =>
    `${cfg.provider}::${cfg.apiKey.trim()}::${cfg.baseUrl.trim()}`;

  // Sync state when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setSelectedProvider(drafts.activeProvider);
    setLocalConfigs({
      gemini: { ...drafts.configs.gemini },
      openai: { ...drafts.configs.openai },
      anthropic: { ...drafts.configs.anthropic },
    });
    setModelsMap(verifiedModelsByProvider);
    const sigs: Partial<Record<AiProviderId, string>> = {};
    for (const pid of ['gemini', 'openai', 'anthropic'] as AiProviderId[]) {
      if ((verifiedModelsByProvider[pid]?.length ?? 0) > 0) {
        sigs[pid] = buildSignature(drafts.configs[pid]);
      }
    }
    setVerifiedSignatureMap(sigs);
    setShowApiKey(false);
    setCheckError(null);
    setCheckSuccessMsg(null);
  }, [isOpen, drafts, verifiedModelsByProvider]);

  // Escape key handler
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentConfig = localConfigs[selectedProvider];
  const providerMeta = AI_PROVIDER_META[selectedProvider];
  const currentSignature = buildSignature(currentConfig);
  const isCurrentVerified =
    verifiedSignatureMap[selectedProvider] === currentSignature &&
    (modelsMap[selectedProvider]?.length ?? 0) > 0;
  const currentModels = isCurrentVerified ? modelsMap[selectedProvider] ?? [] : [];

  const updateCurrentConfig = (patch: Partial<AiProviderConfig>) => {
    setLocalConfigs((prev) => ({
      ...prev,
      [selectedProvider]: {
        ...prev[selectedProvider],
        ...patch,
      },
    }));
    if (patch.apiKey !== undefined || patch.baseUrl !== undefined) {
      setCheckError(null);
      setCheckSuccessMsg(null);
    }
  };

  const handleProviderChange = (nextProvider: AiProviderId) => {
    setSelectedProvider(nextProvider);
    setShowApiKey(false);
    setCheckError(null);
    setCheckSuccessMsg(null);
  };

  const handleCheckConnection = async () => {
    const checkedProvider = selectedProvider;
    const checkedConfig = currentConfig;
    const checkedProviderMeta = providerMeta;
    const checkedSignature = buildSignature(checkedConfig);
    const requestId = ++checkRequestIdRef.current;

    setIsChecking(true);
    setCheckError(null);
    setCheckSuccessMsg(null);

    try {
      const res = await fetch('/api/provider/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: checkedProvider,
          apiKey: checkedConfig.apiKey,
          baseUrl: checkedProviderMeta.requiresBaseUrl ? checkedConfig.baseUrl : undefined,
        }),
      });

      const payload = (await res.json()) as {
        ok?: boolean;
        models?: ProviderModelOption[];
        normalizedBaseUrl?: string;
        usedServerFallbackKey?: boolean;
        error?: string;
      };

      if (requestId !== checkRequestIdRef.current) return;
      const stillOnCheckedProvider = selectedProviderRef.current === checkedProvider;

      if (!res.ok || !payload.ok || !Array.isArray(payload.models)) {
        if (stillOnCheckedProvider) {
          setCheckError(payload.error || 'بررسی اتصال با خطا مواجه شد.');
        }
        return;
      }

      const nextModels = payload.models;
      const normalizedBaseUrl =
        checkedProviderMeta.requiresBaseUrl && payload.normalizedBaseUrl
          ? payload.normalizedBaseUrl
          : checkedConfig.baseUrl;

      let verifiedSignature: string | null = null;
      const latestConfig = localConfigsRef.current[checkedProvider];
      const latestModelMatches = nextModels.some((m) => m.id === latestConfig.model);
      const applyNormalizedBaseUrl = latestConfig.baseUrl.trim() === checkedConfig.baseUrl.trim();
      const applyModel = latestConfig.model === checkedConfig.model;
      const updatedConfig: AiProviderConfig = {
        ...latestConfig,
        baseUrl: applyNormalizedBaseUrl ? normalizedBaseUrl : latestConfig.baseUrl,
        model: applyModel
          ? latestModelMatches
            ? latestConfig.model
            : nextModels[0]?.id ?? latestConfig.model
          : latestConfig.model,
      };
      if (
        updatedConfig.apiKey.trim() === checkedConfig.apiKey.trim() &&
        updatedConfig.baseUrl.trim() === normalizedBaseUrl.trim()
      ) {
        verifiedSignature = buildSignature(updatedConfig);
      }
      localConfigsRef.current = {
        ...localConfigsRef.current,
        [checkedProvider]: updatedConfig,
      };
      setLocalConfigs((prev) => ({
        ...prev,
        [checkedProvider]: updatedConfig,
      }));
      setModelsMap((prev) => ({
        ...prev,
        [checkedProvider]: nextModels,
      }));
      if (verifiedSignature) {
        const signatureToStore = verifiedSignature;
        setVerifiedSignatureMap((prev) => ({
          ...prev,
          [checkedProvider]: signatureToStore,
        }));
      }

      if (stillOnCheckedProvider) {
        setCheckSuccessMsg(
          payload.usedServerFallbackKey
            ? `اتصال با کلید پیش‌فرض سرور برقرار شد و ${nextModels.length} مدل دریافت شد.`
            : `اتصال برقرار شد و توکن معتبر است (${nextModels.length} مدل دریافت شد).`
        );
      }
    } catch (err) {
      if (requestId !== checkRequestIdRef.current) return;
      if (selectedProviderRef.current === checkedProvider) {
        setCheckError(
          err instanceof Error ? err.message : 'خطا در برقراری ارتباط با سرور برای بررسی توکن.'
        );
      }
    } finally {
      if (requestId === checkRequestIdRef.current) {
        setIsChecking(false);
      }
    }
  };

  const canSave =
    isCurrentVerified ||
    (selectedProvider === 'gemini' && !currentConfig.apiKey.trim());

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) {
      setCheckError('ابتدا دکمه Check (بررسی اتصال) را بزنید تا توکن تایید و لیست مدل‌ها دریافت شود.');
      return;
    }

    onSave(
      {
        activeProvider: selectedProvider,
        configs: localConfigs,
      },
      modelsMap
    );
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="model-settings-title"
        data-testid="model-settings-modal"
        className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="space-y-0.5 min-w-0">
            <h2 id="model-settings-title" className="text-base font-bold truncate">
              تنظیمات مدل هوش مصنوعی
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              مدل فعال فعلی:{' '}
              <span dir="ltr" className="font-mono text-slate-700 dark:text-slate-300">
                {getActiveModelDisplayLabel(activeConfig)}
              </span>
            </p>
          </div>
          <button
            type="button"
            data-testid="settings-close-button"
            onClick={onClose}
            aria-label="بستن تنظیمات"
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSave} className="p-6 space-y-5 overflow-y-auto">
          {/* Provider Dropdown */}
          <div className="space-y-2">
            <label
              htmlFor="provider-select"
              className="block text-sm font-medium text-slate-800 dark:text-slate-200"
            >
              انتخاب ارائه‌دهنده (Provider)
            </label>
            <select
              id="provider-select"
              data-testid="settings-provider-select"
              value={selectedProvider}
              onChange={(e) => handleProviderChange(e.target.value as AiProviderId)}
              className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
            >
              {AI_PROVIDER_LIST.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {/* Base URL (OpenAI & Anthropic only) */}
          {providerMeta.requiresBaseUrl && (
            <div className="space-y-2">
              <label
                htmlFor="provider-base-url"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                آدرس Base URL
              </label>
              <input
                id="provider-base-url"
                data-testid="settings-base-url-input"
                type="url"
                dir="ltr"
                required
                value={currentConfig.baseUrl}
                onChange={(e) => updateCurrentConfig({ baseUrl: e.target.value })}
                placeholder={providerMeta.baseUrlPlaceholder}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
          )}

          {/* API Key Input */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="provider-api-key"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                کلید API Key ({providerMeta.name})
              </label>
              {selectedProvider === 'gemini' && (
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  خالی = استفاده از کلید سرور (در صورت تنظیم)
                </span>
              )}
            </div>
            <div className="relative flex items-center">
              <input
                id="provider-api-key"
                data-testid="settings-api-key-input"
                type={showApiKey ? 'text' : 'password'}
                dir="ltr"
                autoComplete="off"
                value={currentConfig.apiKey}
                onChange={(e) => updateCurrentConfig({ apiKey: e.target.value })}
                placeholder={providerMeta.keyPlaceholder}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 pl-3.5 pr-11 py-2.5 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((v) => !v)}
                aria-label={showApiKey ? 'مخفی کردن API Key' : 'نمایش API Key'}
                className="absolute right-2.5 w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Check Connection Button */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <button
              type="button"
              data-testid="settings-check-button"
              disabled={isChecking}
              onClick={handleCheckConnection}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-sky-600 dark:border-sky-500 bg-sky-50 dark:bg-sky-950/50 hover:bg-sky-100 dark:hover:bg-sky-900/60 disabled:opacity-60 text-sky-800 dark:text-sky-200 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isChecking ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <PlugZap className="w-4 h-4" />
              )}
              <span>{isChecking ? 'در حال بررسی اتصال...' : 'Check (بررسی اتصال و دریافت مدل‌ها)'}</span>
            </button>

            {isCurrentVerified && !checkSuccessMsg && (
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>اتصال تایید شده</span>
              </span>
            )}
          </div>

          {/* Check Error Feedback */}
          {checkError && (
            <div
              role="alert"
              data-testid="settings-check-error"
              className="rounded-xl border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 p-3.5 flex items-start gap-2.5 text-xs text-red-900 dark:text-red-200 leading-relaxed"
            >
              <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <span>{checkError}</span>
            </div>
          )}

          {/* Check Success Feedback */}
          {checkSuccessMsg && (
            <div
              role="status"
              data-testid="settings-check-success"
              className="rounded-xl border border-emerald-200 dark:border-emerald-800/70 bg-emerald-50 dark:bg-emerald-950/40 p-3.5 flex items-start gap-2.5 text-xs text-emerald-900 dark:text-emerald-200 leading-relaxed"
            >
              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              <span>{checkSuccessMsg}</span>
            </div>
          )}

          {/* Separate Models Dropdown (shown once API check passes and models are fetched) */}
          {isCurrentVerified && currentModels.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label
                htmlFor="provider-model-select"
                className="block text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                انتخاب مدل ({currentModels.length.toLocaleString('fa-IR')} مدل در دسترس)
              </label>
              <select
                id="provider-model-select"
                data-testid="settings-model-select"
                dir="ltr"
                value={currentConfig.model}
                onChange={(e) => updateCurrentConfig({ model: e.target.value })}
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
              >
                {currentModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Footer Buttons */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            >
              انصراف
            </button>
            <button
              type="submit"
              data-testid="settings-save-button"
              className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              ذخیره و اعمال تنظیمات
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
