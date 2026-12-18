import React, { useEffect, useRef, useState } from 'react';
import type { LoadedProjectBundle, ProjectAnalysisResponse, VoiceOption } from './types/graphify';
import { buildProjectDigestForAI } from './utils/graphifyParser';
import {
  loadProjectFromDataTransfer,
  loadProjectFromFileList,
  type FolderReadProgress,
} from './utils/projectFolderReader';
import {
  createInitialProviderDrafts,
  getActiveModelDisplayLabel,
  saveProviderDrafts,
  type AiProviderId,
  type ProviderModelOption,
  type StoredProviderDrafts,
} from './utils/aiProviderSettings';
import type { ReasoningLevel } from './utils/reasoningPlans';
import {
  INITIAL_AI_PROGRESS,
  INITIAL_UPLOAD_PROGRESS,
  computeReadingProgress,
  type AiAnalysisProgressState,
  type UploadProgressState,
} from './utils/uploadProgress';
import {
  measureDownloadSpeedBps,
  measureUploadSpeedBps,
  uploadProjectDigestWithProgress,
} from './utils/uploadClient';
import {
  applyThemeToDocument,
  loadInitialTheme,
  saveThemePreference,
  toggleThemeMode,
  type ThemeMode,
} from './utils/theme';
import { TopBar, type StudioTab } from './components/TopBar';
import { ModelSettingsModal } from './components/ModelSettingsModal';
import { ProjectOpener } from './components/ProjectOpener';
import { OverviewStoryPlayer } from './components/OverviewStoryPlayer';
import { FeatureWalkthroughStudio } from './components/FeatureWalkthroughStudio';

export default function App() {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const pipelineRunningRef = useRef(false);

  const [activeTab, setActiveTab] = useState<StudioTab>('opener');
  const [bundle, setBundle] = useState<LoadedProjectBundle | null>(null);
  const [analysis, setAnalysis] = useState<ProjectAnalysisResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reasoningLevel, setReasoningLevel] = useState<ReasoningLevel>('medium');
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState>(INITIAL_UPLOAD_PROGRESS);
  const [aiProgress, setAiProgress] = useState<AiAnalysisProgressState>(INITIAL_AI_PROGRESS);
  const [voice, setVoice] = useState<VoiceOption>('Kore');
  const [theme, setTheme] = useState<ThemeMode>(() => loadInitialTheme());
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [providerDrafts, setProviderDrafts] = useState<StoredProviderDrafts>(() =>
    createInitialProviderDrafts()
  );
  const [verifiedModelsByProvider, setVerifiedModelsByProvider] = useState<
    Partial<Record<AiProviderId, ProviderModelOption[]>>
  >({});

  const activeProviderConfig = providerDrafts.configs[providerDrafts.activeProvider];

  useEffect(() => {
    applyThemeToDocument(theme);
    saveThemePreference(theme);
  }, [theme]);

  const handleToggleTheme = () => {
    setTheme((prev) => toggleThemeMode(prev));
  };

  const runFolderPipeline = async (
    loader: (onReadProgress: (p: FolderReadProgress) => void) => Promise<LoadedProjectBundle>
  ) => {
    if (pipelineRunningRef.current) return;
    pipelineRunningRef.current = true;

    const selectedLevel = reasoningLevel;
    let pipelineFailed = false;
    setIsLoading(true);
    setErrorMessage(null);
    setAiProgress(INITIAL_AI_PROGRESS);
    setActiveTab('opener');

    let latestState: UploadProgressState = {
      ...INITIAL_UPLOAD_PROGRESS,
      stage: 'reading',
      percent: 4,
    };
    setUploadProgress(latestState);

    const networkProbePromise = Promise.all([
      measureDownloadSpeedBps(),
      measureUploadSpeedBps(),
    ]).then(([dlSpeed, upSpeed]) => {
      if (pipelineFailed) {
        return { dlSpeed, upSpeed };
      }
      if (dlSpeed > 0 || upSpeed > 0) {
        latestState = {
          ...latestState,
          downloadSpeedBps: dlSpeed > 0 ? dlSpeed : latestState.downloadSpeedBps,
          uploadSpeedBps: upSpeed > 0 ? upSpeed : latestState.uploadSpeedBps,
        };
        setUploadProgress(latestState);
      }
      return { dlSpeed, upSpeed };
    });

    try {
      const loaded = await loader((readInfo) => {
        latestState = {
          ...latestState,
          stage: 'reading',
          percent: computeReadingProgress(readInfo.processedFiles, readInfo.totalFiles),
          processedFiles: readInfo.processedFiles,
          totalFiles: readInfo.totalFiles,
        };
        setUploadProgress(latestState);
      });

      const { dlSpeed, upSpeed } = await networkProbePromise;
      if (dlSpeed > 0 && latestState.downloadSpeedBps === 0) {
        latestState = { ...latestState, downloadSpeedBps: dlSpeed };
      }
      if (upSpeed > 0 && latestState.uploadSpeedBps === 0) {
        latestState = { ...latestState, uploadSpeedBps: upSpeed };
      }

      const digest = buildProjectDigestForAI(
        loaded.graph,
        Array.from(loaded.sourceFiles.keys()),
        selectedLevel
      );

      const data = await uploadProjectDigestWithProgress(
        {
          digest,
          hasSourceCode: loaded.hasSourceCode,
          reasoningLevel: selectedLevel,
          providerConfig: activeProviderConfig,
        },
        latestState,
        (nextState) => {
          latestState = nextState;
          setUploadProgress(nextState);
        },
        (nextAi) => {
          setAiProgress(nextAi);
        }
      );

      setBundle(loaded);
      setAnalysis(data);
      setActiveTab('overview');
    } catch (err) {
      pipelineFailed = true;
      latestState = { ...latestState, stage: 'error' };
      setUploadProgress(latestState);
      setErrorMessage(err instanceof Error ? err.message : 'خطا در خواندن یا تحلیل پوشه پروژه');
      setActiveTab('opener');
    } finally {
      pipelineRunningRef.current = false;
      setIsLoading(false);
    }
  };

  const handleFolderInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    await runFolderPipeline((onProgress) => loadProjectFromFileList(files, onProgress));
    e.target.value = '';
  };

  const handleFolderDrop = async (dataTransfer: DataTransfer) => {
    await runFolderPipeline((onProgress) => loadProjectFromDataTransfer(dataTransfer, onProgress));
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
        isLoading={isLoading}
        theme={theme}
        activeModelLabel={getActiveModelDisplayLabel(activeProviderConfig)}
        onSelectTab={setActiveTab}
        onTriggerFolderOpen={triggerFolderPicker}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      {activeTab === 'opener' || !bundle || !analysis ? (
        <ProjectOpener
          isLoading={isLoading}
          errorMessage={errorMessage}
          reasoningLevel={reasoningLevel}
          uploadProgress={uploadProgress}
          aiProgress={aiProgress}
          onChangeReasoningLevel={setReasoningLevel}
          onTriggerFolderPicker={triggerFolderPicker}
          onFolderDrop={handleFolderDrop}
        />
      ) : activeTab === 'overview' ? (
        <OverviewStoryPlayer
          bundle={bundle}
          analysis={analysis}
          voice={voice}
          geminiApiKey={providerDrafts.configs.gemini.apiKey}
          onChangeVoice={setVoice}
          onGoToFeatures={() => setActiveTab('walkthrough')}
        />
      ) : (
        <FeatureWalkthroughStudio
          bundle={bundle}
          analysis={analysis}
          voice={voice}
          reasoningLevel={reasoningLevel}
          providerConfig={activeProviderConfig}
          geminiApiKey={providerDrafts.configs.gemini.apiKey}
          isDark={theme === 'dark'}
          onChangeVoice={setVoice}
          onOpenOverviewStory={() => setActiveTab('overview')}
        />
      )}

      <ModelSettingsModal
        isOpen={isSettingsOpen}
        drafts={providerDrafts}
        activeConfig={activeProviderConfig}
        verifiedModelsByProvider={verifiedModelsByProvider}
        onClose={() => setIsSettingsOpen(false)}
        onSave={(nextDrafts, nextModels) => {
          setProviderDrafts(nextDrafts);
          saveProviderDrafts(nextDrafts);
          setVerifiedModelsByProvider(nextModels);
        }}
      />
    </div>
  );
}
