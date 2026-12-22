import React, { useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Loader2,
  Volume2,
  FileCode2,
  ArrowDownLeft,
  Cpu,
  CheckCircle2,
  HelpCircle,
  AlertTriangle,
  FlaskConical,
  BookOpen,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import type { FeatureWalkthrough, VoiceOption, WalkthroughPhase } from '../types/graphify';
import type { AiProviderId } from '../utils/aiProviderSettings';
import { getLineRoleLabel } from '../utils/explanationQuality';
import { getVoiceChoicesForProvider } from '../utils/voiceOptions';

interface SynchronizedCodePanelProps {
  walkthrough: FeatureWalkthrough;
  hasRealSourceCode: boolean;
  activeStepIndex: number;
  activeLineNumber: number | null;
  isPlaying: boolean;
  isLoadingAudio: boolean;
  autoAdvance: boolean;
  voice: VoiceOption;
  provider: AiProviderId;
  audioError: string | null;
  onSelectStep: (idx: number) => void;
  onSelectLine: (lineNumber: number) => void;
  onTogglePlay: () => void;
  onReplayStep: () => void;
  onToggleAutoAdvance: () => void;
  onChangeVoice: (voice: VoiceOption) => void;
}

const PHASE_META: Record<
  WalkthroughPhase,
  { label: string; colorClass: string; Icon: React.FC<{ className?: string }> }
> = {
  entry: {
    label: '۱. ورود درخواست',
    colorClass: 'text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800',
    Icon: ArrowDownLeft,
  },
  execution: {
    label: '۲. اجرای کد',
    colorClass: 'text-sky-800 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/50 border-sky-200 dark:border-sky-800',
    Icon: Cpu,
  },
  completion: {
    label: '۳. پایان مسیر و نتیجه',
    colorClass: 'text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800',
    Icon: CheckCircle2,
  },
};

export const SynchronizedCodePanel: React.FC<SynchronizedCodePanelProps> = ({
  walkthrough,
  hasRealSourceCode,
  activeStepIndex,
  activeLineNumber,
  isPlaying,
  isLoadingAudio,
  autoAdvance,
  voice,
  provider,
  audioError,
  onSelectStep,
  onSelectLine,
  onTogglePlay,
  onReplayStep,
  onToggleAutoAdvance,
  onChangeVoice,
}) => {
  const step = walkthrough.steps[activeStepIndex];
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [showMentorGuide, setShowMentorGuide] = useState(true);

  useEffect(() => {
    if (activeLineNumber !== null && lineRefs.current[activeLineNumber]) {
      lineRefs.current[activeLineNumber]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [activeLineNumber, activeStepIndex]);

  if (!step) return null;

  const phaseMeta = PHASE_META[step.phase] ?? PHASE_META.execution;
  const PhaseIcon = phaseMeta.Icon;

  const snippetLines = step.codeSnippet.split(/\r?\n/);
  const explanationMap = new Map(
    step.lineExplanations.map((le) => [le.lineNumber, le])
  );
  const hasMentorDetails = Boolean(
    step.whyItExists ||
      step.ifRemovedOrFails ||
      step.concreteExample ||
      (step.glossary && step.glossary.length > 0)
  );

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden h-full min-h-[460px]">
      {/* Step Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/60 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-semibold ${phaseMeta.colorClass}`}
            >
              <PhaseIcon className="w-3.5 h-3.5" />
              <span>{phaseMeta.label}</span>
            </span>

            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
              گام {activeStepIndex + 1} از {walkthrough.steps.length}
            </span>
          </div>

          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {hasRealSourceCode ? 'کد واقعی پروژه' : 'کد بازسازی‌شده از گراف'}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{step.title}</h3>
          <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <FileCode2 className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
            <code dir="ltr" className="font-mono text-[11px] text-slate-700 dark:text-slate-300">
              {step.filePath}:{step.startLine}-{step.endLine}
            </code>
          </div>
        </div>
      </div>

      {/* Synchronized Code Block (LTR) */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
        <div dir="ltr" className="bg-slate-950 text-slate-100 p-3 font-mono text-xs overflow-x-auto">
          {snippetLines.map((lineText, idx) => {
            const lineNum = step.startLine + idx;
            const hasExp = explanationMap.has(lineNum);
            const isSelected = activeLineNumber === lineNum;

            return (
              <div
                key={lineNum}
                ref={(el) => {
                  lineRefs.current[lineNum] = el;
                }}
                onClick={() => onSelectLine(lineNum)}
                className={`flex items-start gap-3 px-2 py-1 rounded transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-sky-500/25 ring-1 ring-sky-400/60'
                    : hasExp
                      ? 'hover:bg-slate-800/70'
                      : 'opacity-80 hover:bg-slate-900'
                }`}
              >
                <span className="w-9 text-right select-none text-slate-500 tabular-nums shrink-0">
                  {lineNum}
                </span>
                <pre className="whitespace-pre text-slate-100 flex-1 overflow-visible">
                  {lineText || ' '}
                </pre>
                {hasExp && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full mt-1.5 shrink-0 ${
                      isSelected ? 'bg-sky-400' : 'bg-slate-600'
                    }`}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Beginner Mentor Guide: Why it exists, failure impact, concrete example, glossary */}
        {hasMentorDetails && (
          <div className="bg-slate-50/70 dark:bg-slate-900/80 border-b border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowMentorGuide((v) => !v)}
              aria-expanded={showMentorGuide}
              className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <HelpCircle className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                <span>درک سریع و چرایی این گام</span>
              </span>
              {showMentorGuide ? (
                <ChevronUp className="w-3.5 h-3.5 text-slate-400" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
              )}
            </button>

            {showMentorGuide && (
              <div
                data-testid="step-mentor-guide"
                className="px-4 pb-4 space-y-2.5 text-[12.5px] leading-6"
              >
                {step.whyItExists && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                      <HelpCircle className="w-3.5 h-3.5" />
                      <span>چرا این بخش وجود دارد؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.whyItExists}</p>
                  </div>
                )}

                {step.ifRemovedOrFails && (
                  <div className="bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>اگر این کد نباشد یا خطا بدهد؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.ifRemovedOrFails}</p>
                  </div>
                )}

                {step.concreteExample && (
                  <div className="bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <FlaskConical className="w-3.5 h-3.5" />
                      <span>مثال عینی داده</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.concreteExample}</p>
                  </div>
                )}

                {step.glossary && step.glossary.length > 0 && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      <span>واژه‌نامه ساده این گام</span>
                    </div>
                    <dl className="space-y-1.5">
                      {step.glossary.map((g, gIdx) => (
                        <div key={`${g.term}-${gIdx}`} className="text-[12px] leading-5">
                          <dt className="inline font-semibold text-slate-900 dark:text-slate-100 ml-1.5">
                            {g.term}:
                          </dt>
                          <dd className="inline text-slate-600 dark:text-slate-300">
                            {g.meaning}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Line-by-line Persian Explanations */}
        <div className="p-4 space-y-3 bg-white dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                شرح دقیق و چرایی هر خط کد
              </h4>
              <span className="text-[11px] font-mono tabular-nums text-sky-700 dark:text-sky-400">
                ({step.lineExplanations.length} خط)
              </span>
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              برای هایلایت شدن در کد روی هر خط کلیک کنید
            </span>
          </div>

          <div className="space-y-2.5">
            {step.lineExplanations.map((item) => {
              const isSelected = activeLineNumber === item.lineNumber;
              const roleLabel = getLineRoleLabel(item.role);
              return (
                <button
                  key={item.lineNumber}
                  type="button"
                  onClick={() => onSelectLine(item.lineNumber)}
                  className={`w-full text-right rounded-lg border px-3.5 py-3 transition-colors cursor-pointer space-y-2 ${
                    isSelected
                      ? 'border-sky-300 dark:border-sky-500/60 bg-sky-50/70 dark:bg-sky-950/50'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/40 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400">
                        خط {item.lineNumber}
                      </span>
                      {roleLabel && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200">
                          {roleLabel}
                        </span>
                      )}
                    </div>
                    <code
                      dir="ltr"
                      className="font-mono text-[11px] text-slate-600 dark:text-slate-300 bg-slate-100/80 dark:bg-slate-900/70 px-1.5 py-0.5 rounded truncate max-w-[70%]"
                    >
                      {item.codeLine.trim()}
                    </code>
                  </div>
                  <p className="text-[13px] text-slate-800 dark:text-slate-100 leading-7">
                    <span className="font-semibold text-slate-900 dark:text-white ml-1">
                      چه می‌کند:
                    </span>
                    {item.explanation}
                  </p>
                  {item.why && (
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-300 leading-6 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/60">
                      <span className="font-semibold text-amber-800 dark:text-amber-300 ml-1">
                        چرا لازم است:
                      </span>
                      {item.why}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Synchronized Audio Narration Footer */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90 p-4 space-y-3">
        {/* Spoken Narration Text */}
        <div className="bg-white dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
              <Volume2 className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
              <span>روایت صوتی این گام</span>
            </span>
            {step.phase === 'entry' && (
              <span>نقطه شروع درخواست</span>
            )}
            {step.phase === 'completion' && (
              <span>پایان و خروجی عملیات</span>
            )}
          </div>
          <p className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed">{step.narration}</p>
        </div>

        {audioError && (
          <p className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-md px-2.5 py-1.5">
            {audioError}
          </p>
        )}

        {/* Playback & Step Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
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
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              disabled={activeStepIndex >= walkthrough.steps.length - 1}
              onClick={() => onSelectStep(activeStepIndex + 1)}
              title="گام بعدی"
              aria-label="گام بعدی"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-40 text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onReplayStep}
              title="تکرار همین گام"
              aria-label="تکرار همین گام"
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer select-none">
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
              className="border border-slate-200 dark:border-slate-700 rounded-md px-2 py-1 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs"
            >
              {getVoiceChoicesForProvider(provider).map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.shortLabel}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    </div>
  );
};
