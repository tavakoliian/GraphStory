import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Loader2,
  AlertCircle,
  Volume2,
  ArrowDownLeft,
  CheckCircle2,
  Circle,
  FolderCheck,
  RotateCcw,
  Sparkles,
  Lightbulb,
  Target,
  ArrowRight,
  ChevronLeft,
  CornerDownLeft,
  X,
} from 'lucide-react';
import type {
  FeatureWalkthrough,
  GraphEdge,
  GraphNode,
  LoadedProjectBundle,
  ProjectAnalysisResponse,
  ProjectFeature,
  VoiceOption,
} from '../types/graphify';
import { buildProjectDigestForAI, extractFeatureSubgraph } from '../utils/graphifyParser';
import { extractDomainKey } from '../utils/featureDiscovery';
import { assessWalkthroughPedagogy } from '../utils/explanationQuality';
import { collectFeatureSourceContextAsync } from '../utils/projectFolderReader';
import { resolveStepCodeDisplay } from '../utils/codeDisplay';
import {
  cleanSymbolName,
  extractCalleesFromStep,
  extractLineCalleesMap,
  resolveCalleeDefinitionAsync,
  type CalleeTarget,
} from '../utils/functionLookup';
import {
  buildWalkthroughCacheKey,
  getCachedFeatureWalkthrough,
  setCachedFeatureWalkthrough,
} from '../utils/projectCache';
import { maybeCompressJsonPayload } from '../utils/compression';
import type { AiProviderConfig } from '../utils/aiProviderSettings';
import type { ReasoningLevel } from '../utils/reasoningPlans';
import { resolveVoiceForProvider } from '../utils/voiceOptions';
import {
  INITIAL_FEATURE_PROGRESS,
  formatBytes,
  formatEta,
  formatTransferSpeed,
  getFeatureAnalysisStageLabel,
  type FeatureAnalysisProgressState,
} from '../utils/uploadProgress';
import { AnimatedFlowGraph } from './AnimatedFlowGraph';
import { WalkthroughPlaybackBar } from './WalkthroughPlaybackBar';
import { SynchronizedCodePanel } from './SynchronizedCodePanel';

const MAX_DRILL_DEPTH = 4;

interface DrillParentSnapshot {
  walkthrough: FeatureWalkthrough;
  stepIndex: number;
  lineNumber: number | null;
  label: string;
  filePath: string;
  symbolName: string;
  startLine: number;
  endLine: number;
  cacheKey: string;
  savedAudioTime: number;
  wasPlayingBeforeDive: boolean;
}

interface ActiveDiveState {
  label: string;
  filePath: string;
  symbolName: string;
  startLine: number;
  endLine: number;
  walkthrough: FeatureWalkthrough;
  cacheKey: string;
  callee: CalleeTarget;
  callerSymbol?: string;
  callerFile?: string;
  callerNodeId?: string;
}

function normalizeLookupPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

async function runFeatureJobRequest(params: {
  payload: Record<string, unknown>;
  signal: AbortSignal;
  onProgress: (partial: Partial<FeatureAnalysisProgressState>) => void;
}): Promise<FeatureWalkthrough> {
  const { payload, signal, onProgress } = params;
  const encoded = await maybeCompressJsonPayload(JSON.stringify(payload));

  let activeJobId: string | null = null;
  const cancelRemoteJob = () => {
    if (activeJobId) {
      const idToCancel = activeJobId;
      activeJobId = null;
      void fetch(`/api/feature-jobs/${encodeURIComponent(idToCancel)}/cancel`, {
        method: 'POST',
      }).catch(() => {});
    }
  };
  signal.addEventListener('abort', cancelRemoteJob, { once: true });

  const res = await fetch('/api/feature-jobs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(encoded.compressed ? { 'Content-Encoding': 'gzip' } : {}),
    },
    body: encoded.body as BodyInit,
    signal,
  });

  const initData = (await res.json().catch(() => ({}))) as {
    jobId?: string;
    error?: string;
  };
  if (!res.ok || !initData.jobId) {
    throw new Error(initData.error || 'خطا در شروع تحلیل مسیر قابلیت');
  }
  activeJobId = initData.jobId;

  let resolvedWalkthrough: FeatureWalkthrough | null = null;
  let consecutivePollErrors = 0;
  const pollStartedAt = performance.now();

  while (!signal.aborted && performance.now() - pollStartedAt < 8 * 60 * 1_000) {
    try {
      const pollRes = await fetch(
        `/api/feature-jobs/${encodeURIComponent(activeJobId!)}`,
        {
          cache: 'no-store',
          signal,
        }
      );
      if (pollRes.status === 404) {
        throw new Error('شناسه تحلیل قابلیت منقضی شد. لطفاً دوباره تلاش کنید.');
      }
      if (!pollRes.ok) {
        throw new Error(`POLL_HTTP_${pollRes.status}`);
      }
      const jobData = (await pollRes.json()) as {
        status?: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
        progress?: Partial<FeatureAnalysisProgressState>;
        result?: FeatureWalkthrough;
        error?: string;
      };
      consecutivePollErrors = 0;

      if (jobData.progress && !signal.aborted) {
        onProgress(jobData.progress);
      }

      if (jobData.status === 'done' && jobData.result) {
        activeJobId = null;
        resolvedWalkthrough = jobData.result;
        break;
      }
      if (jobData.status === 'error' || jobData.status === 'cancelled') {
        activeJobId = null;
        throw new Error(jobData.error || 'خطا در تحلیل مسیر قابلیت');
      }
    } catch (pollErr) {
      if (signal.aborted || (pollErr instanceof Error && pollErr.name === 'AbortError')) {
        throw pollErr;
      }
      const msg = pollErr instanceof Error ? pollErr.message : '';
      if (
        msg &&
        !msg.startsWith('POLL_HTTP_') &&
        !/failed to fetch|networkerror|load failed|json/i.test(msg)
      ) {
        throw pollErr;
      }
      consecutivePollErrors += 1;
      if (consecutivePollErrors >= 6) {
        throw new Error('ارتباط با سرور برای دریافت مسیر قابلیت قطع شد. لطفاً دوباره تلاش کنید.');
      }
    }

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 950);
    });
  }

  if (activeJobId && !signal.aborted) {
    cancelRemoteJob();
    throw new Error('زمان انتظار برای تحلیل این قابلیت به پایان رسید. لطفاً دوباره تلاش کنید.');
  }

  if (!resolvedWalkthrough) {
    throw new Error('پاسخ کاملی برای مسیر این قابلیت دریافت نشد.');
  }

  return resolvedWalkthrough;
}

function hashNarration(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

interface FeatureWalkthroughStudioProps {
  bundle: LoadedProjectBundle;
  analysis: ProjectAnalysisResponse;
  voice: VoiceOption;
  reasoningLevel: ReasoningLevel;
  providerConfig: AiProviderConfig;
  geminiApiKey?: string;
  isDark: boolean;
  onChangeVoice: (voice: VoiceOption) => void;
  onOpenOverviewStory: () => void;
  onAppendFeatures?: (incoming: ProjectFeature[]) => number;
}

export const FeatureWalkthroughStudio: React.FC<FeatureWalkthroughStudioProps> = ({
  bundle,
  analysis,
  voice,
  reasoningLevel,
  providerConfig,
  geminiApiKey,
  isDark,
  onChangeVoice,
  onOpenOverviewStory,
  onAppendFeatures,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(
    analysis.features[0]?.id ?? null
  );

  const [walkthroughCache, setWalkthroughCache] = useState<Record<string, FeatureWalkthrough>>({});
  const [loadingFeatureId, setLoadingFeatureId] = useState<string | null>(null);
  const [featureError, setFeatureError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [featureProgress, setFeatureProgress] = useState<FeatureAnalysisProgressState | null>(null);

  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [activeLineNumber, setActiveLineNumber] = useState<number | null>(null);
  const [, setSourceFilesVersion] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [isDiscoveringMore, setIsDiscoveringMore] = useState(false);
  const [discoverNotice, setDiscoverNotice] = useState<string | null>(null);

  const [drillParents, setDrillParents] = useState<DrillParentSnapshot[]>([]);
  const [activeDive, setActiveDive] = useState<ActiveDiveState | null>(null);
  const [isDiving, setIsDiving] = useState(false);
  const [divingTargetName, setDivingTargetName] = useState<string | null>(null);
  const [diveProgress, setDiveProgress] = useState<FeatureAnalysisProgressState | null>(null);
  const [diveNotice, setDiveNotice] = useState<string | null>(null);
  const [diveError, setDiveError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlCacheRef = useRef<Record<string, string>>({});
  const playSessionRef = useRef(0);
  const narrationAbortRef = useRef<AbortController | null>(null);
  const diveAbortRef = useRef<AbortController | null>(null);
  const diveCacheRef = useRef<Record<string, FeatureWalkthrough>>({});
  const autoAdvanceRef = useRef(autoAdvance);
  autoAdvanceRef.current = autoAdvance;
  const prevProjectRef = useRef<{ bundle: LoadedProjectBundle; projectKey: string }>({
    bundle,
    projectKey: `${analysis.projectTitle}:${analysis.overviewStoryScript.slice(0, 64)}`,
  });
  const walkthroughCacheRef = useRef(walkthroughCache);
  walkthroughCacheRef.current = walkthroughCache;
  const bypassCacheFeatureRef = useRef<string | null>(null);

  const coverageSummary = useMemo(() => {
    const totalDomains = new Set<string>();
    for (const node of bundle.graph.nodes) {
      if (node.source_file) {
        totalDomains.add(extractDomainKey(node.source_file));
      }
    }
    const coveredDomains = new Set<string>();
    for (const f of analysis.features) {
      if (f.domain) {
        coveredDomains.add(f.domain);
      } else if (f.entryFile) {
        coveredDomains.add(extractDomainKey(f.entryFile));
      }
    }
    return {
      featureCount: analysis.features.length,
      coveredDomains: coveredDomains.size,
      totalDomains: Math.max(coveredDomains.size, totalDomains.size),
    };
  }, [bundle.graph.nodes, analysis.features]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const f of analysis.features) {
      if (f.category) set.add(f.category);
    }
    return ['all', ...Array.from(set)];
  }, [analysis.features]);

  const filteredFeatures = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return analysis.features.filter((f) => {
      const catMatch = selectedCategory === 'all' || f.category === selectedCategory;
      if (!catMatch) return false;
      if (!q) return true;
      return (
        f.title.toLowerCase().includes(q) ||
        f.summary.toLowerCase().includes(q) ||
        f.entryFile.toLowerCase().includes(q)
      );
    });
  }, [analysis.features, searchQuery, selectedCategory]);

  const activeFeature: ProjectFeature | null = useMemo(
    () => analysis.features.find((f) => f.id === selectedFeatureId) ?? null,
    [analysis.features, selectedFeatureId]
  );

  const walkthroughKeyPrefix = `${providerConfig.provider}:${providerConfig.baseUrl}:${providerConfig.model}`;
  const getWalkthroughCacheKey = (featureId: string) => `${walkthroughKeyPrefix}:${featureId}`;

  const rootWalkthrough: FeatureWalkthrough | null = selectedFeatureId
    ? walkthroughCache[getWalkthroughCacheKey(selectedFeatureId)] ?? null
    : null;

  const activeWalkthrough: FeatureWalkthrough | null = activeDive
    ? activeDive.walkthrough
    : rootWalkthrough;

  const activeStep = activeWalkthrough?.steps[activeStepIndex] ?? null;

  const drillStackKeys = useMemo<Set<string>>(() => {
    const stackKeys = new Set<string>();
    for (const parent of drillParents) {
      const clean = cleanSymbolName(parent.symbolName).toLowerCase();
      if (clean) {
        stackKeys.add(clean);
        if (parent.filePath) {
          stackKeys.add(`${normalizeLookupPath(parent.filePath)}::${clean}`);
        }
      }
    }
    if (activeDive) {
      const clean = cleanSymbolName(activeDive.symbolName).toLowerCase();
      if (clean) {
        stackKeys.add(clean);
        if (activeDive.filePath) {
          stackKeys.add(`${normalizeLookupPath(activeDive.filePath)}::${clean}`);
        }
      }
    }
    if (activeStep) {
      const currentClean = cleanSymbolName(activeStep.symbolName).toLowerCase();
      if (currentClean) {
        stackKeys.add(currentClean);
        if (activeStep.filePath) {
          stackKeys.add(`${normalizeLookupPath(activeStep.filePath)}::${currentClean}`);
        }
      }
    }
    return stackKeys;
  }, [drillParents, activeDive, activeStep]);

  const activeStepCallees = useMemo<CalleeTarget[]>(() => {
    if (!activeWalkthrough || !activeStep) return [];
    const displayed = resolveStepCodeDisplay(activeStep, bundle.sourceFiles);
    return extractCalleesFromStep({
      step: activeStep,
      subgraphNodes: activeWalkthrough.subgraphNodes ?? [],
      subgraphEdges: activeWalkthrough.subgraphEdges ?? [],
      displayedLines: displayed.lines,
      displayStartLine: displayed.startLine,
      stackKeys: drillStackKeys,
      maxResults: 8,
    });
  }, [activeWalkthrough, activeStep, drillStackKeys, bundle.sourceFiles]);

  const activeLineCallees = useMemo<Map<number, CalleeTarget[]>>(() => {
    if (!activeWalkthrough || !activeStep) return new Map();
    const displayed = resolveStepCodeDisplay(activeStep, bundle.sourceFiles);
    return extractLineCalleesMap({
      step: activeStep,
      subgraphNodes: activeWalkthrough.subgraphNodes ?? [],
      subgraphEdges: activeWalkthrough.subgraphEdges ?? [],
      displayedLines: displayed.lines,
      displayStartLine: displayed.startLine,
      stackKeys: drillStackKeys,
      maxPerLine: 4,
    });
  }, [activeWalkthrough, activeStep, drillStackKeys, bundle.sourceFiles]);

  // Cleanup audio URLs and pending dive requests on unmount
  useEffect(() => {
    const cacheSnapshot = audioUrlCacheRef.current;
    return () => {
      diveAbortRef.current?.abort();
      audioRef.current?.pause();
      for (const url of Object.values(cacheSnapshot)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Reset walkthrough playback ONLY when switching to a genuinely different project
  // (appending newly discovered features must never wipe cache or stop active walkthroughs)
  useEffect(() => {
    const nextProjectKey = `${analysis.projectTitle}:${analysis.overviewStoryScript.slice(0, 64)}`;
    if (
      prevProjectRef.current.bundle === bundle &&
      prevProjectRef.current.projectKey === nextProjectKey
    ) {
      return;
    }
    prevProjectRef.current = { bundle, projectKey: nextProjectKey };
    playSessionRef.current += 1;
    narrationAbortRef.current?.abort();
    narrationAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.ontimeupdate = null;
    }
    setIsPlaying(false);
    setIsLoadingAudio(false);
    diveAbortRef.current?.abort();
    diveAbortRef.current = null;
    diveCacheRef.current = {};
    setDrillParents([]);
    setActiveDive(null);
    setIsDiving(false);
    setDivingTargetName(null);
    setDiveProgress(null);
    setDiveNotice(null);
    setDiveError(null);
    setWalkthroughCache({});
    setFeatureError(null);
    setFeatureProgress(null);
    setSelectedFeatureId(analysis.features[0]?.id ?? null);
    setActiveStepIndex(0);
    setActiveLineNumber(null);
    setSearchQuery('');
    setSelectedCategory('all');
    setAudioError(null);
    setDiscoverNotice(null);
  }, [bundle, analysis]);

  // Fetch feature deep-dive once per unselected/uncached feature (with AbortController cleanup)
  useEffect(() => {
    if (!activeFeature) return;
    const cacheKey = `${providerConfig.provider}:${providerConfig.baseUrl}:${providerConfig.model}:${activeFeature.id}`;
    const wantsBypassMemoryCache = bypassCacheFeatureRef.current === activeFeature.id;
    const cached = walkthroughCacheRef.current[cacheKey];
    if (cached && !wantsBypassMemoryCache) {
      const firstLine =
        cached.steps[0]?.lineExplanations[0]?.lineNumber ?? cached.steps[0]?.startLine ?? null;
      setFeatureError(null);
      setFeatureProgress(null);
      setActiveStepIndex(0);
      setActiveLineNumber(firstLine);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();

    const loadWalkthrough = async () => {
      playSessionRef.current += 1;
      audioRef.current?.pause();
      setIsPlaying(false);
      setFeatureError(null);
      setAudioError(null);
      setLoadingFeatureId(activeFeature.id);
      const activeProviderLabel =
        providerConfig.provider === 'openai'
          ? 'OpenAI'
          : providerConfig.provider === 'anthropic'
            ? 'Anthropic'
            : 'Gemini';
      setFeatureProgress({
        ...INITIAL_FEATURE_PROGRESS,
        providerLabel: activeProviderLabel,
        model: providerConfig.model,
      });

      try {
        const persistedKey = bundle.cacheFingerprint
          ? buildWalkthroughCacheKey({
              fingerprint: bundle.cacheFingerprint,
              provider: providerConfig.provider,
              baseUrl: providerConfig.baseUrl,
              model: providerConfig.model,
              reasoningLevel,
              featureId: activeFeature.id,
            })
          : null;

        const shouldBypassCache = bypassCacheFeatureRef.current === activeFeature.id;
        if (shouldBypassCache) {
          bypassCacheFeatureRef.current = null;
        }

        if (persistedKey && !shouldBypassCache) {
          const persisted = await getCachedFeatureWalkthrough(persistedKey);
          if (persisted && !cancelled) {
            if (bundle.sourceFileHandles && bundle.sourceFileHandles.size > 0) {
              void collectFeatureSourceContextAsync(
                persisted.subgraphNodes,
                activeFeature,
                bundle.sourceFiles,
                bundle.sourceFileHandles,
                { maxFiles: 6, maxTotalChars: 24_000 }
              ).then(() => {
                if (!cancelled) setSourceFilesVersion((v) => v + 1);
              });
            }
            setWalkthroughCache((prev) => ({ ...prev, [cacheKey]: persisted }));
            setActiveStepIndex(0);
            const firstLine =
              persisted.steps[0]?.lineExplanations[0]?.lineNumber ??
              persisted.steps[0]?.startLine ??
              null;
            setActiveLineNumber(firstLine);
            setLoadingFeatureId(null);
            setFeatureProgress(null);
            return;
          }
        }

        const { nodes: subgraphNodes, edges: subgraphEdges } = extractFeatureSubgraph(
          bundle.graph,
          activeFeature
        );

        const sourceContext = await collectFeatureSourceContextAsync(
          subgraphNodes,
          activeFeature,
          bundle.sourceFiles,
          bundle.sourceFileHandles,
          { maxFiles: 6, maxTotalChars: 28_000 }
        );
        if (cancelled) return;

        const resolvedWalkthrough = await runFeatureJobRequest({
          payload: {
            projectName: bundle.graph.report.projectName || bundle.projectFolderName,
            feature: activeFeature,
            subgraphNodes,
            subgraphEdges,
            sourceFiles: sourceContext,
            reasoningLevel,
            providerConfig,
          },
          signal: controller.signal,
          onProgress: (partial) => {
            if (cancelled) return;
            setFeatureProgress((prev) => {
              const base = prev ?? INITIAL_FEATURE_PROGRESS;
              const nextPercent = Math.max(
                base.percent ?? 0,
                typeof partial.percent === 'number' ? partial.percent : 0
              );
              return {
                ...base,
                ...partial,
                percent: nextPercent,
                discoveredStepTitles: Array.isArray(partial.discoveredStepTitles)
                  ? partial.discoveredStepTitles
                  : base.discoveredStepTitles ?? [],
              };
            });
          },
        });

        if (!cancelled) {
          setWalkthroughCache((prev) => ({ ...prev, [cacheKey]: resolvedWalkthrough! }));
          if (bundle.cacheFingerprint) {
            const persistedKey = buildWalkthroughCacheKey({
              fingerprint: bundle.cacheFingerprint,
              provider: providerConfig.provider,
              baseUrl: providerConfig.baseUrl,
              model: providerConfig.model,
              reasoningLevel,
              featureId: activeFeature.id,
            });
            void setCachedFeatureWalkthrough(persistedKey, resolvedWalkthrough);
          }
          setActiveStepIndex(0);
          const firstLine =
            resolvedWalkthrough.steps[0]?.lineExplanations[0]?.lineNumber ??
            resolvedWalkthrough.steps[0]?.startLine ??
            null;
          setActiveLineNumber(firstLine);
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        if (!cancelled) {
          setFeatureError(err instanceof Error ? err.message : 'خطا در دریافت تحلیل قابلیت');
        }
      } finally {
        if (!cancelled) {
          setLoadingFeatureId(null);
          setFeatureProgress(null);
        }
      }
    };

    loadWalkthrough();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    activeFeature,
    bundle,
    reloadNonce,
    providerConfig.provider,
    providerConfig.baseUrl,
    providerConfig.model,
  ]);

  const stopAudio = () => {
    playSessionRef.current += 1;
    narrationAbortRef.current?.abort();
    narrationAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.ontimeupdate = null;
    }
    setIsPlaying(false);
    setIsLoadingAudio(false);
  };

  const playStepNarration = async (
    stepIdx: number,
    options?: {
      walkthroughOverride?: FeatureWalkthrough;
      startTime?: number;
      preserveLineNumber?: number | null;
    }
  ) => {
    const targetWalkthrough = options?.walkthroughOverride ?? activeWalkthrough;
    if (!targetWalkthrough) return;
    const step = targetWalkthrough.steps[stepIdx];
    if (!step) return;

    const mySession = ++playSessionRef.current;
    narrationAbortRef.current?.abort();
    narrationAbortRef.current = null;
    audioRef.current?.pause();
    setAudioError(null);
    setActiveStepIndex(stepIdx);
    const defaultLine =
      options?.preserveLineNumber !== undefined && options.preserveLineNumber !== null
        ? options.preserveLineNumber
        : (step.lineExplanations[0]?.lineNumber ?? step.startLine);
    setActiveLineNumber(defaultLine);

    const activeVoice = resolveVoiceForProvider(voice, providerConfig.provider);
    const cacheKey = `${providerConfig.provider}:${providerConfig.baseUrl}:${targetWalkthrough.featureId}:${stepIdx}:${activeVoice}:${hashNarration(step.narration ?? '')}`;
    let url = audioUrlCacheRef.current[cacheKey];

    if (!url) {
      setIsLoadingAudio(true);
      const controller = new AbortController();
      narrationAbortRef.current = controller;
      try {
        const res = await fetch('/api/narrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: step.narration,
            voice: activeVoice,
            providerConfig,
            geminiApiKey: providerConfig.provider === 'gemini' ? geminiApiKey : undefined,
            style: 'Patient, thorough senior Persian software architect explaining code logic deeply step by step — clear pacing, natural pauses between inputs, internal mechanics, challenges solved, failure risks, and outputs',
          }),
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'خطا در تولید صوت گام');
        }
        if (mySession !== playSessionRef.current) return;
        const binary = atob(data.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
        url = URL.createObjectURL(blob);
        audioUrlCacheRef.current[cacheKey] = url;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
        if (mySession === playSessionRef.current) {
          setAudioError(err instanceof Error ? err.message : 'خطا در پخش صدا');
          setIsLoadingAudio(false);
          setIsPlaying(false);
        }
        return;
      } finally {
        if (narrationAbortRef.current === controller) {
          narrationAbortRef.current = null;
        }
      }
      if (mySession !== playSessionRef.current) return;
      setIsLoadingAudio(false);
    }

    const audio = new Audio(url);
    audioRef.current = audio;

    // Synchronize highlighted code lines progressively with audio playback time
    audio.ontimeupdate = () => {
      if (mySession !== playSessionRef.current) return;
      const exps = step.lineExplanations;
      if (!exps || exps.length === 0 || !Number.isFinite(audio.duration) || audio.duration <= 0) {
        return;
      }
      const progress = Math.min(0.999, audio.currentTime / audio.duration);
      const expIdx = Math.floor(progress * exps.length);
      const targetLine = exps[expIdx]?.lineNumber;
      if (targetLine !== undefined) {
        setActiveLineNumber(targetLine);
      }
    };

    audio.onended = () => {
      if (mySession !== playSessionRef.current) return;
      if (autoAdvanceRef.current && stepIdx + 1 < targetWalkthrough.steps.length) {
        void playStepNarration(stepIdx + 1, { walkthroughOverride: targetWalkthrough });
      } else {
        setIsPlaying(false);
      }
    };

    const seekTarget = options?.startTime ?? 0;
    if (seekTarget > 0) {
      const applySeek = () => {
        if (mySession !== playSessionRef.current) return;
        const maxSeek =
          Number.isFinite(audio.duration) && audio.duration > 0.2
            ? Math.max(0, audio.duration - 0.15)
            : seekTarget;
        try {
          audio.currentTime = Math.min(seekTarget, maxSeek);
        } catch {
          // Ignore seek errors on unseekable media
        }
      };
      if (audio.readyState >= 1) {
        applySeek();
      } else {
        audio.addEventListener('loadedmetadata', applySeek, { once: true });
      }
    }

    try {
      setIsPlaying(true);
      await audio.play();
    } catch {
      if (mySession === playSessionRef.current) {
        setIsPlaying(false);
      }
    }
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      stopAudio();
    } else {
      playStepNarration(activeStepIndex);
    }
  };

  const handleSelectStep = (idx: number) => {
    if (!activeWalkthrough) return;
    const bounded = Math.max(0, Math.min(activeWalkthrough.steps.length - 1, idx));
    if (isPlaying) {
      playStepNarration(bounded);
    } else {
      stopAudio();
      setActiveStepIndex(bounded);
      const step = activeWalkthrough.steps[bounded];
      setActiveLineNumber(step?.lineExplanations[0]?.lineNumber ?? step?.startLine ?? null);
    }
  };

  const resetDrillState = () => {
    diveAbortRef.current?.abort();
    diveAbortRef.current = null;
    setDrillParents([]);
    setActiveDive(null);
    setIsDiving(false);
    setDivingTargetName(null);
    setDiveProgress(null);
    setDiveNotice(null);
    setDiveError(null);
  };

  const handleFeatureClick = (featureId: string) => {
    if (featureId === selectedFeatureId && !activeDive && drillParents.length === 0) return;
    stopAudio();
    resetDrillState();
    setSelectedFeatureId(featureId);
  };

  const handleCancelDive = () => {
    diveAbortRef.current?.abort();
    diveAbortRef.current = null;
    setIsDiving(false);
    setDivingTargetName(null);
    setDiveProgress(null);
  };

  const handleStepIntoFunction = async (callee: CalleeTarget, options?: { forceRefresh?: boolean }) => {
    if (!activeFeature || !activeWalkthrough || !activeStep) return;
    const forceRefresh = Boolean(options?.forceRefresh);
    if (!forceRefresh && (callee.alreadyOnStack || drillParents.length >= MAX_DRILL_DEPTH)) return;

    const savedAudioTime =
      audioRef.current && Number.isFinite(audioRef.current.currentTime)
        ? audioRef.current.currentTime
        : 0;
    const wasPlayingBeforeDive = isPlaying;

    setDiveNotice(null);
    setDiveError(null);
    diveAbortRef.current?.abort();
    const controller = new AbortController();
    diveAbortRef.current = controller;

    try {
      const body = await resolveCalleeDefinitionAsync({
        callee,
        callerFilePath: forceRefresh && activeDive?.callerFile ? activeDive.callerFile : activeStep.filePath,
        feature: activeFeature,
        subgraphNodes: activeWalkthrough.subgraphNodes ?? [],
        sourceFiles: bundle.sourceFiles,
        sourceFileHandles: bundle.sourceFileHandles,
        indexedFilePaths: bundle.indexedFilePaths,
        maxLines: 180,
      });

      if (controller.signal.aborted) return;

      if (!body) {
        setDiveNotice(
          `تعریف واقعی تابع «${callee.displayName}» در فایل‌های این پروژه پیدا نشد (احتمالاً متعلق به کتابخانه خارجی یا interface است).`
        );
        return;
      }

      stopAudio();
      setIsDiving(true);
      setDivingTargetName(callee.displayName);
      const activeProviderLabel =
        providerConfig.provider === 'openai'
          ? 'OpenAI'
          : providerConfig.provider === 'anthropic'
            ? 'Anthropic'
            : 'Gemini';
      setDiveProgress({
        ...INITIAL_FEATURE_PROGRESS,
        providerLabel: activeProviderLabel,
        model: providerConfig.model,
      });

      // Ensure code viewer re-reads newly loaded files from bundle.sourceFiles
      setSourceFilesVersion((v) => v + 1);

      const diveFeatureId = `fn-dive:${activeFeature.id}:${body.filePath}:${body.symbolName}`;
      const memCacheKey = `${providerConfig.provider}:${providerConfig.baseUrl}:${providerConfig.model}:${reasoningLevel}:${diveFeatureId}`;
      const persistedKey = bundle.cacheFingerprint
        ? buildWalkthroughCacheKey({
            fingerprint: bundle.cacheFingerprint,
            provider: providerConfig.provider,
            baseUrl: providerConfig.baseUrl,
            model: providerConfig.model,
            reasoningLevel,
            featureId: diveFeatureId,
          })
        : null;

      let resolvedDive: FeatureWalkthrough | null = null;
      if (!forceRefresh) {
        resolvedDive = diveCacheRef.current[memCacheKey] ?? null;
        if (!resolvedDive && persistedKey) {
          resolvedDive = await getCachedFeatureWalkthrough(persistedKey);
        }
      }

      if (controller.signal.aborted) return;

      if (!resolvedDive) {
        // Build focused subgraph containing target node, caller node, and nodes in the target file
        const nodeMap = new Map<string, GraphNode>();
        const targetNodeId = callee.nodeId || `dive:${body.filePath}:${body.symbolName}`;
        const existingTarget = callee.nodeId
          ? bundle.graph.nodes.find((n) => n.id === callee.nodeId)
          : undefined;
        nodeMap.set(
          targetNodeId,
          existingTarget ?? {
            id: targetNodeId,
            label: `${body.symbolName}()`,
            source_file: body.filePath,
            community: 0,
            file_type: 'code',
          }
        );

        const callerNode = (activeWalkthrough.subgraphNodes ?? []).find(
          (n) => n.id === activeStep.nodeId
        );
        if (callerNode) {
          nodeMap.set(callerNode.id, callerNode);
        }

        const normTargetFile = normalizeLookupPath(body.filePath);
        for (const n of bundle.graph.nodes) {
          if (nodeMap.size >= 18) break;
          if (n.source_file && normalizeLookupPath(n.source_file) === normTargetFile) {
            nodeMap.set(n.id, n);
          }
        }

        const diveNodes = Array.from(nodeMap.values());
        const diveNodeIds = new Set(diveNodes.map((n) => n.id));
        const diveEdges: GraphEdge[] = bundle.graph.edges
          .filter(
            (e) => e.label !== 'contains' && diveNodeIds.has(e.from) && diveNodeIds.has(e.to)
          )
          .slice(0, 30);

        const callStackPath = forceRefresh
          ? [
              activeFeature.title,
              ...drillParents.map((p) => p.label),
              callee.displayName,
            ]
          : [
              activeFeature.title,
              ...drillParents.map((p) => p.label),
              ...(activeDive ? [activeDive.label] : []),
              callee.displayName,
            ];

        const effectiveCallerSymbol = forceRefresh && activeDive?.callerSymbol ? activeDive.callerSymbol : activeStep.symbolName;
        const effectiveCallerFile = forceRefresh && activeDive?.callerFile ? activeDive.callerFile : activeStep.filePath;

        const serverResult = await runFeatureJobRequest({
          payload: {
            projectName: bundle.graph.report.projectName || bundle.projectFolderName,
            feature: {
              ...activeFeature,
              id: diveFeatureId,
              title: `درون تابع ${callee.displayName}`,
              summary: `تحلیل عمیق بدنه واقعی تابع ${body.symbolName} در ${body.filePath} (خطوط ${body.startLine} تا ${body.endLine})`,
              entryFile: body.filePath,
              involvedFiles: [body.filePath],
            },
            subgraphNodes: diveNodes,
            subgraphEdges: diveEdges,
            sourceFiles: { [body.filePath]: body.codeWithLineNumbers },
            reasoningLevel,
            providerConfig,
            diveContext: {
              symbolName: body.symbolName,
              filePath: body.filePath,
              startLine: body.startLine,
              endLine: body.endLine,
              callerSymbol: effectiveCallerSymbol,
              callerFile: effectiveCallerFile,
              callStackPath,
            },
          },
          signal: controller.signal,
          onProgress: (partial) => {
            if (controller.signal.aborted) return;
            setDiveProgress((prev) => {
              const base = prev ?? INITIAL_FEATURE_PROGRESS;
              const nextPercent = Math.max(
                base.percent ?? 0,
                typeof partial.percent === 'number' ? partial.percent : 0
              );
              return {
                ...base,
                ...partial,
                percent: nextPercent,
                discoveredStepTitles: Array.isArray(partial.discoveredStepTitles)
                  ? partial.discoveredStepTitles
                  : base.discoveredStepTitles ?? [],
              };
            });
          },
        });

        if (controller.signal.aborted) return;

        resolvedDive = {
          ...serverResult,
          featureId: diveFeatureId,
          subgraphNodes:
            Array.isArray(serverResult.subgraphNodes) && serverResult.subgraphNodes.length > 0
              ? serverResult.subgraphNodes
              : diveNodes,
          subgraphEdges: Array.isArray(serverResult.subgraphEdges)
            ? serverResult.subgraphEdges
            : diveEdges,
        };

        diveCacheRef.current[memCacheKey] = resolvedDive;
        if (persistedKey) {
          void setCachedFeatureWalkthrough(persistedKey, resolvedDive);
        }
      }

      if (controller.signal.aborted) return;

      if (!forceRefresh) {
        const currentParentLabel = activeDive
          ? activeDive.label
          : `${cleanSymbolName(activeStep.symbolName) || activeStep.symbolName}()`;
        setDrillParents((prev) => [
          ...prev,
          {
            walkthrough: activeWalkthrough,
            stepIndex: activeStepIndex,
            lineNumber: activeLineNumber,
            label: currentParentLabel,
            filePath: activeDive?.filePath ?? activeStep.filePath,
            symbolName: activeDive?.symbolName ?? activeStep.symbolName,
            startLine: activeDive?.startLine ?? activeStep.startLine,
            endLine: activeDive?.endLine ?? activeStep.endLine,
            cacheKey: activeDive?.cacheKey ?? getWalkthroughCacheKey(activeFeature.id),
            savedAudioTime,
            wasPlayingBeforeDive,
          },
        ]);
      }

      setActiveDive({
        label: callee.displayName,
        filePath: body.filePath,
        symbolName: body.symbolName,
        startLine: body.startLine,
        endLine: body.endLine,
        walkthrough: resolvedDive,
        cacheKey: memCacheKey,
        callee,
        callerSymbol: activeDive?.callerSymbol ?? activeStep.symbolName,
        callerFile: activeDive?.callerFile ?? activeStep.filePath,
        callerNodeId: activeDive?.callerNodeId ?? activeStep.nodeId,
      });
      setActiveStepIndex(0);
      const firstLine =
        resolvedDive.steps[0]?.lineExplanations[0]?.lineNumber ??
        resolvedDive.steps[0]?.startLine ??
        body.startLine;
      setActiveLineNumber(firstLine);

      // Automatically start generating and playing narration + animation for the inner function
      if (resolvedDive.steps.length > 0) {
        void playStepNarration(0, {
          walkthroughOverride: resolvedDive,
          preserveLineNumber: firstLine,
        });
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return;
      }
      setDiveError(
        err instanceof Error ? err.message : `خطا در تحلیل بدنه تابع «${callee.displayName}»`
      );
    } finally {
      if (diveAbortRef.current === controller) {
        diveAbortRef.current = null;
      }
      if (!controller.signal.aborted) {
        setIsDiving(false);
        setDivingTargetName(null);
        setDiveProgress(null);
      }
    }
  };

  const restoreParentSnapshot = (parent: DrillParentSnapshot, nextParents: DrillParentSnapshot[]) => {
    stopAudio();
    diveAbortRef.current?.abort();
    diveAbortRef.current = null;
    setIsDiving(false);
    setDivingTargetName(null);
    setDiveProgress(null);
    setDiveNotice(null);
    setDiveError(null);

    setDrillParents(nextParents);
    if (nextParents.length === 0) {
      setActiveDive(null);
    } else {
      setActiveDive({
        label: parent.label,
        filePath: parent.filePath,
        symbolName: parent.symbolName,
        startLine: parent.startLine,
        endLine: parent.endLine,
        walkthrough: parent.walkthrough,
        cacheKey: parent.cacheKey,
        callee: {
          id: `restore:${parent.filePath}:${parent.symbolName}`,
          name: cleanSymbolName(parent.symbolName) || parent.symbolName,
          displayName: parent.label,
          sourceFile: parent.filePath,
          source: 'graph',
        },
      });
    }
    setActiveStepIndex(parent.stepIndex);
    setActiveLineNumber(parent.lineNumber);

    // Resume narration seamlessly from the exact saved timestamp/step in the caller
    if (parent.wasPlayingBeforeDive || parent.savedAudioTime > 0) {
      void playStepNarration(parent.stepIndex, {
        walkthroughOverride: parent.walkthrough,
        startTime: parent.savedAudioTime,
        preserveLineNumber: parent.lineNumber,
      });
    }
  };

  const handleDrillBack = () => {
    if (drillParents.length === 0) return;
    restoreParentSnapshot(
      drillParents[drillParents.length - 1],
      drillParents.slice(0, -1)
    );
  };

  const handleJumpToDrillIndex = (targetIdx: number) => {
    if (targetIdx < 0) {
      if (drillParents.length === 0) return;
      restoreParentSnapshot(drillParents[0], []);
      return;
    }
    if (targetIdx >= drillParents.length) return;
    restoreParentSnapshot(drillParents[targetIdx], drillParents.slice(0, targetIdx));
  };

  const handleDiscoverMoreFeatures = async () => {
    if (isDiscoveringMore || !onAppendFeatures) return;
    setIsDiscoveringMore(true);
    setDiscoverNotice(null);
    try {
      const digest = buildProjectDigestForAI(
        bundle.graph,
        bundle.indexedFilePaths ?? Array.from(bundle.sourceFiles.keys()),
        reasoningLevel === 'low' ? 'medium' : 'high'
      );
      const payloadString = JSON.stringify({
        digest,
        existingFeatures: analysis.features.map((f) => ({
          title: f.title,
          entryFile: f.entryFile,
          involvedFiles: f.involvedFiles,
        })),
        reasoningLevel,
        providerConfig,
      });
      const encoded = await maybeCompressJsonPayload(payloadString);
      const res = await fetch('/api/discover-more-features', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(encoded.compressed ? { 'Content-Encoding': 'gzip' } : {}),
        },
        body: encoded.body as BodyInit,
      });
      const data = (await res.json().catch(() => ({}))) as {
        features?: ProjectFeature[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'خطا در جستجوی قابلیت‌های بیشتر');
      }
      const incoming = Array.isArray(data.features) ? data.features : [];
      const addedCount = onAppendFeatures(incoming);
      if (addedCount > 0) {
        setDiscoverNotice(`${addedCount} قابلیت جدید کشف و به فهرست اضافه شد.`);
      } else {
        setDiscoverNotice('قابلیت متمایز جدیدی در بخش‌های باقی‌مانده پیدا نشد.');
      }
    } catch (err) {
      setDiscoverNotice(err instanceof Error ? err.message : 'خطا در کشف قابلیت‌های بیشتر');
    } finally {
      setIsDiscoveringMore(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex flex-col lg:flex-row bg-slate-50 dark:bg-slate-950">
      {/* Sidebar: Feature List (fills full column height before scrolling on desktop) */}
      <aside className="w-full lg:w-[21rem] shrink-0 bg-white dark:bg-slate-900 border-b lg:border-b-0 lg:border-l border-slate-200 dark:border-slate-800 flex flex-col lg:relative lg:min-h-[calc(100vh-4rem)]">
        <div className="flex flex-col lg:absolute lg:inset-0">
        {/* Project brief & quick link to overview story */}
        <div className="shrink-0 p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <FolderCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span dir="ltr" className="font-mono truncate">
                  {bundle.projectFolderName}
                </span>
              </div>
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100 mt-1 truncate">
                {analysis.projectTitle}
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{coverageSummary.featureCount} قابلیت</span>
            <span aria-hidden="true">·</span>
            <span>{bundle.graph.nodes.length} گره</span>
            <span aria-hidden="true">·</span>
            <span>
              {bundle.hasSourceCode ? `${bundle.totalIndexedFiles} فایل کد` : 'پیش‌نمایش گراف'}
            </span>
          </div>
          {coverageSummary.totalDomains > 1 && (
            <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              پوشش ماژول‌ها: {coverageSummary.coveredDomains} از {coverageSummary.totalDomains} دامنه
            </div>
          )}

          <button
            type="button"
            onClick={onOpenOverviewStory}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-medium transition-colors cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>شنیدن داستان صوتی کلی اپلیکیشن</span>
          </button>
        </div>

        {/* Search & Category Filter */}
        <div className="shrink-0 p-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجوی قابلیت یا فایل..."
              aria-label="جستجوی قابلیت یا فایل"
              className="w-full pr-9 pl-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 focus:bg-white dark:focus:bg-slate-800 focus:border-sky-500 dark:focus:border-sky-400 focus:outline-none text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>

          {categories.length > 2 && (
            <div
              role="group"
              aria-label="فیلتر دسته‌بندی قابلیت‌ها"
              className="flex flex-nowrap items-center gap-1.5 w-full max-w-full overflow-x-auto overflow-y-hidden pb-2 min-w-0 thin-scrollbar-x"
            >
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    selectedCategory === cat
                      ? 'bg-sky-600 dark:bg-sky-500 text-white dark:text-slate-950'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {cat === 'all' ? 'همه' : cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Feature List */}
        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 max-h-72 lg:max-h-none">
          {filteredFeatures.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
              قابلیتی با این عبارت پیدا نشد.
            </div>
          ) : (
            filteredFeatures.map((feature, index) => {
              const isSelected = feature.id === selectedFeatureId;
              return (
                <button
                  key={feature.id}
                  type="button"
                  onClick={() => handleFeatureClick(feature.id)}
                  className={`w-full text-right p-4 transition-colors cursor-pointer block ${
                    isSelected
                      ? 'bg-sky-50/80 dark:bg-sky-950/50'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400 mb-1">
                    <span className="font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div className="flex items-center gap-1.5 min-w-0">
                      {feature.source === 'discovered' && (
                        <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
                          جدید
                        </span>
                      )}
                      <span className="truncate">{feature.category}</span>
                    </div>
                  </div>
                  <div
                    className={`text-sm font-semibold mb-1 ${
                      isSelected ? 'text-sky-950 dark:text-sky-200' : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {feature.title}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-6">
                    {feature.summary}
                  </p>
                  {(feature.domain || feature.entryFile) && (
                    <div
                      dir="ltr"
                      className="mt-1.5 text-xs font-mono text-slate-400 dark:text-slate-500 truncate text-left"
                    >
                      {feature.entryFile || feature.domain}
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* Discover More Features Footer */}
        {onAppendFeatures && (
          <div className="shrink-0 p-3 border-t border-slate-200 dark:border-slate-800 space-y-2 bg-slate-50/60 dark:bg-slate-900">
            <button
              type="button"
              onClick={handleDiscoverMoreFeatures}
              disabled={isDiscoveringMore}
              className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-sky-200 dark:border-sky-800 bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/50 dark:hover:bg-sky-900/60 text-sky-800 dark:text-sky-300 text-xs font-medium transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {isDiscoveringMore ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>
                {isDiscoveringMore ? 'در حال جستجوی قابلیت‌های بیشتر...' : 'کشف قابلیت‌های بیشتر'}
              </span>
            </button>
            {discoverNotice && (
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed text-center">
                {discoverNotice}
              </p>
            )}
          </div>
        )}
        </div>
      </aside>

      {/* Main Dual Stage */}
      <main className="flex-1 p-5 lg:p-6 flex flex-col gap-5 min-w-0">
        {!activeFeature ? (
          <div className="flex-1 flex items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center text-slate-500 dark:text-slate-400 text-sm">
            برای مشاهده انیمیشن مسیر درخواست و توضیح خط‌به‌خط کد، یک قابلیت را از فهرست انتخاب کنید.
          </div>
        ) : loadingFeatureId === activeFeature.id || isDiving ? (
          (() => {
            const prog = (isDiving ? diveProgress : featureProgress) ?? {
              ...INITIAL_FEATURE_PROGRESS,
              providerLabel:
                providerConfig.provider === 'openai'
                  ? 'OpenAI'
                  : providerConfig.provider === 'anthropic'
                    ? 'Anthropic'
                    : 'Gemini',
              model: providerConfig.model,
            };
            const providerDisplay = prog.providerLabel || 'مدل هوش مصنوعی';
            const milestones = [
              {
                id: 'connect',
                label: `ارسال سورس‌کد به ${providerDisplay}`,
                done: prog.phase !== 'connecting',
                active: prog.phase === 'connecting',
              },
              {
                id: 'think',
                label: `تحلیل مستقیم و ردیابی مسیر توسط ${providerDisplay}`,
                done: prog.phase === 'generating' || prog.phase === 'done' || prog.percent >= 100,
                active: prog.phase === 'thinking',
              },
              {
                id: 'steps',
                label:
                  prog.discoveredStepsCount > 0
                    ? `دریافت کدها و توضیحات (${prog.discoveredStepsCount} گام)`
                    : 'دریافت خروجی JSON و توضیحات خط‌به‌خط',
                done: prog.phase === 'done' || prog.percent >= 100,
                active: prog.phase === 'generating' && prog.percent < 100,
              },
              {
                id: 'audio',
                label: 'آماده‌سازی نمایش و همگام‌سازی گام‌ها',
                done: prog.phase === 'done' || prog.percent >= 100,
                active: false,
              },
            ];

            return (
              <div className="flex-1 flex items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-10">
                <section
                  aria-label="وضعیت زنده دریافت تحلیل قابلیت"
                  data-testid="feature-streaming-panel"
                  className="w-full max-w-2xl text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-5 sm:p-6 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700 dark:text-emerald-400">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                          <span>ارتباط مستقیم با {providerDisplay} فعال است</span>
                        </span>
                        {prog.model && (
                          <>
                            <span aria-hidden="true">·</span>
                            <code dir="ltr" className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                              {prog.model}
                            </code>
                          </>
                        )}
                      </div>
                      <p className="text-sm font-bold text-slate-900 dark:text-slate-100">
                        {isDiving && divingTargetName
                          ? `تحلیل عمیق بدنه داخلی تابع «${divingTargetName}»`
                          : `ردیابی مسیر کد برای «${activeFeature.title}»`}
                      </p>
                      <p
                        data-testid="feature-stage-label"
                        className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed"
                      >
                        {getFeatureAnalysisStageLabel(prog)}
                      </p>
                    </div>
                    <span
                      data-testid="feature-progress-percent"
                      className="text-base font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400 shrink-0"
                      dir="ltr"
                    >
                      {prog.percent}%
                    </span>
                  </div>

                  <div
                    role="progressbar"
                    aria-label="درصد پیشرفت تحلیل قابلیت"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={prog.percent}
                    className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
                  >
                    <div
                      className="w-full h-full rounded-full bg-emerald-600 dark:bg-emerald-500 origin-right transition-transform duration-500 ease-out"
                      style={{ transform: `scaleX(${Math.max(0.05, prog.percent / 100)})` }}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs pt-1">
                    {milestones.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center gap-2 text-slate-700 dark:text-slate-300"
                      >
                        {m.done ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : m.active ? (
                          <Loader2 className="w-4 h-4 text-sky-600 dark:text-sky-400 animate-spin shrink-0" />
                        ) : (
                          <Circle className="w-4 h-4 text-slate-300 dark:text-slate-700 shrink-0" />
                        )}
                        <span
                          className={
                            m.done || m.active
                              ? 'font-medium'
                              : 'text-slate-400 dark:text-slate-500'
                          }
                        >
                          {m.label}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div
                    data-testid="feature-telemetry-bar"
                    className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400"
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {prog.streamedChars > 0 ? (
                        <span>
                          داده دریافتی:{' '}
                          <strong
                            data-testid="feature-received-bytes"
                            dir="ltr"
                            className="font-mono tabular-nums text-slate-800 dark:text-slate-200"
                          >
                            {formatBytes(prog.streamedChars)}
                          </strong>
                        </span>
                      ) : prog.thinkingCount > 0 ? (
                        <span>
                          بسته‌های پیگیری اتصال:{' '}
                          <strong
                            data-testid="feature-thinking-count"
                            className="font-mono tabular-nums text-slate-800 dark:text-slate-200"
                          >
                            {prog.thinkingCount} پالس
                          </strong>
                        </span>
                      ) : (
                        <span>
                          وضعیت اتصال:{' '}
                          <strong className="font-medium text-slate-800 dark:text-slate-200">
                            {`در حال ارسال به ${providerDisplay}`}
                          </strong>
                        </span>
                      )}

                      <span aria-hidden="true">·</span>

                      <span>
                        سرعت دریافت:{' '}
                        <strong
                          data-testid="feature-receive-speed"
                          dir={prog.receiveSpeedBps > 0 ? 'ltr' : 'rtl'}
                          className={
                            prog.receiveSpeedBps > 0
                              ? 'font-mono tabular-nums text-slate-800 dark:text-slate-200'
                              : 'font-medium text-slate-800 dark:text-slate-200'
                          }
                        >
                          {prog.receiveSpeedBps > 0
                            ? formatTransferSpeed(prog.receiveSpeedBps)
                            : prog.phase === 'thinking'
                              ? 'منتظر پاسخ نهایی مدل...'
                              : 'در حال برقراری...'}
                        </strong>
                      </span>

                      {prog.elapsedSeconds > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>
                            زمان سپری‌شده:{' '}
                            <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                              {prog.elapsedSeconds >= 60
                                ? formatEta(prog.elapsedSeconds)
                                : `${prog.elapsedSeconds} ثانیه`}
                            </strong>
                          </span>
                        </>
                      )}
                    </div>

                    {prog.thoughtHint && (
                      <span
                        data-testid="feature-thought-hint"
                        className="truncate max-w-xs text-slate-600 dark:text-slate-300"
                      >
                        {prog.thoughtHint}
                      </span>
                    )}
                  </div>

                  {prog.discoveredStepTitles.length > 0 && (
                    <div
                      data-testid="feature-discovered-steps"
                      className="pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-1"
                    >
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                        گام‌های استخراج‌شده تا این لحظه:
                      </p>
                      <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                        {prog.discoveredStepTitles.join(' · ')}
                      </p>
                    </div>
                  )}

                  {isDiving && (
                    <div className="pt-2 flex justify-end">
                      <button
                        type="button"
                        onClick={handleCancelDive}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                        <span>انصراف و بازگشت</span>
                      </button>
                    </div>
                  )}
                </section>
              </div>
            );
          })()
        ) : featureError ? (
          <div className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-xl p-5 flex items-start justify-between gap-4 text-sm text-red-900 dark:text-red-200">
            <div className="flex items-start gap-3">
              <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">خطا در آماده‌سازی مسیر قابلیت</p>
                <p className="text-red-800 dark:text-red-300 leading-relaxed">{featureError}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                bypassCacheFeatureRef.current = activeFeature.id;
                setReloadNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-400 text-white dark:text-slate-950 text-xs font-medium shrink-0 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>تلاش مجدد</span>
            </button>
          </div>
        ) : activeWalkthrough ? (
          <>
            {/* Call-stack breadcrumb bar when inside a drilled function */}
            {activeDive && (
              <nav
                aria-label="مسیر فراخوانی توابع"
                data-testid="drill-breadcrumb"
                className="bg-sky-50/90 dark:bg-sky-950/50 border border-sky-200 dark:border-sky-800/70 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5 text-xs min-w-0">
                  <CornerDownLeft className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                  <button
                    type="button"
                    onClick={() => handleJumpToDrillIndex(-1)}
                    className="font-medium text-sky-800 dark:text-sky-300 hover:underline cursor-pointer"
                  >
                    مسیر اصلی قابلیت
                  </button>
                  {drillParents.map((parent, idx) => (
                    <React.Fragment key={`${parent.filePath}:${parent.symbolName}:${idx}`}>
                      <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <button
                        type="button"
                        onClick={() => handleJumpToDrillIndex(idx)}
                        className="font-mono text-sky-800 dark:text-sky-300 hover:underline cursor-pointer"
                        dir="ltr"
                      >
                        {parent.label}
                      </button>
                    </React.Fragment>
                  ))}
                  <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span
                    dir="ltr"
                    className="font-mono font-bold text-slate-900 dark:text-slate-100 bg-white/80 dark:bg-slate-900/70 px-2 py-0.5 rounded border border-sky-200 dark:border-sky-700"
                  >
                    {activeDive.label}
                  </span>
                  <span dir="ltr" className="text-[11px] font-mono text-slate-500 dark:text-slate-400 hidden sm:inline">
                    {activeDive.filePath}:{activeDive.startLine}-{activeDive.endLine}
                  </span>
                </div>
              </nav>
            )}

            {/* Non-blocking dive error banner (keeps caller walkthrough intact) */}
            {diveError && (
              <div
                role="alert"
                data-testid="dive-error-banner"
                className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-xl px-4 py-3 flex items-start justify-between gap-3 text-xs text-red-900 dark:text-red-200"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <AlertCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">{diveError}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setDiveError(null)}
                  aria-label="بستن خطا"
                  className="p-0.5 rounded hover:bg-red-200/60 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Vertical Flow Stage: Playback Controls -> Source Code -> Flow Diagram -> Feature Header */}
            <div className="flex flex-col gap-4 w-full min-w-0">
              <WalkthroughPlaybackBar
                activeStepIndex={activeStepIndex}
                totalSteps={activeWalkthrough.steps.length}
                isPlaying={isPlaying}
                isLoadingAudio={isLoadingAudio}
                autoAdvance={autoAdvance}
                voice={resolveVoiceForProvider(voice, providerConfig.provider)}
                provider={providerConfig.provider}
                audioError={audioError}
                onSelectStep={handleSelectStep}
                onTogglePlay={handleTogglePlay}
                onReplayStep={() => playStepNarration(activeStepIndex)}
                onToggleAutoAdvance={() => setAutoAdvance((v) => !v)}
                onChangeVoice={onChangeVoice}
              />

              <SynchronizedCodePanel
                walkthrough={activeWalkthrough}
                hasRealSourceCode={bundle.hasSourceCode}
                sourceFiles={bundle.sourceFiles}
                activeStepIndex={activeStepIndex}
                activeLineNumber={activeLineNumber}
                onSelectLine={(lineNum) => setActiveLineNumber(lineNum)}
                callees={activeStepCallees}
                lineCallees={activeLineCallees}
                onStepIntoFunction={(callee) => void handleStepIntoFunction(callee)}
                canGoBack={drillParents.length > 0}
                onGoBack={handleDrillBack}
                backLabel={drillParents[drillParents.length - 1]?.label}
                isDiving={isDiving}
                divingTargetName={divingTargetName}
                drillDepth={drillParents.length}
                maxDrillDepth={MAX_DRILL_DEPTH}
                diveNotice={diveNotice}
                onDismissDiveNotice={() => setDiveNotice(null)}
              />

              <AnimatedFlowGraph
                walkthrough={activeWalkthrough}
                activeStepIndex={activeStepIndex}
                isPlaying={isPlaying}
                isDark={isDark}
                onSelectStep={handleSelectStep}
              />

              {/* Feature Entry -> Outcome Header Bar */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-0.5">
                        <span>{activeDive ? 'تحلیل عمیق داخلی تابع' : activeFeature.category}</span>
                        <span aria-hidden="true">·</span>
                        <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300">
                          {activeDive ? activeDive.filePath : activeFeature.entryFile}
                        </code>
                      </div>
                      <h1 className="text-lg font-bold text-slate-900 dark:text-slate-50">
                        {activeWalkthrough.featureTitle}
                      </h1>
                    </div>

                    {(() => {
                      const assessment = assessWalkthroughPedagogy(activeWalkthrough);
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            if (activeDive) {
                              void handleStepIntoFunction(activeDive.callee, { forceRefresh: true });
                            } else {
                              bypassCacheFeatureRef.current = activeFeature.id;
                              setReloadNonce((n) => n + 1);
                            }
                          }}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium shrink-0 transition-colors cursor-pointer ${
                            assessment.needsDeeperRefresh
                              ? 'border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/60 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'
                          }`}
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>
                            {activeDive
                              ? 'بازتولید تحلیل این تابع'
                              : assessment.needsDeeperRefresh
                                ? 'بازتحلیل عمیق‌تر'
                                : 'بازتولید تحلیل'}
                          </span>
                        </button>
                      );
                    })()}
                  </div>

                  {/* Beginner-first Feature Goal & Everyday Analogy */}
                  {(activeWalkthrough.featureGoal || activeWalkthrough.analogy) && (
                    <div
                      data-testid="feature-pedagogy-banner"
                      className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs"
                    >
                      {activeWalkthrough.featureGoal && (
                        <div className="flex items-start gap-2 rounded-lg border border-sky-200/80 dark:border-sky-800/60 bg-sky-50/60 dark:bg-sky-950/35 px-3 py-2 text-slate-700 dark:text-slate-200 leading-relaxed">
                          <Target className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-semibold text-sky-900 dark:text-sky-200">
                              این قابلیت چه نیازی را حل می‌کند: 
                            </span>
                            <span>{activeWalkthrough.featureGoal}</span>
                          </div>
                        </div>
                      )}
                      {activeWalkthrough.analogy && (
                        <div className="flex items-start gap-2 rounded-lg border border-amber-200/80 dark:border-amber-800/50 bg-amber-50/55 dark:bg-amber-950/25 px-3 py-2 text-slate-700 dark:text-slate-200 leading-relaxed">
                          <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <span className="font-semibold text-amber-900 dark:text-amber-200">
                              تشبیه ساده: 
                            </span>
                            <span>{activeWalkthrough.analogy}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Stepper Buttons with beginner-friendly Persian step titles */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeWalkthrough.steps.map((s, idx) => {
                      const isCurrent = idx === activeStepIndex;
                      const isDone = idx < activeStepIndex;
                      const stepLabel = s.title?.trim() || s.symbolName;
                      return (
                        <button
                          key={idx}
                          type="button"
                          title={s.symbolName}
                          onClick={() => handleSelectStep(idx)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 max-w-[220px] truncate transition-colors cursor-pointer border ${
                            isCurrent
                              ? 'bg-sky-600 dark:bg-sky-500 border-sky-600 dark:border-sky-500 text-white dark:text-slate-950'
                              : isDone
                                ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                          }`}
                        >
                          <span className="font-mono tabular-nums ml-1">{idx + 1}.</span>
                          {stepLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Explicit Entry & Completion Summary Strip */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                    <ArrowDownLeft className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">ورود درخواست: </span>
                      <span>{activeWalkthrough.entryPointSummary}</span>
                    </div>
                  </div>
                  <div className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">پایان و نتیجه: </span>
                      <span>{activeWalkthrough.completionSummary}</span>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
};
