import React, { useState } from 'react';
import {
  FolderOpen,
  AlertCircle,
  FileCode2,
  Volume2,
  GitBranch,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import {
  formatBytes,
  formatEta,
  formatTransferSpeed,
  getUploadStageLabel,
  type UploadProgressState,
} from '../utils/uploadProgress';

interface ProjectOpenerProps {
  isLoading: boolean;
  errorMessage: string | null;
  uploadProgress: UploadProgressState;
  onTriggerFolderPicker: () => void;
  onFolderDrop: (dataTransfer: DataTransfer) => void;
}

export const ProjectOpener: React.FC<ProjectOpenerProps> = ({
  isLoading,
  errorMessage,
  uploadProgress,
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
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (e.dataTransfer) {
      onFolderDrop(e.dataTransfer);
    }
  };

  const showProgressPanel =
    isLoading ||
    (uploadProgress.stage !== 'idle' &&
      uploadProgress.stage !== 'error' &&
      uploadProgress.stage !== 'done');

  const remainingPercent = Math.max(0, 100 - uploadProgress.percent);

  return (
    <main className="w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="space-y-6">
        {/* Hero editorial header */}
        <section className="max-w-3xl space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>تحلیل معماری Graphify</span>
            <span aria-hidden="true">·</span>
            <span>روایت صوتی فارسی</span>
            <span aria-hidden="true">·</span>
            <span>توضیح خط‌به‌خط کد واقعی</span>
          </div>

          <h1
            className="text-2xl sm:text-3xl md:text-4xl font-bold text-slate-900 dark:text-slate-50 leading-tight"
            style={{ textWrap: 'balance' }}
          >
            پوشه پروژه را باز کنید تا داستان صوتی و مسیر اجرای قابلیت‌هایش زنده شود
          </h1>

          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            با انتخاب پوشه کامل پروژه، این ابزار هم خروجی‌های Graphify را می‌خواند و هم به سورس‌کدهای واقعی دسترسی پیدا می‌کند تا برای هر قابلیت، مسیر ورود درخواست تا خروجی نهایی را با گراف متحرک، توضیح خط‌به‌خط و صدای فارسی روایت کند.
          </p>
        </section>

        {/* Mandatory Graphify folder instruction banner */}
        <section
          aria-label="راهنمای محل قرارگیری فایل‌های Graphify"
          className="bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-xl p-4 flex items-start gap-3.5"
        >
          <div className="w-9 h-9 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1 text-sm leading-relaxed text-amber-950 dark:text-amber-100">
            <p className="font-semibold">
              نکته ضروری پیش از باز کردن پوشه پروژه:
            </p>
            <p>
              فایل‌های خروجی Graphify یعنی{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded text-amber-950 dark:text-amber-100">
                graph.html
              </code>{' '}
              و{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded text-amber-950 dark:text-amber-100">
                GRAPH_REPORT.md
              </code>{' '}
              باید حتماً داخل پوشه{' '}
              <code dir="ltr" className="font-mono text-xs bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 rounded font-semibold text-amber-950 dark:text-amber-100">
                graphify-out
              </code>{' '}
              در ریشه پروژه شما قرار داشته باشند.
            </p>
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
          className={`rounded-2xl border-2 border-dashed transition-colors bg-white dark:bg-slate-900 px-5 py-7 sm:p-8 text-center ${
            isDragging
              ? 'border-sky-500 bg-sky-50/40 dark:bg-sky-950/30'
              : 'border-slate-300 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <div className="max-w-2xl mx-auto space-y-5">
            <div className="w-14 h-14 rounded-xl bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800/70 text-sky-700 dark:text-sky-400 flex items-center justify-center mx-auto">
              <FolderOpen className="w-7 h-7" />
            </div>

            <div className="space-y-2">
              <h2 className="text-xl font-semibold text-slate-900 dark:text-slate-100">
                انتخاب یا رها کردن پوشه پروژه
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                پوشه اصلی پروژه شامل{' '}
                <code dir="ltr" className="font-mono text-xs text-slate-800 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                  graphify-out/
                </code>{' '}
                و فایل‌های سورس‌کد را انتخاب کنید. پوشه‌های سنگین مثل{' '}
                <code dir="ltr" className="font-mono text-xs text-slate-800 dark:text-slate-200">node_modules</code> و{' '}
                <code dir="ltr" className="font-mono text-xs text-slate-800 dark:text-slate-200">.git</code> به صورت خودکار نادیده گرفته می‌شوند.
              </p>
            </div>

            <div className="flex items-center justify-center">
              <button
                type="button"
                disabled={isLoading}
                onClick={onTriggerFolderPicker}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-4 h-4" />
                <span>{isLoading ? 'در حال آپلود و تحلیل پروژه...' : 'باز کردن پوشه پروژه'}</span>
              </button>
            </div>

            {showProgressPanel && (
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

            <div className="pt-1 text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
              <span>مسیر مورد انتظار:</span>
              <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300 break-words sm:break-normal">
                project-root/graphify-out/graph.html
              </code>
              <span aria-hidden="true">·</span>
              <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300 break-words sm:break-normal">
                project-root/graphify-out/GRAPH_REPORT.md
              </code>
            </div>
          </div>
        </div>

        {/* Three-column clean feature overview strip (no nested card sandwiches) */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-semibold text-sm">
              <Volume2 className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>۰۱. داستان صوتی کلی برنامه</span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              تبدیل ساختار گراف به یک روایت صوتی فارسی خوش‌آهنگ که توضیح می‌دهد اپلیکیشن دقیقاً چه کاری انجام می‌دهد.
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-semibold text-sm">
              <GitBranch className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>۰۲. انیمیشن ورود تا خروج درخواست</span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              با انتخاب هر قابلیت، حرکت درخواست از لحظه ورود تا آخرین تابع و خروجی روی گراف متحرک نمایش داده می‌شود.
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100 font-semibold text-sm">
              <FileCode2 className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <span>۰۳. شرح خط‌به‌خط سورس‌کد واقعی</span>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              همگام با انیمیشن و صدا، فایل کد واقعی از پوشه پروژه باز شده و کارکرد تک‌تک خط‌های در حال اجرا شرح داده می‌شود.
            </p>
          </div>
        </section>
      </div>
    </main>
  );
};
