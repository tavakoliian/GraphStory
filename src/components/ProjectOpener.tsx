import React, { useState } from 'react';
import { FolderOpen, AlertCircle, FileCode2, Volume2, GitBranch, Play } from 'lucide-react';

interface ProjectOpenerProps {
  isLoading: boolean;
  errorMessage: string | null;
  onTriggerFolderPicker: () => void;
  onFolderDrop: (dataTransfer: DataTransfer) => void;
  onLoadSamplePreview: () => void;
}

export const ProjectOpener: React.FC<ProjectOpenerProps> = ({
  isLoading,
  errorMessage,
  onTriggerFolderPicker,
  onFolderDrop,
  onLoadSamplePreview,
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

  return (
    <main className="w-full max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
      <div className="space-y-8">
        {/* Hero editorial header */}
        <section className="max-w-3xl space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>تحلیل معماری Graphify</span>
            <span aria-hidden="true">·</span>
            <span>روایت صوتی فارسی</span>
            <span aria-hidden="true">·</span>
            <span>توضیح خط‌به‌خط کد واقعی</span>
          </div>

          <h1
            className="text-3xl md:text-4xl font-bold text-slate-900 dark:text-slate-50 leading-tight"
            style={{ textWrap: 'balance' }}
          >
            پوشه پروژه را باز کنید تا داستان صوتی و مسیر اجرای قابلیت‌هایش زنده شود
          </h1>

          <p className="text-base text-slate-600 dark:text-slate-300 leading-relaxed">
            با انتخاب پوشه کامل پروژه، این ابزار هم خروجی‌های Graphify را می‌خواند و هم به سورس‌کدهای واقعی دسترسی پیدا می‌کند تا برای هر قابلیت، مسیر ورود درخواست تا خروجی نهایی را با گراف متحرک، توضیح خط‌به‌خط و صدای فارسی روایت کند.
          </p>
        </section>

        {/* Mandatory Graphify folder instruction banner */}
        <section
          aria-label="راهنمای محل قرارگیری فایل‌های Graphify"
          className="bg-amber-50/80 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 rounded-xl p-5 flex items-start gap-4"
        >
          <div className="w-9 h-9 rounded-lg bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 text-sm leading-relaxed text-amber-950 dark:text-amber-100">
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
          className={`rounded-2xl border-2 border-dashed transition-colors bg-white dark:bg-slate-900 px-5 py-8 sm:p-10 text-center ${
            isDragging
              ? 'border-sky-500 bg-sky-50/40 dark:bg-sky-950/30'
              : 'border-slate-300 dark:border-slate-700 hover:border-slate-400 dark:hover:border-slate-600'
          }`}
        >
          <div className="max-w-xl mx-auto space-y-6">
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

            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={isLoading}
                onClick={onTriggerFolderPicker}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <FolderOpen className="w-4 h-4" />
                <span>{isLoading ? 'در حال خواندن و تحلیل با جمینای...' : 'باز کردن پوشه پروژه'}</span>
              </button>

              <button
                type="button"
                disabled={isLoading}
                onClick={onLoadSamplePreview}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-50 text-slate-700 dark:text-slate-200 text-sm font-medium transition-colors cursor-pointer max-w-full"
              >
                <Play className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                <span className="truncate">پیش‌نمایش سریع با گراف نمونه (cohort-004)</span>
              </button>
            </div>

            <div className="pt-2 text-xs text-slate-500 dark:text-slate-400 break-words">
              <span>مسیر مورد انتظار: </span>
              <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300 break-all">
                project-root/graphify-out/graph.html
              </code>
              <span className="mx-2" aria-hidden="true">·</span>
              <code dir="ltr" className="font-mono text-slate-700 dark:text-slate-300 break-all">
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
