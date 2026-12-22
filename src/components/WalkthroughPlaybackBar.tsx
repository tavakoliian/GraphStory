import React from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Loader2,
} from 'lucide-react';
import type { VoiceOption } from '../types/graphify';
import type { AiProviderId } from '../utils/aiProviderSettings';
import { getVoiceChoicesForProvider } from '../utils/voiceOptions';

interface WalkthroughPlaybackBarProps {
  activeStepIndex: number;
  totalSteps: number;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  autoAdvance: boolean;
  voice: VoiceOption;
  provider: AiProviderId;
  audioError: string | null;
  onSelectStep: (idx: number) => void;
  onTogglePlay: () => void;
  onReplayStep: () => void;
  onToggleAutoAdvance: () => void;
  onChangeVoice: (voice: VoiceOption) => void;
}

export const WalkthroughPlaybackBar: React.FC<WalkthroughPlaybackBarProps> = ({
  activeStepIndex,
  totalSteps,
  isPlaying,
  isLoadingAudio,
  autoAdvance,
  voice,
  provider,
  audioError,
  onSelectStep,
  onTogglePlay,
  onReplayStep,
  onToggleAutoAdvance,
  onChangeVoice,
}) => {
  return (
    <div
      data-testid="walkthrough-playback-bar"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 flex flex-col items-center justify-center gap-2"
    >
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 w-full">
        {/* Primary Animation & Transport Controls */}
        <div className="flex items-center justify-center gap-2">
          <button
            type="button"
            disabled={isLoadingAudio}
            onClick={onTogglePlay}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            {isLoadingAudio ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>در حال تولید صدا...</span>
              </>
            ) : isPlaying ? (
              <>
                <Pause className="w-3.5 h-3.5" />
                <span>توقف</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>پخش با انیمیشن</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={activeStepIndex === 0}
            onClick={() => onSelectStep(activeStepIndex - 1)}
            title="گام قبلی"
            aria-label="گام قبلی"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            disabled={activeStepIndex >= totalSteps - 1}
            onClick={() => onSelectStep(activeStepIndex + 1)}
            title="گام بعدی"
            aria-label="گام بعدی"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onReplayStep}
            title="تکرار همین گام"
            aria-label="تکرار همین گام"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        <span
          aria-hidden="true"
          className="hidden sm:block h-5 w-px bg-slate-200 dark:bg-slate-700"
        />

        {/* Auto-advance & Voice Selector */}
        <div className="flex flex-wrap items-center justify-center gap-3 text-xs">
          <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={autoAdvance}
              onChange={onToggleAutoAdvance}
              className="accent-sky-600 dark:accent-sky-400 rounded"
            />
            <span>ادامه خودکار مسیر</span>
          </label>

          <select
            value={voice}
            onChange={(e) => onChangeVoice(e.target.value as VoiceOption)}
            aria-label="انتخاب صدای گوینده"
            className="border border-slate-200 dark:border-slate-700 rounded-md px-2.5 py-1.5 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs cursor-pointer"
          >
            {getVoiceChoicesForProvider(provider).map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.shortLabel}
              </option>
            ))}
          </select>
        </div>
      </div>

      {audioError && (
        <p className="w-full text-center text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-md px-2.5 py-1.5">
          {audioError}
        </p>
      )}
    </div>
  );
};
