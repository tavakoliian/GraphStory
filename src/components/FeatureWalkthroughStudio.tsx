import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Loader2,
  AlertCircle,
  Volume2,
  ArrowDownLeft,
  CheckCircle2,
  FolderCheck,
  RotateCcw,
} from 'lucide-react';
import type {
  FeatureWalkthrough,
  LoadedProjectBundle,
  ProjectAnalysisResponse,
  ProjectFeature,
  VoiceOption,
} from '../types/graphify';
import { extractFeatureSubgraph } from '../utils/graphifyParser';
import { collectFeatureSourceContext } from '../utils/projectFolderReader';
import type { AiProviderConfig } from '../utils/aiProviderSettings';
import type { ReasoningLevel } from '../utils/reasoningPlans';
import { AnimatedFlowGraph } from './AnimatedFlowGraph';
import { SynchronizedCodePanel } from './SynchronizedCodePanel';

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
  const [featureProgress, setFeatureProgress] = useState<{
    phase: string;
    elapsedSeconds: number;
    statusHint?: string;
    discoveredStepsCount: number;
    streamedChars: number;
  } | null>(null);

  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [activeLineNumber, setActiveLineNumber] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [audioError, setAudioError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlCacheRef = useRef<Record<string, string>>({});
  const playSessionRef = useRef(0);
  const prevProjectRef = useRef<{ bundle: LoadedProjectBundle; analysis: ProjectAnalysisResponse }>({
    bundle,
    analysis,
  });
  const walkthroughCacheRef = useRef(walkthroughCache);
  walkthroughCacheRef.current = walkthroughCache;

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

  const activeWalkthrough: FeatureWalkthrough | null = selectedFeatureId
    ? walkthroughCache[selectedFeatureId] ?? null
    : null;

  // Cleanup audio URLs on unmount
  useEffect(() => {
    const cacheSnapshot = audioUrlCacheRef.current;
    return () => {
      audioRef.current?.pause();
      for (const url of Object.values(cacheSnapshot)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Reset walkthrough playback ONLY when switching to a different project bundle/analysis
  useEffect(() => {
    if (
      prevProjectRef.current.bundle === bundle &&
      prevProjectRef.current.analysis === analysis
    ) {
      return;
    }
    prevProjectRef.current = { bundle, analysis };
    playSessionRef.current += 1;
    audioRef.current?.pause();
    setIsPlaying(false);
    setWalkthroughCache({});
    setFeatureError(null);
    setFeatureProgress(null);
    setSelectedFeatureId(analysis.features[0]?.id ?? null);
    setActiveStepIndex(0);
    setActiveLineNumber(null);
  }, [bundle, analysis]);

  // Fetch feature deep-dive once per unselected/uncached feature (with AbortController cleanup)
  useEffect(() => {
    if (!activeFeature) return;
    const cached = walkthroughCacheRef.current[activeFeature.id];
    if (cached) {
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
      setFeatureProgress({
        phase: 'connecting',
        elapsedSeconds: 0,
        discoveredStepsCount: 0,
        streamedChars: 0,
      });

      try {
        const { nodes: subgraphNodes, edges: subgraphEdges } = extractFeatureSubgraph(
          bundle.graph,
          activeFeature
        );

        const sourceContext = collectFeatureSourceContext(
          subgraphNodes,
          activeFeature,
          bundle.sourceFiles
        );

        const res = await fetch('/api/analyze-feature', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/x-ndjson, application/json',
          },
          body: JSON.stringify({
            projectName: bundle.graph.report.projectName || bundle.projectFolderName,
            feature: activeFeature,
            subgraphNodes,
            subgraphEdges,
            sourceFiles: sourceContext,
            reasoningLevel,
            providerConfig,
          }),
          signal: controller.signal,
        });

        const contentType = res.headers.get('content-type') || '';
        let resolvedWalkthrough: FeatureWalkthrough | null = null;

        if (contentType.includes('application/x-ndjson') && res.body) {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let streamErrMsg: string | null = null;

          const processLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            let evt: {
              type?: string;
              progress?: {
                phase: string;
                elapsedSeconds: number;
                statusHint?: string;
                discoveredStepsCount: number;
                streamedChars: number;
              };
              data?: FeatureWalkthrough;
              error?: string;
            };
            try {
              evt = JSON.parse(trimmed);
            } catch {
              return;
            }
            if (evt.type === 'progress' && evt.progress && !cancelled) {
              setFeatureProgress(evt.progress);
            } else if (evt.type === 'result' && evt.data) {
              resolvedWalkthrough = evt.data;
            } else if (evt.type === 'error') {
              streamErrMsg = evt.error || 'خطا در تحلیل مسیر قابلیت';
            }
          };

          while (!cancelled) {
            const { done, value } = await reader.read();
            if (done) {
              buffer += decoder.decode();
              break;
            }
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) {
              processLine(line);
            }
          }

          if (!cancelled && buffer.trim()) {
            for (const line of buffer.split('\n')) {
              processLine(line);
            }
          }

          if (streamErrMsg) {
            throw new Error(streamErrMsg);
          }
        } else {
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'خطا در تحلیل مسیر قابلیت');
          }
          resolvedWalkthrough = data as FeatureWalkthrough;
        }

        if (!resolvedWalkthrough) {
          throw new Error('پاسخ کاملی برای مسیر این قابلیت دریافت نشد.');
        }

        if (!cancelled) {
          setWalkthroughCache((prev) => ({ ...prev, [activeFeature.id]: resolvedWalkthrough! }));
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
  }, [activeFeature, bundle, reloadNonce]);

  const stopAudio = () => {
    playSessionRef.current += 1;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.ontimeupdate = null;
    }
    setIsPlaying(false);
    setIsLoadingAudio(false);
  };

  const playStepNarration = async (stepIdx: number) => {
    if (!activeWalkthrough) return;
    const step = activeWalkthrough.steps[stepIdx];
    if (!step) return;

    const mySession = ++playSessionRef.current;
    audioRef.current?.pause();
    setAudioError(null);
    setActiveStepIndex(stepIdx);
    const defaultLine = step.lineExplanations[0]?.lineNumber ?? step.startLine;
    setActiveLineNumber(defaultLine);

    const cacheKey = `${activeWalkthrough.featureId}:${stepIdx}:${voice}`;
    let url = audioUrlCacheRef.current[cacheKey];

    if (!url) {
      setIsLoadingAudio(true);
      try {
        const res = await fetch('/api/narrate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: step.narration,
            voice,
            geminiApiKey,
            style: 'Clear, engaging Persian software walkthrough narrator explaining code step by step',
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'خطا در تولید صوت گام');
        }
        const binary = atob(data.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: data.mimeType || 'audio/wav' });
        url = URL.createObjectURL(blob);
        audioUrlCacheRef.current[cacheKey] = url;
      } catch (err) {
        if (mySession === playSessionRef.current) {
          setAudioError(err instanceof Error ? err.message : 'خطا در پخش صدا');
          setIsLoadingAudio(false);
          setIsPlaying(false);
        }
        return;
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
      if (autoAdvance && stepIdx + 1 < activeWalkthrough.steps.length) {
        playStepNarration(stepIdx + 1);
      } else {
        setIsPlaying(false);
      }
    };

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
      setActiveStepIndex(bounded);
      const step = activeWalkthrough.steps[bounded];
      setActiveLineNumber(step?.lineExplanations[0]?.lineNumber ?? step?.startLine ?? null);
    }
  };

  const handleFeatureClick = (featureId: string) => {
    if (featureId === selectedFeatureId) return;
    stopAudio();
    setSelectedFeatureId(featureId);
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] flex flex-col lg:flex-row bg-slate-50 dark:bg-slate-950">
      {/* Sidebar: Feature List */}
      <aside className="w-full lg:w-80 shrink-0 bg-white dark:bg-slate-900 border-b lg:border-b-0 lg:border-l border-slate-200 dark:border-slate-800 flex flex-col">
        {/* Project brief & quick link to overview story */}
        <div className="p-4 border-b border-slate-200 dark:border-slate-800 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                <FolderCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span dir="ltr" className="font-mono truncate">
                  {bundle.projectFolderName}
                </span>
              </div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100 mt-1 truncate">
                {analysis.projectTitle}
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{bundle.graph.nodes.length} گره</span>
            <span aria-hidden="true">·</span>
            <span>{bundle.graph.edges.length} یال</span>
            <span aria-hidden="true">·</span>
            <span>
              {bundle.hasSourceCode ? `${bundle.totalIndexedFiles} فایل کد` : 'پیش‌نمایش گراف'}
            </span>
          </div>

          <button
            type="button"
            onClick={onOpenOverviewStory}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-medium transition-colors cursor-pointer"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>شنیدن داستان صوتی کلی اپلیکیشن</span>
          </button>
        </div>

        {/* Search & Category Filter */}
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2.5">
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
            <div className="flex items-center gap-1 overflow-x-auto pb-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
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
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 max-h-72 lg:max-h-[calc(100vh-17rem)]">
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
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    <span className="font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="truncate">{feature.category}</span>
                  </div>
                  <div
                    className={`text-sm font-semibold mb-1 ${
                      isSelected ? 'text-sky-950 dark:text-sky-200' : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {feature.title}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2 leading-relaxed">
                    {feature.summary}
                  </p>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Dual Stage */}
      <main className="flex-1 p-5 lg:p-6 flex flex-col gap-5 min-w-0">
        {!activeFeature ? (
          <div className="flex-1 flex items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center text-slate-500 dark:text-slate-400 text-sm">
            برای مشاهده انیمیشن مسیر درخواست و توضیح خط‌به‌خط کد، یک قابلیت را از فهرست انتخاب کنید.
          </div>
        ) : loadingFeatureId === activeFeature.id ? (
          <div className="flex-1 flex flex-col items-center justify-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-4">
            <Loader2 className="w-8 h-8 text-sky-600 dark:text-sky-400 animate-spin" />
            <div className="space-y-1.5 max-w-md">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                در حال ردیابی مسیر کد برای «{activeFeature.title}»
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {featureProgress?.statusHint ||
                  (featureProgress?.discoveredStepsCount
                    ? `در حال نگارش گام ${featureProgress.discoveredStepsCount} و توضیحات خط‌به‌خط...`
                    : featureProgress?.phase === 'thinking'
                      ? 'مدل در حال بررسی مسیر اجرا و چرایی هر گام است...'
                      : 'استخراج زیرگراف Graphify، خواندن خطوط واقعی کد و آماده‌سازی روایت گام‌به‌گام...')}
              </p>
              {featureProgress && (
                <div className="pt-1 flex items-center justify-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  <span>{featureProgress.elapsedSeconds} ثانیه گذشته</span>
                  {featureProgress.discoveredStepsCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-sky-700 dark:text-sky-400 font-medium">
                        {featureProgress.discoveredStepsCount} گام استخراج شده
                      </span>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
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
              onClick={() => setReloadNonce((n) => n + 1)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-400 text-white dark:text-slate-950 text-xs font-medium shrink-0 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>تلاش مجدد</span>
            </button>
          </div>
        ) : activeWalkthrough ? (
          <>
            {/* Feature Entry -> Outcome Header Bar */}
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mb-0.5">
                      <span>{activeFeature.category}</span>
                      <span aria-hidden="true">·</span>
                      <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300">
                        {activeFeature.entryFile}
                      </code>
                    </div>
                    <h1 className="text-lg font-bold text-slate-900 dark:text-slate-50">
                      {activeWalkthrough.featureTitle}
                    </h1>
                  </div>
                </div>

                {/* Stepper Buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeWalkthrough.steps.map((s, idx) => {
                    const isCurrent = idx === activeStepIndex;
                    const isDone = idx < activeStepIndex;
                    return (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => handleSelectStep(idx)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer border ${
                          isCurrent
                            ? 'bg-sky-600 dark:bg-sky-500 border-sky-600 dark:border-sky-500 text-white dark:text-slate-950'
                            : isDone
                              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700'
                        }`}
                      >
                        <span className="font-mono tabular-nums ml-1">{idx + 1}.</span>
                        {s.symbolName}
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

            {/* Dual Stage: Animated Graph + Synchronized Code & Line-by-Line Explanation */}
            <div className="flex-1 grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
              <div className="xl:col-span-7 min-h-[460px] xl:h-[min(640px,calc(100vh-11rem))] xl:sticky xl:top-20">
                <AnimatedFlowGraph
                  walkthrough={activeWalkthrough}
                  activeStepIndex={activeStepIndex}
                  isPlaying={isPlaying}
                  isDark={isDark}
                  onSelectStep={handleSelectStep}
                />
              </div>

              <div className="xl:col-span-5 min-h-[460px]">
                <SynchronizedCodePanel
                  walkthrough={activeWalkthrough}
                  hasRealSourceCode={bundle.hasSourceCode}
                  activeStepIndex={activeStepIndex}
                  activeLineNumber={activeLineNumber}
                  isPlaying={isPlaying}
                  isLoadingAudio={isLoadingAudio}
                  autoAdvance={autoAdvance}
                  voice={voice}
                  audioError={audioError}
                  onSelectStep={handleSelectStep}
                  onSelectLine={(lineNum) => setActiveLineNumber(lineNum)}
                  onTogglePlay={handleTogglePlay}
                  onReplayStep={() => playStepNarration(activeStepIndex)}
                  onToggleAutoAdvance={() => setAutoAdvance((v) => !v)}
                  onChangeVoice={onChangeVoice}
                />
              </div>
            </div>
          </>
        ) : null}
      </main>
    </div>
  );
};
