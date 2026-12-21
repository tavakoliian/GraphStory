import React, { useEffect, useState } from 'react';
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
  Terminal,
  Copy,
  Check,
  X,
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
import type { StagedProjectFolder } from '../utils/projectFolderReader';
import { ProjectFileTreeSelector } from './ProjectFileTreeSelector';

const GRAFIFILE_INSTALL_GUIDE = `# 1) Install Graphify — note the package name is graphifyy (with two "y"s)
uv tool install graphifyy

# 2) Navigate into your project directory
cd your-project

# 3) Extract a code-only graph locally (no AI, zero tokens)
graphify extract . --code-only

# 4) Build the visual graph (graph.html) and report (GRAPH_REPORT.md) without LLM labeling
graphify cluster-only . --no-label

# 5) Optional: Integrate with Claude Code (adds CLAUDE.md rule + pre-Glob/Grep hook)
graphify claude install

# 6) Optional: Auto-update the graph after every commit and branch switch
graphify hook install`;

interface ProjectOpenerProps {
  isLoading: boolean;
  errorMessage: string | null;
  reasoningLevel: ReasoningLevel;
  uploadProgress: UploadProgressState;
  aiProgress: AiAnalysisProgressState;
  stagedProject: StagedProjectFolder | null;
  excludedPaths: Set<string>;
  onChangeReasoningLevel: (level: ReasoningLevel) => void;
  onTriggerFolderPicker: () => void;
  onFolderDrop: (dataTransfer: DataTransfer) => void;
  onChangeExcludedPaths: (next: Set<string>) => void;
  onStartStagedAnalysis: () => void;
  onCancelStagedProject: () => void;
  onCancelAnalysis?: () => void;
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
  stagedProject,
  excludedPaths,
  onChangeReasoningLevel,
  onTriggerFolderPicker,
  onFolderDrop,
  onChangeExcludedPaths,
  onStartStagedAnalysis,
  onCancelStagedProject,
  onCancelAnalysis,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [copiedGuide, setCopiedGuide] = useState(false);

  useEffect(() => {
    if (!isGuideOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsGuideOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isGuideOpen]);

  const handleCopyGuide = async () => {
    try {
      await navigator.clipboard.writeText(GRAFIFILE_INSTALL_GUIDE);
      setCopiedGuide(true);
      window.setTimeout(() => setCopiedGuide(false), 1800);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  };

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
          className="bg-amber-50/75 dark:bg-amber-950/30 border border-amber-200/90 dark:border-amber-800/60 rounded-xl px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex items-start gap-3 min-w-0">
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
          </div>

          <button
            type="button"
            data-testid="open-grafifile-guide-button"
            onClick={() => {
              setCopiedGuide(false);
              setIsGuideOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-700 bg-white/90 dark:bg-slate-900/80 hover:bg-amber-100/80 dark:hover:bg-amber-900/50 text-amber-950 dark:text-amber-100 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
          >
            <Terminal className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300" />
            <span>راهنمای نصب GrafiFile</span>
          </button>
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
                  <div className="flex items-center gap-2.5 shrink-0">
                    <span
                      data-testid="ai-progress-percent"
                      className="text-sm font-bold font-mono tabular-nums text-sky-700 dark:text-sky-400"
                      dir="ltr"
                    >
                      {aiProgress.percent}%
                    </span>
                    {onCancelAnalysis && (
                      <button
                        type="button"
                        data-testid="cancel-analysis-button"
                        onClick={onCancelAnalysis}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-red-50 hover:border-red-200 hover:text-red-700 dark:hover:bg-red-950/50 dark:hover:border-red-800 dark:hover:text-red-300 text-xs font-medium text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>لغو</span>
                      </button>
                    )}
                  </div>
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

        {/* Hierarchical File Tree Exclusion Selector (shown right under upload box before sending to model) */}
        {stagedProject && !isLoading && (
          <ProjectFileTreeSelector
            staged={stagedProject}
            excludedPaths={excludedPaths}
            planTitle={activePlan.title}
            isLoading={isLoading}
            onChangeExcludedPaths={onChangeExcludedPaths}
            onStartAnalysis={onStartStagedAnalysis}
            onCancel={onCancelStagedProject}
          />
        )}
      </div>

      {/* GrafiFile Install Guide Modal */}
      {isGuideOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setIsGuideOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="grafifile-guide-title"
            data-testid="grafifile-guide-modal"
            className="w-full max-w-3xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                  <Terminal className="w-4 h-4" />
                </div>
                <h2 id="grafifile-guide-title" className="text-sm sm:text-base font-bold truncate">
                  راهنمای نصب GrafiFile
                </h2>
              </div>
              <button
                type="button"
                data-testid="grafifile-guide-close-icon"
                onClick={() => setIsGuideOpen(false)}
                aria-label="بستن راهنمای نصب"
                className="w-8 h-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  دستورات زیر را در ترمینال داخل پوشه پروژه خود اجرا کنید:
                </p>
                <button
                  type="button"
                  onClick={handleCopyGuide}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer transition-colors"
                >
                  {copiedGuide ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>کپی شد</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>کپی دستورات</span>
                    </>
                  )}
                </button>
              </div>

              <pre
                dir="ltr"
                className="text-left font-mono text-xs leading-6 rounded-xl bg-slate-950 text-slate-100 border border-slate-800 p-4 overflow-x-auto select-all whitespace-pre"
              >
                <code>{GRAFIFILE_INSTALL_GUIDE}</code>
              </pre>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex items-center justify-end bg-slate-50/70 dark:bg-slate-900/70">
              <button
                type="button"
                data-testid="grafifile-guide-close-button"
                onClick={() => setIsGuideOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-white text-white dark:text-slate-900 text-xs font-semibold transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
};
