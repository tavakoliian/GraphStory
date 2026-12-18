import type { ProjectAnalysisResponse } from '../types/graphify';
import type { AiProviderConfig } from './aiProviderSettings';
import type { ReasoningLevel } from './reasoningPlans';
import {
  INITIAL_AI_PROGRESS,
  calculateTransferSpeedBps,
  computeEtaSeconds,
  computeUploadingProgress,
  type AiAnalysisProgressState,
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
  payloadObject: {
    digest: unknown;
    hasSourceCode: boolean;
    reasoningLevel: ReasoningLevel;
    providerConfig: AiProviderConfig;
  },
  initialState: UploadProgressState,
  onUploadProgress: (next: UploadProgressState) => void,
  onAiProgress: (next: AiAnalysisProgressState) => void
): Promise<ProjectAnalysisResponse> {
  const payloadString = JSON.stringify(payloadObject);
  const payloadTotalBytes = new Blob([payloadString]).size;
  const providerLabel =
    payloadObject.providerConfig?.provider === 'openai'
      ? 'OpenAI'
      : payloadObject.providerConfig?.provider === 'anthropic'
        ? 'Anthropic'
        : 'جمینای';

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/analyze-project', true);
    xhr.timeout = 290_000;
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
    onUploadProgress(currentState);

    let currentAi: AiAnalysisProgressState = { ...INITIAL_AI_PROGRESS };
    const uploadStartedAt = performance.now();
    let downloadStartedAt: number | null = null;
    let processedOffset = 0;
    let lineBuffer = '';
    let finalResult: ProjectAnalysisResponse | null = null;
    let streamError: string | null = null;

    const emitUpload = (patch: Partial<UploadProgressState>) => {
      currentState = { ...currentState, ...patch };
      onUploadProgress(currentState);
    };

    const emitAi = (next: AiAnalysisProgressState) => {
      currentAi = next;
      onAiProgress(currentAi);
    };

    const processStreamText = (flushAll = false) => {
      const responseText = xhr.responseText || '';
      if (responseText.length > processedOffset) {
        lineBuffer += responseText.slice(processedOffset);
        processedOffset = responseText.length;
      }

      const lines = lineBuffer.split('\n');
      if (!flushAll) {
        lineBuffer = lines.pop() ?? '';
      } else {
        lineBuffer = '';
      }

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        try {
          const msg = JSON.parse(trimmed) as {
            type?: string;
            snapshot?: AiAnalysisProgressState;
            data?: ProjectAnalysisResponse;
            error?: string;
            projectTitle?: string;
          };
          if (msg.type === 'progress' && msg.snapshot) {
            emitAi(msg.snapshot);
          } else if (msg.type === 'result' && msg.data) {
            finalResult = msg.data;
            emitAi({
              ...currentAi,
              phase: 'done',
              percent: 100,
            });
          } else if (msg.type === 'error') {
            streamError = msg.error || `خطا در تحلیل گراف پروژه با ${providerLabel}`;
          } else if (!msg.type && typeof msg.projectTitle === 'string') {
            // Fallback for plain JSON response
            finalResult = msg as unknown as ProjectAnalysisResponse;
          }
        } catch {
          // Wait for complete line or handle in final onload check
        }
      }
    };

    xhr.upload.onprogress = (event) => {
      const total = event.lengthComputable && event.total > 0 ? event.total : payloadTotalBytes;
      const loaded = Math.min(total, event.loaded);
      const elapsedMs = performance.now() - uploadStartedAt;
      const speedBps = calculateTransferSpeedBps(loaded, elapsedMs);
      const calc = computeUploadingProgress(loaded, total);
      emitUpload({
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

      // Upload reached 100% — transition stage to 'analyzing' so Upload panel hides and AI panel appears
      emitUpload({
        stage: 'analyzing',
        percent: 100,
        uploadPercent: 100,
        uploadedBytes: payloadTotalBytes,
        totalUploadBytes: payloadTotalBytes,
        remainingUploadBytes: 0,
        uploadSpeedBps: finalUploadSpeed,
        etaSeconds: 0,
      });

      emitAi({
        ...INITIAL_AI_PROGRESS,
        phase: 'connecting',
        percent: 5,
      });
    };

    xhr.onreadystatechange = () => {
      if (xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED && downloadStartedAt === null) {
        downloadStartedAt = performance.now();
      }
    };

    xhr.onprogress = (event) => {
      if (downloadStartedAt === null) {
        downloadStartedAt = performance.now();
      }
      const elapsedMs = performance.now() - downloadStartedAt;
      const measuredDlSpeed = calculateTransferSpeedBps(event.loaded, elapsedMs);
      if (measuredDlSpeed > 0) {
        emitUpload({
          downloadedBytes: event.loaded,
          downloadSpeedBps: measuredDlSpeed,
        });
      }
      processStreamText(false);
    };

    xhr.onload = () => {
      processStreamText(true);

      if (streamError) {
        emitUpload({ stage: 'error' });
        reject(new Error(streamError));
        return;
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        let errorMsg = `خطا در تحلیل گراف پروژه با ${providerLabel}`;
        try {
          const parsedErr = xhr.responseText ? JSON.parse(xhr.responseText) : {};
          if (typeof parsedErr?.error === 'string' && parsedErr.error) {
            errorMsg = parsedErr.error;
          }
        } catch {
          // Ignore parse error on non-JSON body
        }
        emitUpload({ stage: 'error' });
        reject(new Error(errorMsg));
        return;
      }

      if (!finalResult && xhr.responseText) {
        try {
          const direct = JSON.parse(xhr.responseText);
          if (direct && typeof direct.projectTitle === 'string') {
            finalResult = direct as ProjectAnalysisResponse;
          }
        } catch {
          // Ignored
        }
      }

      if (!finalResult) {
        emitUpload({ stage: 'error' });
        reject(new Error(`پاسخ معتبری از استریم ${providerLabel} دریافت نشد.`));
        return;
      }

      emitUpload({ stage: 'done' });
      resolve(finalResult);
    };

    xhr.onerror = () => {
      emitUpload({ stage: 'error' });
      reject(new Error('خطای شبکه هنگام آپلود و ارتباط با سرور'));
    };

    xhr.onabort = () => {
      emitUpload({ stage: 'error' });
      reject(new Error('فرایند آپلود لغو شد.'));
    };

    xhr.ontimeout = () => {
      emitUpload({ stage: 'error' });
      reject(
        new Error(
          `زمان انتظار برای دریافت پاسخ از ${providerLabel} به پایان رسید (Timeout). لطفاً دوباره تلاش کنید یا مدل دیگری را امتحان کنید.`
        )
      );
    };

    xhr.send(payloadString);
  });
}
