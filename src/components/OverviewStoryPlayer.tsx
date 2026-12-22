import React, { useEffect, useRef, useState } from 'react';
import { Volume2, Play, Pause, RotateCcw, Download, Loader2 } from 'lucide-react';
import type { LoadedProjectBundle, ProjectAnalysisResponse, VoiceOption } from '../types/graphify';
import type { AiProviderConfig } from '../utils/aiProviderSettings';
import { getVoiceChoicesForProvider, resolveVoiceForProvider } from '../utils/voiceOptions';
import { ArchitectureLayerMap } from './ArchitectureLayerMap';

interface OverviewStoryPlayerProps {
  bundle: LoadedProjectBundle;
  analysis: ProjectAnalysisResponse;
  voice: VoiceOption;
  providerConfig: AiProviderConfig;
  geminiApiKey?: string;
  onChangeVoice: (voice: VoiceOption) => void;
  onGoToFeatures: () => void;
}

export const OverviewStoryPlayer: React.FC<OverviewStoryPlayerProps> = ({
  bundle,
  analysis,
  voice,
  providerConfig,
  geminiApiKey,
  onChangeVoice,
  onGoToFeatures,
}) => {
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [generatedAudioKey, setGeneratedAudioKey] = useState<string | null>(null);
  const [audioMimeType, setAudioMimeType] = useState<string>('audio/wav');
  const [isGeneratingAudio, setIsGeneratingAudio] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [audioError, setAudioError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playbackRateRef = useRef(playbackRate);
  playbackRateRef.current = playbackRate;
  const autoplayTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generateAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (autoplayTimeoutRef.current) {
        clearTimeout(autoplayTimeoutRef.current);
        autoplayTimeoutRef.current = null;
      }
      generateAbortRef.current?.abort();
      generateAbortRef.current = null;
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
      }
    };
  }, []);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, audioUrl]);

  const safePlay = async (audio: HTMLAudioElement) => {
    try {
      await audio.play();
      if (isMountedRef.current) setAudioError(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (isMountedRef.current) {
        setAudioError(err instanceof Error ? err.message : 'خطا در پخش فایل صوتی');
      }
    }
  };

  const activeVoice = resolveVoiceForProvider(voice, providerConfig.provider);
  const voiceChoices = getVoiceChoicesForProvider(providerConfig.provider);
  const providerLabel =
    providerConfig.provider === 'openai'
      ? 'OpenAI'
      : providerConfig.provider === 'anthropic'
        ? 'Anthropic'
        : 'Gemini';
  const currentAudioKey = `${providerConfig.provider}:${providerConfig.baseUrl}:${activeVoice}:${analysis.overviewStoryScript.length}:${analysis.overviewStoryScript.slice(0, 48)}`;
  const hasMatchingAudio = Boolean(audioUrl && generatedAudioKey === currentAudioKey);

  const generateAndPlayAudio = async () => {
    if (hasMatchingAudio && audioRef.current) {
      if (isPlaying) {
        audioRef.current.pause();
      } else {
        await safePlay(audioRef.current);
      }
      return;
    }

    generateAbortRef.current?.abort();
    const controller = new AbortController();
    generateAbortRef.current = controller;

    setIsGeneratingAudio(true);
    setAudioError(null);
    try {
      const res = await fetch('/api/narrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          text: analysis.overviewStoryScript,
          voice: activeVoice,
          providerConfig,
          geminiApiKey: providerConfig.provider === 'gemini' ? geminiApiKey : undefined,
          style: 'Warm, clear Persian technical documentary narrator explaining a software product',
        }),
      });
      const data = await res.json();
      if (!isMountedRef.current || controller.signal.aborted) return;
      if (!res.ok) {
        throw new Error(data.error || `خطا در تولید فایل صوتی داستان با ${providerLabel}`);
      }

      const binary = atob(data.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const nextMimeType = typeof data.mimeType === 'string' && data.mimeType ? data.mimeType : 'audio/wav';
      const blob = new Blob([bytes], { type: nextMimeType });
      const nextUrl = URL.createObjectURL(blob);

      if (audioUrl) URL.revokeObjectURL(audioUrl);
      setAudioUrl(nextUrl);
      setAudioMimeType(nextMimeType);
      setGeneratedAudioKey(currentAudioKey);

      if (autoplayTimeoutRef.current) {
        clearTimeout(autoplayTimeoutRef.current);
      }
      autoplayTimeoutRef.current = setTimeout(() => {
        autoplayTimeoutRef.current = null;
        if (!isMountedRef.current || !audioRef.current) return;
        audioRef.current.playbackRate = playbackRateRef.current;
        void safePlay(audioRef.current);
      }, 60);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (isMountedRef.current) {
        setAudioError(err instanceof Error ? err.message : 'خطا در تولید صدا');
      }
    } finally {
      if (generateAbortRef.current === controller) {
        generateAbortRef.current = null;
        if (isMountedRef.current) {
          setIsGeneratingAudio(false);
        }
      }
    }
  };

  const handleRestart = () => {
    if (!audioRef.current) return;
    audioRef.current.currentTime = 0;
    void safePlay(audioRef.current);
  };

  const formatSeconds = (sec: number) => {
    if (!Number.isFinite(sec) || sec <= 0) return '00:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <main className="max-w-5xl mx-auto px-6 py-10 space-y-8">
      {/* Header & unboxed metadata */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>داستان کلی اپلیکیشن</span>
            <span aria-hidden="true">·</span>
            <span dir="ltr" className="font-mono text-slate-700 dark:text-slate-200">{bundle.projectFolderName}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{bundle.graph.nodes.length} گره</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{bundle.graph.edges.length} یال</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {bundle.hasSourceCode ? `${bundle.totalIndexedFiles} فایل کد واقعی` : 'حالت پیش‌نمایش گراف'}
            </span>
          </div>
          <h1 className="text-2xl md:text-3xl font-bold text-slate-900 dark:text-slate-50">
            {analysis.projectTitle}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300 max-w-3xl leading-relaxed">
            {analysis.appSummary}
          </p>
        </div>

        <button
          type="button"
          onClick={onGoToFeatures}
          className="px-4 py-2.5 rounded-lg bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          مشاهده قابلیت‌ها و مسیر کد
        </button>
      </div>

      {/* Audio player surface */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={isGeneratingAudio}
              onClick={generateAndPlayAudio}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              {isGeneratingAudio ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>در حال ساخت صدای داستان با {providerLabel}...</span>
                </>
              ) : isPlaying ? (
                <>
                  <Pause className="w-4 h-4" />
                  <span>توقف روایت</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  <span>{hasMatchingAudio ? 'ادامه پخش داستان صوتی' : 'شنیدن داستان صوتی پروژه'}</span>
                </>
              )}
            </button>

            {audioUrl && (
              <button
                type="button"
                onClick={handleRestart}
                title="پخش از ابتدا"
                aria-label="پخش از ابتدا"
                className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
              <span>گوینده:</span>
              <select
                value={activeVoice}
                onChange={(e) => onChangeVoice(e.target.value as VoiceOption)}
                className="border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-medium"
              >
                {voiceChoices.map((choice) => (
                  <option key={choice.id} value={choice.id}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              {[0.9, 1, 1.15].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => setPlaybackRate(rate)}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono tabular-nums transition-colors cursor-pointer ${
                    playbackRate === rate
                      ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>

            {audioUrl && (
              <a
                href={audioUrl}
                download={`${bundle.projectFolderName}-story.${audioMimeType.includes('mpeg') ? 'mp3' : 'wav'}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{audioMimeType.includes('mpeg') ? 'دانلود MP3' : 'دانلود WAV'}</span>
              </a>
            )}
          </div>
        </div>

        {/* Audio progress */}
        {audioUrl && (
          <div className="space-y-2">
            <audio
              ref={audioRef}
              src={audioUrl}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onEnded={() => setIsPlaying(false)}
              onTimeUpdate={() => setCurrentTime(audioRef.current?.currentTime || 0)}
              onLoadedMetadata={() => {
                if (audioRef.current) {
                  audioRef.current.playbackRate = playbackRateRef.current;
                  setDuration(audioRef.current.duration || 0);
                }
              }}
              className="hidden"
            />
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {formatSeconds(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 100}
                value={currentTime}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (audioRef.current) {
                    audioRef.current.currentTime = val;
                    setCurrentTime(val);
                  }
                }}
                aria-label="موقعیت پخش داستان صوتی"
                className="flex-1 accent-sky-600 dark:accent-sky-400 cursor-pointer"
              />
              <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                {formatSeconds(duration)}
              </span>
            </div>
          </div>
        )}

        {audioError && (
          <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-lg px-3 py-2">
            {audioError}
          </p>
        )}

        {/* Full story transcript */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            <Volume2 className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <span>متن کامل داستان صوتی</span>
          </div>
          <p className="text-base text-slate-800 dark:text-slate-200 leading-8 whitespace-pre-line">
            {analysis.overviewStoryScript}
          </p>
        </div>
      </section>

      {/* Big-Picture Architecture Layer Map */}
      <ArchitectureLayerMap graph={bundle.graph} />

      {/* Narrative Chapters */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">فصل‌های معماری برنامه</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {analysis.overviewChapters.map((chapter, idx) => (
            <div
              key={idx}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2"
            >
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                <span className="font-mono tabular-nums text-sky-700 dark:text-sky-400 ml-2">
                  {String(idx + 1).padStart(2, '0')}.
                </span>
                {chapter.title}
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{chapter.summary}</p>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
};
