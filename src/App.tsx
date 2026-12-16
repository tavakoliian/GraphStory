import React, { useEffect, useRef, useState } from 'react';
import type { LoadedProjectBundle, ProjectAnalysisResponse, VoiceOption } from './types/graphify';
import { buildProjectDigestForAI } from './utils/graphifyParser';
import {
  loadProjectFromDataTransfer,
  loadProjectFromFileList,
  loadSamplePreviewBundle,
} from './utils/projectFolderReader';
import {
  applyThemeToDocument,
  loadInitialTheme,
  saveThemePreference,
  toggleThemeMode,
  type ThemeMode,
} from './utils/theme';
import { TopBar, type StudioTab } from './components/TopBar';
import { ProjectOpener } from './components/ProjectOpener';
import { OverviewStoryPlayer } from './components/OverviewStoryPlayer';
import { FeatureWalkthroughStudio } from './components/FeatureWalkthroughStudio';

export default function App() {
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<StudioTab>('opener');
  const [bundle, setBundle] = useState<LoadedProjectBundle | null>(null);
  const [analysis, setAnalysis] = useState<ProjectAnalysisResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [voice, setVoice] = useState<VoiceOption>('Kore');
  const [theme, setTheme] = useState<ThemeMode>(() => loadInitialTheme());

  useEffect(() => {
    applyThemeToDocument(theme);
    saveThemePreference(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => toggleThemeMode(prev));
  };

  const analyzeLoadedBundle = async (loaded: LoadedProjectBundle) => {
    const digest = buildProjectDigestForAI(
      loaded.graph,
      Array.from(loaded.sourceFiles.keys())
    );

    const res = await fetch('/api/analyze-project', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        digest,
        hasSourceCode: loaded.hasSourceCode,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'خطا در تحلیل گراف پروژه با جمینای');
    }

    setBundle(loaded);
    setAnalysis(data as ProjectAnalysisResponse);
    setActiveTab('overview');
  };

  const handleFolderInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await loadProjectFromFileList(files);
      await analyzeLoadedBundle(loaded);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'خطا در خواندن پوشه پروژه');
      setActiveTab('opener');
    } finally {
      setIsLoading(false);
      e.target.value = '';
    }
  };

  const handleFolderDrop = async (dataTransfer: DataTransfer) => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await loadProjectFromDataTransfer(dataTransfer);
      await analyzeLoadedBundle(loaded);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'خطا در خواندن پوشه رهاشده');
      setActiveTab('opener');
    } finally {
      setIsLoading(false);
    }
  };

  const handleLoadSamplePreview = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const loaded = await loadSamplePreviewBundle();
      await analyzeLoadedBundle(loaded);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'خطا در بارگذاری پروژه نمونه');
    } finally {
      setIsLoading(false);
    }
  };

  const triggerFolderPicker = () => {
    folderInputRef.current?.click();
  };

  return (
    <div dir="rtl" className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col transition-colors duration-150">
      {/* Hidden universal directory input (works reliably inside iframes) */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        onChange={handleFolderInputChange}
        className="hidden"
      />

      <TopBar
        activeTab={activeTab}
        hasProject={Boolean(bundle && analysis)}
        theme={theme}
        onSelectTab={setActiveTab}
        onTriggerFolderOpen={triggerFolderPicker}
        onToggleTheme={handleToggleTheme}
      />

      {activeTab === 'opener' || !bundle || !analysis ? (
        <ProjectOpener
          isLoading={isLoading}
          errorMessage={errorMessage}
          onTriggerFolderPicker={triggerFolderPicker}
          onFolderDrop={handleFolderDrop}
          onLoadSamplePreview={handleLoadSamplePreview}
        />
      ) : activeTab === 'overview' ? (
        <OverviewStoryPlayer
          bundle={bundle}
          analysis={analysis}
          voice={voice}
          onChangeVoice={setVoice}
          onGoToFeatures={() => setActiveTab('walkthrough')}
        />
      ) : (
        <FeatureWalkthroughStudio
          bundle={bundle}
          analysis={analysis}
          voice={voice}
          isDark={theme === 'dark'}
          onChangeVoice={setVoice}
          onOpenOverviewStory={() => setActiveTab('overview')}
        />
      )}
    </div>
  );
}
