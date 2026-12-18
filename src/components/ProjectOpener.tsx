import React, { useState } from 'react';
import {
  FolderOpen,
  AlertCircle,
  ArrowUp,
  ArrowDown,
  Zap,
  Scale,
  Brain,
  CheckCircle2,
  Loader2,
  Circle,
} from 'lucide-react';
import {
  REASONING_PLAN_LIST,
  getReasoningPlan,
  type ReasoningLevel,
} from '../utils/reasoningPlans';
import {
  formatBytes,
  formatEta,
  formatTransferSpeed,
  getAiAnalysisStageLabel,
  getUploadStageLabel,
  type AiAnalysisProgressState,
  type UploadProgressState,
} from '../utils/uploadProgress';

interface ProjectOpenerProps {
  isLoading: boolean;
  errorMessage: string | null;
  reasoningLevel: ReasoningLevel;
  uploadProgress: UploadProgressState;
  aiProgress: AiAnalysisProgressState;
  onChangeReasoningLevel: (level: ReasoningLevel) => void;
  onTriggerFolderPicker: () => void;
  onFolderDrop: (dataTransfer: DataTransfer) => void;
}

const PLAN_ICONS: Record<ReasoningLevel, React.ReactNode> = {
  low: <Zap className="w-4 h-4" />,
  medium: <Scale className="w-4 h-4" />,
  high: <Brain className="w-4 h-4" />,
};

export const ProjectOpener: React.FC<ProjectOpenerProps> = ({
  isLoading,
  errorMessage,
  reasoningLevel,
  uploadProgress,
  aiProgress,
  onChangeReasoningLevel,
  onTriggerFolderPicker,
  onFolderDrop,
}) => {
  const [isDragging, setIsDragging] = useState(false);

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragging) setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && e.currentTarget.contains(relatedTarget)) return;
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isLoading) return;
    if (e.dataTransfer) {
      onFolderDrop(e.dataTransfer);
    }
  };

  const showUploadPanel =
    isLoading && (uploadProgress.stage === 'reading' || uploadProgress.stage === 'uploading');

  const showAiPanel = isLoading && uploadProgress.stage === 'analyzing';

  const activePlan = getReasoningPlan(reasoningLevel);
  const remainingPercent = Math.max(0, 100 - uploadProgress.percent);

  const aiMilestones = [
    {
      id: 'think',
      label: 'بررسی ساختار گراف و استدلال معماری',
      done: aiProgress.phase === 'generating' || aiProgress.phase === 'done',
      active: aiProgress.phase === 'connecting' || aiProgress.phase === 'thinking',
    },
    {
      id: 'summary',
      label: aiProgress.projectTitle
        ? `شناسایی پروژه: ${aiProgress.projectTitle}`
        : 'تشخیص عنوان و خلاصه معماری پروژه',
      done: aiProgress.hasSummary || aiProgress.hasStory,
      active: aiProgress.phase === 'generating' && !aiProgress.hasSummary && !aiProgress.hasStory,
    },
    {
      id: 'story',
      label: 'تدوین داستان صوتی فارسی و فصل‌ها',
      done: aiProgress.hasChapters || aiProgress.hasFeatures,
      active: aiProgress.hasStory && !aiProgress.hasFeatures,
    },
    {
      id: 'features',
      label:
        aiProgress.discoveredFeaturesCount > 0
          ? `استخراج قابلیت‌های کلیدی (${aiProgress.discoveredFeaturesCount} مورد)`
          : 'استخراج قابلیت‌های کلیدی و مسیر فایل‌ها',
      done: aiProgress.phase === 'done',
      active: aiProgress.hasFeatures && aiProgress.phase !== 'done',
    },
  ];

  return (
    <main className="w-full max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-10">
      <div className="space-y-5">
        {/* Mandatory Graphify folder instruction banner */}
        <section
          aria-label="راهنمای محل قرارگیری فایل‌های Graphify"
          className="bg-amber-50/75 dark:bg-amber-950/30 border border-amber-200/90 dark:border-amber-800/60 rounded-xl px-4 py-3.5 flex items-start gap-3"
        >
          <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
            <AlertCircle className="w-4 h-4" />
          </div>
          <div className="space-y-0.5 text-sm leading-relaxed text-amber-950 dark:text-amber-100">
            <p className="font-semibold text-[13px]">
              نکته ضروری پیش از باز کردن پوشه پروژه:
            </p>
            <p className="text-xs sm:text-[13px]">
              فایل‌های{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded text-amber-950 dark:text-amber-100">
                graph.html
              </code>{' '}
              و{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded text-amber-950 dark:text-amber-100">
                GRAPH_REPORT.md
              </code>{' '}
              باید داخل پوشه{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded font-semibold text-amber-950 dark:text-amber-100">
                graphify-out
              </code>{' '}
              در ریشه پروژه قرار داشته باشند.
            </p>
          </div>
        </section>

        {/* 3 Reasoning Level Plans */}
        <section aria-label="انتخاب پلن و سطح استدلال هوش مصنوعی" className="space-y-2.5">
          <h2 className="text-xs font-semibold text-slate-600 dark:text-slate-400">
            انتخاب پلن تحلیل
          </h2>

          <div
            role="radiogroup"
            aria-label="سطح استدلال هوش مصنوعی"
            className="grid grid-cols-1 md:grid-cols-3 gap-3"
          >
            {REASONING_PLAN_LIST.map((plan) => {
              const isSelected = reasoningLevel === plan.id;
              return (
                <button
                  key={plan.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  data-testid={`reasoning-plan-${plan.id}`}
                  disabled={isLoading}
                  onClick={() => onChangeReasoningLevel(plan.id)}
                  className={`text-right rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400 ${
                    isSelected
                      ? 'border-sky-600 dark:border-sky-400 bg-sky-50/70 dark:bg-sky-950/35 ring-1 ring-sky-600/20 dark:ring-sky-400/20'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-sm text-slate-900 dark:text-slate-100">
                      <span
                        className={
                          isSelected
                            ? 'text-sky-600 dark:text-sky-400'
                            : 'text-slate-400 dark:text-slate-500'
                        }
                      >
                        {PLAN_ICONS[plan.id]}
                      </span>
                      <span>{plan.title}</span>
                    </div>
                    <span
                      className={`text-[11px] font-medium ${
                        isSelected
                          ? 'text-sky-700 dark:text-sky-300'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {plan.highlightLabel}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800/80">
                    <span>{plan.featuresRange}</span>
                    <span className="tabular-nums">{plan.estimatedTime}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Error feedback if missing graphify-out or parse failure */}
        {errorMessage && (
          <div
            role="alert"
            className="bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-xl p-4 flex items-start gap-3 text-sm text-red-900 dark:text-red-200"
          >
            <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div className="space-y-1">
              <p className="font-semibold">خطا در خواندن پوشه یا تحلیل پروژه</p>
              <p className="text-red-800 dark:text-red-300 leading-relaxed">{errorMessage}</p>
            </div>
          </div>
        )}

        {/* Folder Drop & Picker Surface */}
        <div
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`rounded-2xl border-2 border-dashed transition-colors bg-white dark:bg-slate-900 px-5 py-8 sm:py-10 text-center ${
            isDragging
              ? 'border-sky-500 bg-sky-50/40 dark:bg-sky-950/30'
              : 'border-slate-300 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <div className="max-w-xl mx-auto space-y-4">
            <div className="w-12 h-12 rounded-xl bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800/70 text-sky-700 dark:text-sky-400 flex items-center justify-center mx-auto">
              <FolderOpen className="w-6 h-6" />
            </div>

            <div className="space-y-1">
              <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                انتخاب یا رها کردن پوشه پروژه
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
                پوشه پروژه را اینجا رها کنید یا دکمه زیر را بزنید
              </p>
            </div>

            <div className="flex items-center justify-center pt-1">
              <button
                type="button"
                disabled={isLoading}
                onClick={onTriggerFolderPicker}
                className="inline-flex items-center gap-2.5 px-6 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-4 h-4" />
                <span>
                  {showUploadPanel
                    ? 'در حال آپلود فایل‌ها...'
                    : showAiPanel
                      ? `در حال تحلیل هوشمند (${activePlan.title})...`
                      : `باز کردن پوشه پروژه (${activePlan.title})`}
                </span>
              </button>
            </div>

            {/* Phase 1: Upload Progress Panel (disappears as soon as upload hits 100%) */}
            {showUploadPanel && (
              <section
                aria-label="وضعیت آپلود و سرعت انتقال"
                data-testid="upload-progress-panel"
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-4 sm:p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {getUploadStageLabel(uploadProgress.stage)}
                  </p>
                  <span
                    data-testid="upload-progress-percent"
                    className="text-sm font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400"
                    dir="ltr"
                  >
                    {uploadProgress.percent}%
                  </span>
                </div>

                <div
                  role="progressbar"
                  aria-label="درصد پیشرفت آپلود سورس‌کد"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={uploadProgress.percent}
                  className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
                >
                  <div
                    className="w-full h-full rounded-full bg-sky-600 dark:bg-sky-500 origin-right transition-transform duration-200 ease-out"
                    style={{ transform: `scaleX(${Math.max(0.02, uploadProgress.percent / 100)})` }}
                  />
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs">
                  <div className="space-y-1 border-t border-slate-200 dark:border-slate-800 pt-2.5">
                    <div className="flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <ArrowUp className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                      <span>سرعت آپلود</span>
                    </div>
                    <p
                      data-testid="upload-speed-value"
                      dir="ltr"
                      className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 text-right"
                    >
                      {formatTransferSpeed(uploadProgress.uploadSpeedBps)}
                    </p>
                  </div>

                  <div className="space-y-1 border-t border-slate-200 dark:border-slate-800 pt-2.5">
                    <div className="flex items-center gap-1 text-slate-500 dark:text-slate-400">
                      <ArrowDown className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span>سرعت دانلود</span>
                    </div>
                    <p
                      data-testid="download-speed-value"
                      dir="ltr"
                      className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 text-right"
                    >
                      {formatTransferSpeed(uploadProgress.downloadSpeedBps)}
                    </p>
                  </div>

                  <div className="space-y-1 border-t border-slate-200 dark:border-slate-800 pt-2.5">
                    <div className="text-slate-500 dark:text-slate-400">تکمیل‌شده</div>
                    <p
                      data-testid="upload-completed-value"
                      className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100"
                    >
                      {uploadProgress.percent}%{' '}
                      <span className="font-sans font-normal text-slate-500 dark:text-slate-400">
                        {uploadProgress.stage === 'reading' && uploadProgress.totalFiles > 0
                          ? `(${uploadProgress.processedFiles}/${uploadProgress.totalFiles} فایل)`
                          : uploadProgress.totalUploadBytes > 0
                            ? `(${formatBytes(uploadProgress.uploadedBytes)})`
                            : ''}
                      </span>
                    </p>
                  </div>

                  <div className="space-y-1 border-t border-slate-200 dark:border-slate-800 pt-2.5">
                    <div className="text-slate-500 dark:text-slate-400">باقیمانده</div>
                    <p
                      data-testid="upload-remaining-value"
                      className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100"
                    >
                      {remainingPercent}%{' '}
                      <span className="font-sans font-normal text-slate-500 dark:text-slate-400">
                        {uploadProgress.stage === 'uploading' && uploadProgress.remainingUploadBytes > 0
                          ? `(${formatBytes(uploadProgress.remainingUploadBytes)} · ${formatEta(uploadProgress.etaSeconds)})`
                          : uploadProgress.stage === 'reading' && uploadProgress.totalFiles > 0
                            ? `(${Math.max(0, uploadProgress.totalFiles - uploadProgress.processedFiles)} فایل)`
                            : ''}
                      </span>
                    </p>
                  </div>
                </div>
              </section>
            )}

            {/* Phase 2: Streaming AI Analysis Progress Panel (appears after upload completes) */}
            {showAiPanel && (
              <section
                aria-label="فرآیند استریم تحلیل هوش مصنوعی"
                data-testid="ai-analysis-panel"
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-4 sm:p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                        آپلود کامل شد
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{activePlan.title}</span>
                      <span aria-hidden="true">·</span>
                      <span>{activePlan.levelLabel}</span>
                    </div>
                    <p
                      data-testid="ai-stage-label"
                      className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                    >
                      {getAiAnalysisStageLabel(aiProgress)}
                    </p>
                  </div>
                  <span
                    data-testid="ai-progress-percent"
                    className="text-sm font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400"
                    dir="ltr"
                  >
                    {aiProgress.percent}%
                  </span>
                </div>

                <div
                  role="progressbar"
                  aria-label="درصد پیشرفت تحلیل هوش مصنوعی"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={aiProgress.percent}
                  className="w-full h-3 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden"
                >
                  <div
                    className="w-full h-full rounded-full bg-emerald-600 dark:bg-emerald-500 origin-right transition-transform duration-200 ease-out"
                    style={{ transform: `scaleX(${Math.max(0.04, aiProgress.percent / 100)})` }}
                  />
                </div>

                {/* Live Streaming Milestones */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs pt-1">
                  {aiMilestones.map((m) => (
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
                      <span className={m.done || m.active ? 'font-medium' : 'text-slate-400 dark:text-slate-500'}>
                        {m.label}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Live streamed metadata & discovered features preview */}
                <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {aiProgress.streamedChars > 0 ? (
                      <span>
                        داده دریافتی:{' '}
                        <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {formatBytes(aiProgress.streamedChars)}
                        </strong>
                      </span>
                    ) : (aiProgress.thinkingCount ?? 0) > 0 ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                        <span>بسته‌های پیگیری اتصال:</span>
                        <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                          {aiProgress.thinkingCount} پالس
                        </strong>
                      </span>
                    ) : (
                      <span>
                        وضعیت اتصال:{' '}
                        <strong className="font-medium text-slate-800 dark:text-slate-200">
                          {aiProgress.phase === 'thinking'
                            ? 'در حال تحلیل مستقیم توسط مدل'
                            : 'در حال ارسال به سرویس هوش مصنوعی'}
                        </strong>
                      </span>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>
                      سرعت دریافت:{' '}
                      <strong
                        dir={uploadProgress.downloadSpeedBps > 0 ? 'ltr' : 'rtl'}
                        className={
                          uploadProgress.downloadSpeedBps > 0
                            ? 'font-mono tabular-nums text-slate-800 dark:text-slate-200'
                            : 'font-medium text-slate-800 dark:text-slate-200'
                        }
                      >
                        {uploadProgress.downloadSpeedBps > 0
                          ? formatTransferSpeed(uploadProgress.downloadSpeedBps)
                          : aiProgress.phase === 'thinking'
                            ? 'منتظر پاسخ نهایی مدل...'
                            : 'در حال برقراری...'}
                      </strong>
                    </span>
                    {typeof aiProgress.elapsedSeconds === 'number' && aiProgress.elapsedSeconds > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          زمان سپری‌شده:{' '}
                          <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {aiProgress.elapsedSeconds >= 60
                              ? formatEta(aiProgress.elapsedSeconds)
                              : `${aiProgress.elapsedSeconds} ثانیه`}
                          </strong>
                        </span>
                      </>
                    )}
                  </div>
                  {aiProgress.thoughtHint && (
                    <span className="truncate max-w-xs text-slate-600 dark:text-slate-300">
                      {aiProgress.thoughtHint}
                    </span>
                  )}
                </div>

                {aiProgress.discoveredFeatureTitles.length > 0 && (
                  <div
                    data-testid="ai-discovered-features"
                    className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5"
                  >
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-400">
                      قابلیت‌های استخراج‌شده تا این لحظه:
                    </p>
                    <p className="text-xs text-slate-800 dark:text-slate-200 leading-relaxed">
                      {aiProgress.discoveredFeatureTitles.join(' · ')}
                    </p>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </div>
    </main>
  );
};
