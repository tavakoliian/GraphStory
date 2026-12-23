import React, { useEffect, useRef, useState } from 'react';
import {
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
  LogIn,
  LogOut,
  ShieldAlert,
  CornerDownLeft,
  Loader2,
  X,
  ArrowDown,
  ArrowRight,
} from 'lucide-react';
import type { FeatureWalkthrough, WalkthroughPhase } from '../types/graphify';
import type { CalleeTarget } from '../utils/functionLookup';
import { getLineRoleLabel } from '../utils/explanationQuality';
import { resolveStepCodeDisplay } from '../utils/codeDisplay';

interface SynchronizedCodePanelProps {
  walkthrough: FeatureWalkthrough;
  hasRealSourceCode: boolean;
  sourceFiles?: Map<string, string>;
  activeStepIndex: number;
  activeLineNumber: number | null;
  onSelectLine: (lineNumber: number) => void;
  callees?: CalleeTarget[];
  lineCallees?: Map<number, CalleeTarget[]>;
  onStepIntoFunction?: (callee: CalleeTarget) => void;
  canGoBack?: boolean;
  onGoBack?: () => void;
  backLabel?: string;
  isDiving?: boolean;
  divingTargetName?: string | null;
  drillDepth?: number;
  maxDrillDepth?: number;
  diveNotice?: string | null;
  onDismissDiveNotice?: () => void;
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
  sourceFiles,
  activeStepIndex,
  activeLineNumber,
  onSelectLine,
  callees = [],
  lineCallees,
  onStepIntoFunction,
  canGoBack = false,
  onGoBack,
  backLabel,
  isDiving = false,
  divingTargetName = null,
  drillDepth = 0,
  maxDrillDepth = 4,
  diveNotice = null,
  onDismissDiveNotice,
}) => {
  const step = walkthrough.steps[activeStepIndex];
  const lineRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const [showMentorGuide, setShowMentorGuide] = useState(false);
  const [openPickerLine, setOpenPickerLine] = useState<number | null>(null);
  const lastScrolledFeatureRef = useRef<string | null>(null);
  const atMaxDepth = drillDepth >= maxDrillDepth;

  useEffect(() => {
    setOpenPickerLine(null);
  }, [walkthrough.featureId, activeStepIndex]);

  useEffect(() => {
    if (openPickerLine === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenPickerLine(null);
    };
    const onDocClick = () => setOpenPickerLine(null);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('click', onDocClick);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('click', onDocClick);
    };
  }, [openPickerLine]);

  useEffect(() => {
    // Do not auto-scroll the outer window when initially loading or switching features
    if (lastScrolledFeatureRef.current !== walkthrough.featureId) {
      lastScrolledFeatureRef.current = walkthrough.featureId;
      return;
    }
    if (activeLineNumber !== null && lineRefs.current[activeLineNumber]) {
      lineRefs.current[activeLineNumber]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [activeLineNumber, activeStepIndex, walkthrough.featureId]);

  if (!step) return null;

  const phaseMeta = PHASE_META[step.phase] ?? PHASE_META.execution;
  const PhaseIcon = phaseMeta.Icon;

  const resolvedCode = resolveStepCodeDisplay(step, sourceFiles);
  const snippetLines = resolvedCode.lines;
  const explanationMap = new Map(
    step.lineExplanations.map((le) => [le.lineNumber, le])
  );
  const hasMentorDetails = Boolean(
    step.inputsDetail ||
      step.whatItDoes ||
      step.challengeSolved ||
      step.outputsDetail ||
      step.whyItExists ||
      step.ifRemovedOrFails ||
      step.concreteExample ||
      (step.glossary && step.glossary.length > 0)
  );

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden w-full">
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

          <span className="text-xs text-slate-500 dark:text-slate-400">
            {hasRealSourceCode ? 'کد واقعی پروژه' : 'کد بازسازی‌شده از گراف'}
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">{step.title}</h3>

          {canGoBack && onGoBack && (
            <button
              type="button"
              data-testid="code-panel-back-btn"
              onClick={onGoBack}
              title={backLabel ? `بازگشت به ${backLabel} و ادامه صوت` : 'بازگشت به کد قبلی و ادامه صوت'}
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-md border border-rose-300 dark:border-rose-700/80 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/60 dark:hover:bg-rose-900/60 text-rose-800 dark:text-rose-200 text-xs font-semibold transition-colors cursor-pointer shrink-0"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              <span>{backLabel ? `بازگشت به ${backLabel}` : 'بازگشت به کد قبلی'}</span>
            </button>
          )}

          <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <FileCode2 className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
            <code dir="ltr" className="font-mono text-xs text-slate-700 dark:text-slate-300">
              {step.filePath}:{resolvedCode.startLine}-{resolvedCode.endLine}
            </code>
          </div>
        </div>
      </div>

      {/* Synchronized Code Block (LTR) */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
        <div dir="ltr" className="bg-slate-950 text-slate-100 p-3.5 font-mono text-[13px] leading-6 overflow-x-auto space-y-0.5">
          {snippetLines.map((lineText, idx) => {
            const lineNum = resolvedCode.startLine + idx;
            const hasExp = explanationMap.has(lineNum);
            const isSelected = activeLineNumber === lineNum;
            const lineTargets = onStepIntoFunction ? (lineCallees?.get(lineNum) ?? []) : [];
            const hasLineTargets = lineTargets.length > 0;
            const allTargetsOnStack =
              hasLineTargets && lineTargets.every((t) => Boolean(t.alreadyOnStack));
            const arrowDisabled = isDiving || atMaxDepth || allTargetsOnStack;
            const singleTarget = lineTargets.length === 1 ? lineTargets[0] : null;
            const isPickerOpen = openPickerLine === lineNum;

            return (
              <div
                key={lineNum}
                ref={(el) => {
                  lineRefs.current[lineNum] = el;
                }}
                onClick={() => onSelectLine(lineNum)}
                className={`relative flex items-start gap-2.5 px-2.5 py-1 rounded-md border transition-colors cursor-pointer ${
                  isSelected
                    ? 'bg-sky-500/20 border-sky-400/80 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.18)]'
                    : hasExp
                      ? 'border-transparent hover:bg-slate-800/70'
                      : 'border-transparent opacity-85 hover:bg-slate-900'
                }`}
              >
                <span
                  className={`w-9 text-right select-none tabular-nums shrink-0 ${
                    isSelected ? 'text-sky-300 font-semibold' : 'text-slate-500'
                  }`}
                >
                  {lineNum}
                </span>
                <pre className="whitespace-pre text-slate-100 flex-1 overflow-visible">
                  {lineText || ' '}
                </pre>
                <div className="flex items-center gap-1.5 ml-auto shrink-0 pt-0.5">
                  {hasLineTargets && onStepIntoFunction && (
                    <button
                      type="button"
                      data-testid={`line-step-into-${lineNum}`}
                      disabled={arrowDisabled}
                      aria-label={
                        singleTarget
                          ? `ورود به تابع ${singleTarget.displayName}`
                          : `انتخاب تابع در خط ${lineNum}`
                      }
                      aria-expanded={lineTargets.length > 1 ? isPickerOpen : undefined}
                      title={
                        allTargetsOnStack
                          ? 'این تابع در مسیر فعلی باز است'
                          : atMaxDepth
                            ? `حداکثر عمق پیمایش (${maxDrillDepth} سطح)`
                            : singleTarget
                              ? singleTarget.sourceFile
                                ? `ورود به ${singleTarget.displayName} (${singleTarget.sourceFile})`
                                : `ورود به بدنه ${singleTarget.displayName}`
                              : `انتخاب تابع/متد برای ورود (${lineTargets.map((t) => t.displayName).join(', ')})`
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        if (singleTarget) {
                          setOpenPickerLine(null);
                          onStepIntoFunction(singleTarget);
                        } else {
                          setOpenPickerLine((prev) => (prev === lineNum ? null : lineNum));
                        }
                      }}
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border transition-colors ${
                        arrowDisabled
                          ? 'border-slate-700 bg-slate-800/70 text-slate-500 cursor-not-allowed'
                          : 'border-rose-500/70 bg-rose-600/25 hover:bg-rose-600/45 text-rose-400 hover:text-rose-200 cursor-pointer'
                      }`}
                    >
                      <ArrowDown className="w-3.5 h-3.5 stroke-[2.5]" />
                      {lineTargets.length > 1 && (
                        <span className="text-[10px] font-mono tabular-nums leading-none">
                          {lineTargets.length}
                        </span>
                      )}
                    </button>
                  )}
                  {hasExp && (
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isSelected ? 'bg-sky-400' : 'bg-slate-600'
                      }`}
                    />
                  )}
                </div>

                {isPickerOpen && lineTargets.length > 1 && onStepIntoFunction && (
                  <div
                    dir="rtl"
                    data-testid={`line-step-into-picker-${lineNum}`}
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute right-2 z-30 min-w-[220px] rounded-lg border border-slate-700 bg-slate-900 shadow-xl p-1.5 space-y-1 ${
                      idx >= snippetLines.length - 2 && snippetLines.length >= 3
                        ? 'bottom-full mb-1'
                        : 'top-full mt-1'
                    }`}
                  >
                    <div className="px-2 py-1 text-[11px] font-semibold text-slate-300 border-b border-slate-800">
                      ورود به کدام تابع؟
                    </div>
                    {lineTargets.map((target) => {
                      const targetDisabled =
                        isDiving || atMaxDepth || Boolean(target.alreadyOnStack);
                      const fileBase = target.sourceFile
                        ? target.sourceFile.split('/').pop()
                        : undefined;
                      return (
                        <button
                          key={target.id}
                          type="button"
                          disabled={targetDisabled}
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenPickerLine(null);
                            onStepIntoFunction(target);
                          }}
                          className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs transition-colors ${
                            targetDisabled
                              ? 'text-slate-500 cursor-not-allowed'
                              : 'text-slate-100 hover:bg-rose-600/25 hover:text-rose-200 cursor-pointer'
                          }`}
                        >
                          <span className="inline-flex items-center gap-1.5 min-w-0">
                            <ArrowDown className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                            <code dir="ltr" className="font-mono text-[11px] truncate">
                              {target.displayName}
                            </code>
                          </span>
                          {target.alreadyOnStack ? (
                            <span className="text-[10px] text-amber-400 shrink-0">باز است</span>
                          ) : fileBase ? (
                            <span dir="ltr" className="text-[10px] font-mono text-slate-400 shrink-0">
                              {fileBase}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Step Into inner functions strip */}
        {onStepIntoFunction && (callees.length > 0 || diveNotice) && (
          <div
            data-testid="step-into-bar"
            className="px-4 py-2.5 bg-slate-50/90 dark:bg-slate-900/95 border-b border-slate-100 dark:border-slate-800 space-y-2"
          >
            {callees.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                  <CornerDownLeft className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  <span>ورود به داخل توابع این گام:</span>
                </span>
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {callees.map((callee) => {
                    const isCurrentDiveTarget = isDiving && divingTargetName === callee.displayName;
                    const disabled = isDiving || Boolean(callee.alreadyOnStack) || atMaxDepth;
                    const fileBase = callee.sourceFile
                      ? callee.sourceFile.split('/').pop()
                      : undefined;
                    const stepFileBase = step.filePath.split('/').pop();
                    const showFileHint = Boolean(fileBase && fileBase !== stepFileBase);
                    const disabledReason = callee.alreadyOnStack
                      ? 'این تابع در مسیر فعلی باز است'
                      : atMaxDepth
                        ? `حداکثر عمق پیمایش (${maxDrillDepth} سطح)`
                        : undefined;

                    return (
                      <button
                        key={callee.id}
                        type="button"
                        disabled={disabled}
                        title={
                          disabledReason ??
                          (callee.sourceFile
                            ? `مشاهده و تحلیل بدنه واقعی در ${callee.sourceFile}`
                            : `جستجو و ورود به بدنه واقعی ${callee.displayName}`)
                        }
                        onClick={() => onStepIntoFunction(callee)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium transition-colors ${
                          callee.alreadyOnStack
                            ? 'border-amber-200 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 cursor-not-allowed'
                            : disabled
                              ? 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/60 text-slate-400 dark:text-slate-500 cursor-not-allowed'
                              : 'border-sky-200 dark:border-sky-700/70 bg-white dark:bg-slate-800 text-sky-800 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/60 hover:border-sky-400 dark:hover:border-sky-500 cursor-pointer'
                        }`}
                      >
                        {isCurrentDiveTarget ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        ) : (
                          <CornerDownLeft className="w-3 h-3 shrink-0" />
                        )}
                        <code dir="ltr" className="font-mono text-[11px]">
                          {callee.displayName}
                        </code>
                        {callee.alreadyOnStack ? (
                          <span className="text-[10px] opacity-80">در مسیر فعلی</span>
                        ) : showFileHint ? (
                          <span
                            dir="ltr"
                            className="text-[10px] font-mono text-slate-500 dark:text-slate-400"
                          >
                            {fileBase}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                {atMaxDepth && (
                  <span className="text-[11px] text-amber-700 dark:text-amber-400">
                    (حداکثر عمق {maxDrillDepth} سطح — برای رفتن به تابع دیگر برگردید)
                  </span>
                )}
              </div>
            )}

            {diveNotice && (
              <div
                role="status"
                data-testid="step-into-notice"
                className="flex items-start justify-between gap-2 rounded-lg border border-amber-200/80 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/35 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 leading-relaxed"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <span>{diveNotice}</span>
                </div>
                {onDismissDiveNotice && (
                  <button
                    type="button"
                    onClick={onDismissDiveNotice}
                    aria-label="بستن پیام"
                    className="p-0.5 rounded hover:bg-amber-200/60 dark:hover:bg-amber-900/50 text-amber-700 dark:text-amber-300 cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        )}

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
                className="px-4 pb-4 space-y-2.5 text-sm leading-7"
              >
                {step.inputsDetail && (
                  <div className="bg-white dark:bg-slate-900 border border-indigo-200/80 dark:border-indigo-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
                      <LogIn className="w-3.5 h-3.5" />
                      <span>ورودی‌های این گام (چه می‌گیرد و از کجا؟)</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.inputsDetail}</p>
                  </div>
                )}

                {step.whatItDoes && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5" />
                      <span>این تابع دقیقاً چه کاری انجام می‌دهد؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.whatItDoes}</p>
                  </div>
                )}

                {step.challengeSolved && (
                  <div className="bg-white dark:bg-slate-900 border border-violet-200/80 dark:border-violet-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-violet-700 dark:text-violet-300 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>چه چالشی را حل می‌کند؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.challengeSolved}</p>
                  </div>
                )}

                {step.whyItExists && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-sky-700 dark:text-sky-400 flex items-center gap-1.5">
                      <HelpCircle className="w-3.5 h-3.5" />
                      <span>چرا این بخش وجود دارد؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.whyItExists}</p>
                  </div>
                )}

                {step.outputsDetail && (
                  <div className="bg-white dark:bg-slate-900 border border-teal-200/80 dark:border-teal-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-teal-700 dark:text-teal-300 flex items-center gap-1.5">
                      <LogOut className="w-3.5 h-3.5" />
                      <span>خروجی و اثر جانبی</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.outputsDetail}</p>
                  </div>
                )}

                {step.ifRemovedOrFails && (
                  <div className="bg-amber-50/60 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>اگر این کد نباشد یا خطا بدهد؟</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.ifRemovedOrFails}</p>
                  </div>
                )}

                {step.concreteExample && (
                  <div className="bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200/80 dark:border-emerald-800/50 rounded-lg px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                      <FlaskConical className="w-3.5 h-3.5" />
                      <span>مثال عینی داده</span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-200">{step.concreteExample}</p>
                  </div>
                )}

                {step.glossary && step.glossary.length > 0 && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3.5 py-2.5 space-y-2">
                    <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                      <BookOpen className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      <span>واژه‌نامه ساده این گام</span>
                    </div>
                    <dl className="space-y-1.5">
                      {step.glossary.map((g, gIdx) => (
                        <div key={`${g.term}-${gIdx}`} className="text-sm leading-6">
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
              <h4 className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                شرح دقیق و چرایی هر خط کد
              </h4>
              <span className="text-xs font-mono tabular-nums text-sky-700 dark:text-sky-400">
                ({step.lineExplanations.length} خط)
              </span>
            </div>
            <span className="text-xs text-slate-500 dark:text-slate-400">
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
                      <span className="text-xs font-mono tabular-nums font-semibold text-sky-700 dark:text-sky-400">
                        خط {item.lineNumber}
                      </span>
                      {roleLabel && (
                        <span className="text-xs font-medium px-2 py-0.5 rounded bg-slate-200/70 dark:bg-slate-700/80 text-slate-700 dark:text-slate-200">
                          {roleLabel}
                        </span>
                      )}
                    </div>
                    <code
                      dir="ltr"
                      className="font-mono text-xs text-slate-600 dark:text-slate-300 bg-slate-100/80 dark:bg-slate-900/70 px-1.5 py-0.5 rounded truncate max-w-[70%]"
                    >
                      {item.codeLine.trim()}
                    </code>
                  </div>
                  <p className="text-sm text-slate-800 dark:text-slate-100 leading-7">
                    <span className="font-semibold text-slate-900 dark:text-white ml-1">
                      چه می‌کند:
                    </span>
                    {item.explanation}
                  </p>
                  {item.why && (
                    <p className="text-sm text-slate-600 dark:text-slate-300 leading-7 pt-1.5 border-t border-slate-200/70 dark:border-slate-700/60">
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

      {/* Spoken Narration Text Footer */}
      <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90 p-4">
        <div className="bg-white dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg p-3 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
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
          <p className="text-sm text-slate-800 dark:text-slate-100 leading-7">{step.narration}</p>
        </div>
      </div>
    </div>
  );
};
