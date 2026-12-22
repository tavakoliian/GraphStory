import React, { useEffect, useRef, useState } from 'react';
import type {
  LoadedProjectBundle,
  ProjectAnalysisResponse,
  ProjectFeature,
  VoiceOption,
} from './types/graphify';
import { buildProjectDigestForAI } from './utils/graphifyParser';
import { mergeDiscoveredFeatures } from './utils/featureDiscovery';
import {
  buildBundleFromStagedProject,
  stageProjectFromDataTransfer,
  stageProjectFromFileList,
  type StagedProjectFolder,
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
import { resolveVoiceForProvider } from './utils/voiceOptions';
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
  buildAnalysisCacheKey,
  getCachedProjectAnalysis,
  setCachedProjectAnalysis,
} from './utils/projectCache';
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
  const analysisAbortRef = useRef<AbortController | null>(null);

  const [activeTab, setActiveTab] = useState<StudioTab>('opener');
  const [bundle, setBundle] = useState<LoadedProjectBundle | null>(null);
  const [analysis, setAnalysis] = useState<ProjectAnalysisResponse | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reasoningLevel, setReasoningLevel] = useState<ReasoningLevel>('medium');
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState>(INITIAL_UPLOAD_PROGRESS);
  const [aiProgress, setAiProgress] = useState<AiAnalysisProgressState>(INITIAL_AI_PROGRESS);
  const [stagedProject, setStagedProject] = useState<StagedProjectFolder | null>(null);
  const [excludedPaths, setExcludedPaths] = useState<Set<string>>(() => new Set());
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

  const stageFolderFromPicker = (files: FileList) => {
    setErrorMessage(null);
    setActiveTab('opener');
    try {
      const staged = stageProjectFromFileList(files);
      setStagedProject(staged);
      setExcludedPaths(new Set(staged.defaultExcludedPaths));
    } catch (err) {
      setStagedProject(null);
      setExcludedPaths(new Set());
      setErrorMessage(err instanceof Error ? err.message : 'خطا در بررسی ساختار پوشه پروژه');
    }
  };

  const stageFolderFromDrop = async (dataTransfer: DataTransfer) => {
    setErrorMessage(null);
    setActiveTab('opener');
    try {
      const staged = await stageProjectFromDataTransfer(dataTransfer);
      setStagedProject(staged);
      setExcludedPaths(new Set(staged.defaultExcludedPaths));
    } catch (err) {
      setStagedProject(null);
      setExcludedPaths(new Set());
      setErrorMessage(err instanceof Error ? err.message : 'خطا در بررسی ساختار پوشه پروژه');
    }
  };

  const handleStartStagedAnalysis = async () => {
    if (!stagedProject || pipelineRunningRef.current) return;
    pipelineRunningRef.current = true;

    const currentStaged = stagedProject;
    const currentExcluded = new Set(excludedPaths);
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
      const loaded = await buildBundleFromStagedProject(
        currentStaged,
        currentExcluded,
        (readInfo) => {
          latestState = {
            ...latestState,
            stage: 'reading',
            percent: computeReadingProgress(readInfo.processedFiles, readInfo.totalFiles),
            processedFiles: readInfo.processedFiles,
            totalFiles: readInfo.totalFiles,
          };
          setUploadProgress(latestState);
        }
      );

      const { dlSpeed, upSpeed } = await networkProbePromise;
      if (dlSpeed > 0 && latestState.downloadSpeedBps === 0) {
        latestState = { ...latestState, downloadSpeedBps: dlSpeed };
      }
      if (upSpeed > 0 && latestState.uploadSpeedBps === 0) {
        latestState = { ...latestState, uploadSpeedBps: upSpeed };
      }

      const analysisCacheKey = loaded.cacheFingerprint
        ? buildAnalysisCacheKey({
            fingerprint: loaded.cacheFingerprint,
            provider: activeProviderConfig.provider,
            baseUrl: activeProviderConfig.baseUrl,
            model: activeProviderConfig.model,
            reasoningLevel: selectedLevel,
            hasSourceCode: loaded.hasSourceCode,
          })
        : null;

      let data = analysisCacheKey ? await getCachedProjectAnalysis(analysisCacheKey) : null;
      if (data) {
        latestState = { ...latestState, stage: 'done', percent: 100 };
        setUploadProgress(latestState);
        setAiProgress({
          ...INITIAL_AI_PROGRESS,
          phase: 'done',
          percent: 100,
          statusHint: 'نتیجه تحلیل ذخیره‌شده محلی با سرعت بالا بازیابی شد.',
        });
      } else {
        const digest = buildProjectDigestForAI(
          loaded.graph,
          loaded.indexedFilePaths ?? Array.from(loaded.sourceFiles.keys()),
          selectedLevel
        );

        const controller = new AbortController();
        analysisAbortRef.current = controller;

        data = await uploadProjectDigestWithProgress(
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
          },
          controller.signal
        );

        if (analysisCacheKey) {
          void setCachedProjectAnalysis(analysisCacheKey, data);
        }
      }

      setBundle(loaded);
      setAnalysis(data);
      setStagedProject(null);
      setExcludedPaths(new Set());
      setActiveTab('overview');
    } catch (err) {
      pipelineFailed = true;
      latestState = { ...latestState, stage: 'error' };
      setUploadProgress(latestState);
      setErrorMessage(err instanceof Error ? err.message : 'خطا در خواندن یا تحلیل پوشه پروژه');
      setActiveTab('opener');
    } finally {
      analysisAbortRef.current = null;
      pipelineRunningRef.current = false;
      setIsLoading(false);
    }
  };

  const handleCancelAnalysis = () => {
    analysisAbortRef.current?.abort();
  };

  const handleCancelStagedProject = () => {
    if (pipelineRunningRef.current) return;
    setStagedProject(null);
    setExcludedPaths(new Set());
    setErrorMessage(null);
  };

  const handleAppendFeatures = (incoming: ProjectFeature[]): number => {
    if (!analysis || !bundle || incoming.length === 0) return 0;
    const { merged, addedCount } = mergeDiscoveredFeatures(analysis.features, incoming);
    if (addedCount === 0) return 0;
    const updatedAnalysis: ProjectAnalysisResponse = {
      ...analysis,
      features: merged,
    };
    setAnalysis(updatedAnalysis);
    if (bundle.cacheFingerprint) {
      const analysisCacheKey = buildAnalysisCacheKey({
        fingerprint: bundle.cacheFingerprint,
        provider: activeProviderConfig.provider,
        baseUrl: activeProviderConfig.baseUrl,
        model: activeProviderConfig.model,
        reasoningLevel,
        hasSourceCode: bundle.hasSourceCode,
      });
      void setCachedProjectAnalysis(analysisCacheKey, updatedAnalysis);
    }
    return addedCount;
  };

  const handleFolderInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    stageFolderFromPicker(files);
    e.target.value = '';
  };

  const handleFolderDrop = async (dataTransfer: DataTransfer) => {
    await stageFolderFromDrop(dataTransfer);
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
          stagedProject={stagedProject}
          excludedPaths={excludedPaths}
          onChangeReasoningLevel={setReasoningLevel}
          onTriggerFolderPicker={triggerFolderPicker}
          onFolderDrop={handleFolderDrop}
          onChangeExcludedPaths={setExcludedPaths}
          onStartStagedAnalysis={handleStartStagedAnalysis}
          onCancelStagedProject={handleCancelStagedProject}
          onCancelAnalysis={handleCancelAnalysis}
        />
      ) : activeTab === 'overview' ? (
        <OverviewStoryPlayer
          bundle={bundle}
          analysis={analysis}
          voice={resolveVoiceForProvider(voice, activeProviderConfig.provider)}
          providerConfig={activeProviderConfig}
          geminiApiKey={providerDrafts.configs.gemini.apiKey}
          onChangeVoice={setVoice}
          onGoToFeatures={() => setActiveTab('walkthrough')}
        />
      ) : (
        <FeatureWalkthroughStudio
          bundle={bundle}
          analysis={analysis}
          voice={resolveVoiceForProvider(voice, activeProviderConfig.provider)}
          reasoningLevel={reasoningLevel}
          providerConfig={activeProviderConfig}
          geminiApiKey={providerDrafts.configs.gemini.apiKey}
          isDark={theme === 'dark'}
          onChangeVoice={setVoice}
          onOpenOverviewStory={() => setActiveTab('overview')}
          onAppendFeatures={handleAppendFeatures}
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
          setVoice((prev) => resolveVoiceForProvider(prev, nextDrafts.activeProvider));
        }}
      />
    </div>
  );
}
