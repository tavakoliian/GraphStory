import React from 'react';
import { FolderOpen, Moon, Settings, Sun } from 'lucide-react';
import type { ThemeMode } from '../utils/theme';

export type StudioTab = 'opener' | 'overview' | 'walkthrough';

interface TopBarProps {
  activeTab: StudioTab;
  hasProject: boolean;
  isLoading?: boolean;
  theme: ThemeMode;
  activeModelLabel?: string;
  onSelectTab: (tab: StudioTab) => void;
  onTriggerFolderOpen: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeTab,
  hasProject,
  isLoading = false,
  theme,
  activeModelLabel,
  onSelectTab,
  onTriggerFolderOpen,
  onToggleTheme,
  onOpenSettings,
}) => {
  const isDark = theme === 'dark';

  return (
    <header className="sticky top-0 z-30 h-16 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4 sm:gap-8 transition-colors">
      {/* Zone 1: Single-line brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectTab(hasProject ? 'walkthrough' : 'opener')}
        className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0 hover:text-sky-700 dark:hover:text-sky-400 transition-colors cursor-pointer"
      >
        GraphStory
      </button>

      {/* Zone 2: Clean text navigation links */}
      <nav aria-label="بخش‌های استودیو" className="hidden md:flex items-center gap-7 text-sm font-medium">
        <button
          type="button"
          onClick={() => onSelectTab('opener')}
          className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer border-b-2 ${
            activeTab === 'opener'
              ? 'border-sky-600 dark:border-sky-400 text-slate-900 dark:text-slate-100'
              : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
          }`}
        >
          انتخاب پروژه
        </button>

        <button
          type="button"
          disabled={!hasProject}
          onClick={() => hasProject && onSelectTab('overview')}
          className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
            !hasProject
              ? 'border-transparent text-slate-300 dark:text-slate-600 cursor-not-allowed'
              : activeTab === 'overview'
                ? 'border-sky-600 dark:border-sky-400 text-slate-900 dark:text-slate-100 cursor-pointer'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer'
          }`}
        >
          داستان صوتی کلی
        </button>

        <button
          type="button"
          disabled={!hasProject}
          onClick={() => hasProject && onSelectTab('walkthrough')}
          className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
            !hasProject
              ? 'border-transparent text-slate-300 dark:text-slate-600 cursor-not-allowed'
              : activeTab === 'walkthrough'
                ? 'border-sky-600 dark:border-sky-400 text-slate-900 dark:text-slate-100 cursor-pointer'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer'
          }`}
        >
          قابلیت‌ها و مسیر کد
        </button>
      </nav>

      {/* Zone 3: Settings + Theme toggle + primary action */}
      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
        <button
          type="button"
          data-testid="settings-button"
          onClick={onOpenSettings}
          aria-label="تنظیمات مدل هوش مصنوعی"
          title={activeModelLabel ? `تنظیمات مدل (${activeModelLabel})` : 'تنظیمات مدل هوش مصنوعی'}
          className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400"
        >
          <Settings className="w-4 h-4" />
        </button>

        <button
          type="button"
          data-testid="theme-toggle"
          onClick={onToggleTheme}
          aria-label={isDark ? 'تغییر به حالت روشن' : 'تغییر به حالت تاریک'}
          aria-pressed={isDark}
          title={isDark ? 'حالت روشن' : 'حالت تاریک'}
          className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors cursor-pointer shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400"
        >
          {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
        </button>

        <button
          type="button"
          disabled={isLoading}
          onClick={onTriggerFolderOpen}
          className="inline-flex items-center gap-2 px-3 sm:px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 dark:bg-sky-600 dark:hover:bg-sky-500 disabled:bg-sky-300 dark:disabled:bg-sky-900 dark:disabled:text-slate-300 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600 dark:focus-visible:outline-sky-400"
        >
          <FolderOpen className="w-4 h-4" />
          <span>باز کردن پوشه پروژه</span>
        </button>
      </div>
    </header>
  );
};
