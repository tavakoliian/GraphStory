export type UploadStage =
  | 'idle'
  | 'reading'
  | 'uploading'
  | 'analyzing'
  | 'downloading'
  | 'done'
  | 'error';

export interface UploadProgressState {
  stage: UploadStage;
  /** Overall pipeline percentage (0 - 100) */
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
    return { overallPercent: 65, uploadPercent: 100, remainingBytes: 0 };
  }
  const clampedLoaded = Math.min(totalUploadBytes, Math.max(0, uploadedBytes));
  const ratio = clampedLoaded / totalUploadBytes;
  return {
    overallPercent: Math.round(30 + ratio * 35), // 30% -> 65%
    uploadPercent: Math.round(ratio * 100),
    remainingBytes: Math.max(0, totalUploadBytes - clampedLoaded),
  };
}

export function computeAnalyzingProgress(elapsedAnalyzingMs: number): number {
  const seconds = Math.max(0, elapsedAnalyzingMs) / 1000;
  // Asymptotically moves 65% -> 88% while Gemini processes the request
  const increment = 23 * (1 - Math.exp(-seconds / 10));
  return Math.min(88, Math.round(65 + increment));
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
      return 'آپلود کامل شد — در حال تحلیل معماری با هوش مصنوعی...';
    case 'downloading':
      return 'در حال دریافت پاسخ تحلیل از سرور...';
    case 'done':
      return 'آپلود و تحلیل با موفقیت کامل شد';
    case 'error':
      return 'خطا در فرایند آپلود یا تحلیل';
    default:
      return 'آماده انتخاب پوشه';
  }
}
