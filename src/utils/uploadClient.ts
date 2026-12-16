import type { ProjectAnalysisResponse } from '../types/graphify';
import {
  calculateTransferSpeedBps,
  computeAnalyzingProgress,
  computeEtaSeconds,
  computeUploadingProgress,
  type UploadProgressState,
} from './uploadProgress';

export async function measureDownloadSpeedBps(): Promise<number> {
  try {
    const start = performance.now();
    const res = await fetch('/api/network-probe', { cache: 'no-store' });
    if (!res.ok) return 0;
    const buffer = await res.arrayBuffer();
    const elapsedMs = performance.now() - start;
    return calculateTransferSpeedBps(buffer.byteLength, elapsedMs);
  } catch {
    const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
    if (conn?.downlink && Number.isFinite(conn.downlink)) {
      return Math.round((conn.downlink * 1_000_000) / 8);
    }
    return 0;
  }
}

export async function measureUploadSpeedBps(): Promise<number> {
  try {
    const probeBytes = new Uint8Array(16 * 1024);
    const start = performance.now();
    const res = await fetch('/api/network-probe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: probeBytes,
      cache: 'no-store',
    });
    if (!res.ok) return 0;
    await res.json();
    const elapsedMs = performance.now() - start;
    return calculateTransferSpeedBps(probeBytes.byteLength, elapsedMs);
  } catch {
    return 0;
  }
}

export function uploadProjectDigestWithProgress(
  payloadObject: { digest: unknown; hasSourceCode: boolean },
  initialState: UploadProgressState,
  onProgress: (next: UploadProgressState) => void
): Promise<ProjectAnalysisResponse> {
  const payloadString = JSON.stringify(payloadObject);
  const payloadTotalBytes = new Blob([payloadString]).size;

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/analyze-project', true);
    xhr.setRequestHeader('Content-Type', 'application/json');

    let currentState: UploadProgressState = {
      ...initialState,
      stage: 'uploading',
      percent: 30,
      uploadPercent: 0,
      uploadedBytes: 0,
      totalUploadBytes: payloadTotalBytes,
      remainingUploadBytes: payloadTotalBytes,
      etaSeconds: null,
    };
    onProgress(currentState);

    const uploadStartedAt = performance.now();
    let downloadStartedAt: number | null = null;
    let analyzeStartedAt: number | null = null;
    let analyzeTimer: number | null = null;

    const clearAnalyzeTimer = () => {
      if (analyzeTimer !== null) {
        window.clearInterval(analyzeTimer);
        analyzeTimer = null;
      }
    };

    const emit = (patch: Partial<UploadProgressState>) => {
      currentState = { ...currentState, ...patch };
      onProgress(currentState);
    };

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : payloadTotalBytes;
      const loaded = Math.min(total, event.loaded);
      const elapsedMs = performance.now() - uploadStartedAt;
      const speedBps = calculateTransferSpeedBps(loaded, elapsedMs);
      const calc = computeUploadingProgress(loaded, total);
      emit({
        stage: 'uploading',
        percent: calc.overallPercent,
        uploadPercent: calc.uploadPercent,
        uploadedBytes: loaded,
        totalUploadBytes: total,
        remainingUploadBytes: calc.remainingBytes,
        uploadSpeedBps: speedBps || currentState.uploadSpeedBps,
        etaSeconds: computeEtaSeconds(calc.remainingBytes, speedBps),
      });
    };

    xhr.upload.onload = () => {
      const elapsedMs = performance.now() - uploadStartedAt;
      const finalUploadSpeed =
        currentState.uploadSpeedBps > 0
          ? currentState.uploadSpeedBps
          : calculateTransferSpeedBps(payloadTotalBytes, elapsedMs);

      analyzeStartedAt = performance.now();
      emit({
        stage: 'analyzing',
        percent: 65,
        uploadPercent: 100,
        uploadedBytes: payloadTotalBytes,
        totalUploadBytes: payloadTotalBytes,
        remainingUploadBytes: 0,
        uploadSpeedBps: finalUploadSpeed,
        etaSeconds: 0,
      });

      clearAnalyzeTimer();
      analyzeTimer = window.setInterval(() => {
        if (analyzeStartedAt === null || currentState.stage !== 'analyzing') return;
        const pct = computeAnalyzingProgress(performance.now() - analyzeStartedAt);
        emit({ percent: pct });
      }, 350);
    };

    xhr.onreadystatechange = () => {
      if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED) {
        downloadStartedAt = performance.now();
      }
    };

    xhr.onprogress = (event) => {
      clearAnalyzeTimer();
      if (downloadStartedAt === null) {
        downloadStartedAt = performance.now();
      }
      const elapsedMs = performance.now() - downloadStartedAt;
      const measuredDlSpeed = calculateTransferSpeedBps(event.loaded, elapsedMs);
      const dlRatio =
        event.lengthComputable && event.total > 0
          ? Math.min(1, event.loaded / event.total)
          : 0.5;
      emit({
        stage: 'downloading',
        percent: Math.max(currentState.percent, Math.round(90 + dlRatio * 9)),
        downloadedBytes: event.loaded,
        downloadSpeedBps:
          measuredDlSpeed > 0 ? measuredDlSpeed : currentState.downloadSpeedBps,
      });
    };

    xhr.onload = () => {
      clearAnalyzeTimer();
      let data: Record<string, unknown> = {};
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch {
        // Handled below
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        const msg =
          typeof data.error === 'string' && data.error
            ? data.error
            : 'خطا در تحلیل گراف پروژه با جمینای';
        emit({ stage: 'error' });
        reject(new Error(msg));
        return;
      }

      emit({
        stage: 'done',
        percent: 100,
        uploadPercent: 100,
        remainingUploadBytes: 0,
        etaSeconds: 0,
      });
      resolve(data as unknown as ProjectAnalysisResponse);
    };

    xhr.onerror = () => {
      clearAnalyzeTimer();
      emit({ stage: 'error' });
      reject(new Error('خطای شبکه هنگام آپلود و ارتباط با سرور'));
    };

    xhr.onabort = () => {
      clearAnalyzeTimer();
      emit({ stage: 'error' });
      reject(new Error('فرایند آپلود لغو شد.'));
    };

    xhr.send(payloadString);
  });
}
