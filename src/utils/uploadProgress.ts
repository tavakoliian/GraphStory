export type UploadStage =
  | 'idle'
  | 'reading'
  | 'uploading'
  | 'analyzing'
  | 'done'
  | 'error';

export type AiStreamPhase = 'connecting' | 'thinking' | 'generating' | 'done';

export interface AiAnalysisProgressState {
  phase: AiStreamPhase;
  percent: number;
  streamedChars: number;
  elapsedSeconds?: number;
  thinkingCount?: number;
  statusHint?: string;
  projectTitle?: string;
  hasTitle: boolean;
  hasSummary: boolean;
  hasStory: boolean;
  hasChapters: boolean;
  hasFeatures: boolean;
  discoveredFeaturesCount: number;
  discoveredFeatureTitles: string[];
  thoughtHint?: string;
}

export interface FeatureAnalysisProgressState {
  phase: AiStreamPhase;
  percent: number;
  streamedChars: number;
  elapsedSeconds: number;
  thinkingCount: number;
  receiveSpeedBps: number;
  providerLabel?: string;
  model?: string;
  statusHint?: string;
  thoughtHint?: string;
  hasSummary: boolean;
  hasAudioScript: boolean;
  hasSteps: boolean;
  discoveredStepsCount: number;
  discoveredStepTitles: string[];
}

export interface UploadProgressState {
  stage: UploadStage;
  /** Upload phase overall percentage (0 - 100) */
  percent: number;
  /** Upload-only transfer percentage (0 - 100) */
  uploadPercent: number;
  processedFiles: number;
  totalFiles: number;
  uploadedBytes: number;
  totalUploadBytes: number;
  remainingUploadBytes: number;
  downloadedBytes: number;
  uploadSpeedBps: number;
  downloadSpeedBps: number;
  etaSeconds: number | null;
}

export const INITIAL_UPLOAD_PROGRESS: UploadProgressState = {
  stage: 'idle',
  percent: 0,
  uploadPercent: 0,
  processedFiles: 0,
  totalFiles: 0,
  uploadedBytes: 0,
  totalUploadBytes: 0,
  remainingUploadBytes: 0,
  downloadedBytes: 0,
  uploadSpeedBps: 0,
  downloadSpeedBps: 0,
  etaSeconds: null,
};

export const INITIAL_AI_PROGRESS: AiAnalysisProgressState = {
  phase: 'connecting',
  percent: 0,
  streamedChars: 0,
  hasTitle: false,
  hasSummary: false,
  hasStory: false,
  hasChapters: false,
  hasFeatures: false,
  discoveredFeaturesCount: 0,
  discoveredFeatureTitles: [],
};

export const INITIAL_FEATURE_PROGRESS: FeatureAnalysisProgressState = {
  phase: 'connecting',
  percent: 5,
  streamedChars: 0,
  elapsedSeconds: 0,
  thinkingCount: 0,
  receiveSpeedBps: 0,
  hasSummary: false,
  hasAudioScript: false,
  hasSteps: false,
  discoveredStepsCount: 0,
  discoveredStepTitles: [],
};

export function calculateTransferSpeedBps(bytesTransferred: number, elapsedMs: number): number {
  if (!Number.isFinite(bytesTransferred) || bytesTransferred <= 0) return 0;
  const safeSeconds = Math.max(elapsedMs, 10) / 1000;
  return Math.round(bytesTransferred / safeSeconds);
}

export function computeEtaSeconds(remainingBytes: number, speedBps: number): number | null {
  if (!Number.isFinite(remainingBytes) || remainingBytes <= 0) return 0;
  if (!Number.isFinite(speedBps) || speedBps <= 0) return null;
  return Math.max(0, Math.ceil(remainingBytes / speedBps));
}

export function computeReadingProgress(processedFiles: number, totalFiles: number): number {
  if (totalFiles <= 0) return 28;
  const ratio = Math.min(1, Math.max(0, processedFiles / totalFiles));
  return Math.round(4 + ratio * 26); // 4% -> 30%
}

export function computeUploadingProgress(uploadedBytes: number, totalUploadBytes: number): {
  overallPercent: number;
  uploadPercent: number;
  remainingBytes: number;
} {
  if (totalUploadBytes <= 0) {
    return { overallPercent: 100, uploadPercent: 100, remainingBytes: 0 };
  }
  const clampedLoaded = Math.min(totalUploadBytes, Math.max(0, uploadedBytes));
  const ratio = clampedLoaded / totalUploadBytes;
  return {
    overallPercent: Math.round(30 + ratio * 70), // 30% -> 100%
    uploadPercent: Math.round(ratio * 100),
    remainingBytes: Math.max(0, totalUploadBytes - clampedLoaded),
  };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb >= 100 ? Math.round(mb) : mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatTransferSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return 'در حال سنجش...';
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  const kbps = bytesPerSecond / 1024;
  if (kbps < 1024) return `${kbps >= 100 ? Math.round(kbps) : kbps.toFixed(1)} KB/s`;
  const mbps = kbps / 1024;
  return `${mbps >= 100 ? Math.round(mbps) : mbps.toFixed(2)} MB/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null) return 'در حال محاسبه...';
  if (seconds <= 0) return 'تکمیل شده';
  if (seconds < 60) return `${seconds} ثانیه`;
  const mins = Math.floor(seconds / 60);
  const remSec = seconds % 60;
  return remSec > 0 ? `${mins} دقیقه و ${remSec} ثانیه` : `${mins} دقیقه`;
}

export function getUploadStageLabel(stage: UploadStage): string {
  switch (stage) {
    case 'reading':
      return 'در حال خواندن فایل‌های پوشه و حذف پوشه‌های اضافی...';
    case 'uploading':
      return 'در حال آپلود اطلاعات سورس‌کد و گراف به سرور...';
    case 'analyzing':
      return 'آپلود تکمیل شد';
    case 'done':
      return 'فرایند کامل شد';
    case 'error':
      return 'خطا در فرایند آپلود یا تحلیل';
    default:
      return 'آماده انتخاب پوشه';
  }
}

function isRoutineInitialSendHint(hint: string | undefined): boolean {
  if (!hint) return true;
  return /^(?:در حال ارسال درخواست مستقیم به|ارسال مستقیم به)/.test(hint.trim());
}

export function getAiAnalysisStageLabel(ai: AiAnalysisProgressState): string {
  if (ai.phase === 'done') {
    return 'تحلیل معماری با هوش مصنوعی تکمیل شد';
  }
  if (ai.phase === 'connecting') {
    return ai.statusHint || 'در حال برقراری اتصال با سرویس هوش مصنوعی...';
  }
  if (ai.phase === 'thinking') {
    if (ai.statusHint && !isRoutineInitialSendHint(ai.statusHint)) {
      return ai.statusHint;
    }
    const elapsed = ai.elapsedSeconds ?? 0;
    if (elapsed >= 75) {
      return 'در حال جمع‌بندی نهایی و بستن ساختار JSON پاسخ (تحلیل عمیق)...';
    }
    if (elapsed >= 40) {
      return 'مدل در حال تدوین داستان معماری فارسی و استخراج قابلیت‌ها است...';
    }
    if (elapsed >= 15) {
      return 'مدل در حال تحلیل ارتباط فایل‌ها، گره‌های گراف و معماری پروژه است...';
    }
    return ai.statusHint || 'مدل در حال تحلیل معماری و آماده‌سازی خروجی JSON است...';
  }
  if (ai.hasFeatures) {
    return ai.discoveredFeaturesCount > 0
      ? `دریافت قابلیت‌های کلیدی کامل شد (${ai.discoveredFeaturesCount} قابلیت شناسایی شد)...`
      : 'در حال پردازش فهرست قابلیت‌های پروژه...';
  }
  if (ai.hasStory || ai.hasChapters) {
    return 'در حال پردازش داستان صوتی فارسی و فصل‌های معماری...';
  }
  if (ai.hasTitle || ai.hasSummary) {
    return 'در حال تدوین خلاصه معماری پروژه...';
  }
  return 'در حال دریافت پاسخ کامل از هوش مصنوعی...';
}

export function getFeatureAnalysisStageLabel(progress: FeatureAnalysisProgressState): string {
  const provider = progress.providerLabel || 'مدل هوش مصنوعی';
  if (progress.phase === 'done' || progress.percent >= 100) {
    return `تحلیل مسیر کد و توضیحات خط‌به‌خط از ${provider} تکمیل شد`;
  }
  if (progress.phase === 'connecting') {
    return progress.statusHint || `در حال ارسال مستقیم سورس‌کد به ${provider}...`;
  }
  if (progress.phase === 'thinking') {
    if (progress.statusHint && !isRoutineInitialSendHint(progress.statusHint)) {
      return progress.statusHint;
    }
    const elapsed = progress.elapsedSeconds ?? 0;
    if (elapsed >= 60) {
      return `${provider} در حال نهایی‌سازی JSON مسیر اجرا و توضیحات فارسی است...`;
    }
    if (elapsed >= 30) {
      return `${provider} در حال نوشتن روایت آموزشی گام‌ها و توضیحات خط‌به‌خط است...`;
    }
    if (elapsed >= 12) {
      return `${provider} در حال ردیابی زنجیره فراخوانی توابع و جریان داده است...`;
    }
    return (
      progress.statusHint ||
      `${provider} در حال بررسی جریان اجرا و تولید پاسخ مستقیم است...`
    );
  }
  if (progress.hasSteps && progress.discoveredStepsCount > 0) {
    return `پاسخ ${provider} دریافت شد (${progress.discoveredStepsCount} گام آماده نمایش)...`;
  }
  return progress.statusHint || `پاسخ از ${provider} دریافت شد؛ در حال آماده‌سازی...`;
}
