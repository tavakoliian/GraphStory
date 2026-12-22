import type { ProjectAnalysisResponse } from '../types/graphify';
import type { AiProviderConfig } from './aiProviderSettings';
import type { ReasoningLevel } from './reasoningPlans';
import { maybeCompressJsonPayload } from './compression';
import {
  INITIAL_AI_PROGRESS,
  calculateTransferSpeedBps,
  computeEtaSeconds,
  computeUploadingProgress,
  type AiAnalysisProgressState,
  type UploadProgressState,
} from './uploadProgress';

const NETWORK_PROBE_TIMEOUT_MS = 3_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = NETWORK_PROBE_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function measureDownloadSpeedBps(): Promise<number> {
  try {
    const start = performance.now();
    const res = await fetchWithTimeout('/api/network-probe', { cache: 'no-store' });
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
    const res = await fetchWithTimeout('/api/network-probe', {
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

interface JobStatusPayload {
  jobId?: string;
  status?: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  mode?: 'direct' | 'map-reduce';
  totalChunks?: number;
  completedChunks?: number;
  progress?: AiAnalysisProgressState;
  result?: ProjectAnalysisResponse;
  error?: string;
}

const POLL_INTERVAL_MS = 1_000;
const MAX_POLL_DURATION_MS = 12 * 60 * 1_000; // 12 minutes safely across multi-chunk monorepos and Gemini 4 reasoning budgets
const MAX_CONSECUTIVE_POLL_ERRORS = 6;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function pollAnalysisJob(params: {
  jobId: string;
  providerLabel: string;
  onAiProgress: (next: AiAnalysisProgressState) => void;
  onUploadDownloadStats: (bytes: number, speedBps: number) => void;
  signal?: AbortSignal;
}): Promise<ProjectAnalysisResponse> {
  const { jobId, providerLabel, onAiProgress, onUploadDownloadStats, signal } = params;
  const startedAt = performance.now();
  let consecutiveErrors = 0;
  let totalDownloadedBytes = 0;
  let maxPercent = 0;

  while (performance.now() - startedAt < MAX_POLL_DURATION_MS) {
    if (signal?.aborted) {
      void fetch(`/api/analyze-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(
        () => {}
      );
      throw new Error('تحلیل پروژه توسط کاربر لغو شد.');
    }
    try {
      const reqStart = performance.now();
      const res = await fetch(`/api/analyze-jobs/${encodeURIComponent(jobId)}`, {
        cache: 'no-store',
        signal,
      });
      const text = await res.text();
      totalDownloadedBytes += text.length;
      const elapsedMs = Math.max(10, performance.now() - reqStart);
      onUploadDownloadStats(totalDownloadedBytes, calculateTransferSpeedBps(text.length, elapsedMs));

      if (res.status === 404) {
        throw new Error(`شناسه پردازش ${providerLabel} منقضی شد. لطفاً دوباره تلاش کنید.`);
      }
      if (!res.ok) {
        throw new Error(`POLL_HTTP_${res.status}`);
      }

      const data = JSON.parse(text) as JobStatusPayload;
      consecutiveErrors = 0;

      if (data.progress) {
        const nextPercent = Math.max(maxPercent, data.progress.percent ?? 0);
        maxPercent = nextPercent;
        onAiProgress({
          ...data.progress,
          percent: nextPercent,
        });
      }

      if (data.status === 'done' && data.result) {
        onAiProgress({
          ...(data.progress ?? INITIAL_AI_PROGRESS),
          phase: 'done',
          percent: 100,
        });
        return data.result;
      }

      if (data.status === 'error' || data.status === 'cancelled') {
        throw new Error(data.error || `خطا در تحلیل گراف پروژه با ${providerLabel}`);
      }
    } catch (err) {
      if (signal?.aborted) {
        void fetch(`/api/analyze-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(
          () => {}
        );
        throw new Error('تحلیل پروژه توسط کاربر لغو شد.');
      }
      const msg = err instanceof Error ? err.message : '';
      // Re-throw terminal job/server errors immediately
      if (
        msg &&
        !msg.startsWith('POLL_HTTP_') &&
        !/failed to fetch|networkerror|load failed|json/i.test(msg)
      ) {
        throw err;
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
        throw new Error(
          `ارتباط با سرور برای دریافت نتیجه ${providerLabel} چند بار متوالی قطع شد. لطفاً اینترنت خود را بررسی کرده و دوباره تلاش کنید.`
        );
      }
    }

    await sleep(POLL_INTERVAL_MS, signal);
  }

  void fetch(`/api/analyze-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }).catch(
    () => {}
  );
  throw new Error(
    `زمان انتظار برای تکمیل تحلیل پروژه با ${providerLabel} به پایان رسید. لطفاً پلن سریع‌تر یا مدل دیگری انتخاب کنید.`
  );
}

export async function uploadProjectDigestWithProgress(
  payloadObject: {
    digest: unknown;
    hasSourceCode: boolean;
    reasoningLevel: ReasoningLevel;
    providerConfig: AiProviderConfig;
  },
  initialState: UploadProgressState,
  onUploadProgress: (next: UploadProgressState) => void,
  onAiProgress: (next: AiAnalysisProgressState) => void,
  signal?: AbortSignal
): Promise<ProjectAnalysisResponse> {
  const providerLabel =
    payloadObject.providerConfig?.provider === 'openai'
      ? 'OpenAI'
      : payloadObject.providerConfig?.provider === 'anthropic'
        ? 'Anthropic'
        : 'جمینای';

  // Immediately leave the 'reading' (30%) stage before serialization/compression
  // so large project digests never appear stuck on file reading.
  let currentState: UploadProgressState = {
    ...initialState,
    stage: 'uploading',
    percent: 30,
    uploadPercent: 0,
    uploadedBytes: 0,
    totalUploadBytes: 0,
    remainingUploadBytes: 0,
    etaSeconds: null,
  };
  onUploadProgress(currentState);

  const emitUpload = (patch: Partial<UploadProgressState>) => {
    currentState = { ...currentState, ...patch };
    onUploadProgress(currentState);
  };

  if (signal?.aborted) {
    emitUpload({ stage: 'error' });
    throw new Error('فرایند آپلود لغو شد.');
  }

  const payloadString = JSON.stringify(payloadObject);
  const encoded = await maybeCompressJsonPayload(payloadString);
  const payloadTotalBytes = encoded.byteLength;

  if (signal?.aborted) {
    emitUpload({ stage: 'error' });
    throw new Error('فرایند آپلود لغو شد.');
  }

  emitUpload({
    totalUploadBytes: payloadTotalBytes,
    remainingUploadBytes: payloadTotalBytes,
  });

  const jobInit = await new Promise<JobStatusPayload>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/analyze-jobs', true);
    xhr.timeout = 90_000;
    xhr.setRequestHeader('Content-Type', 'application/json');
    if (encoded.compressed) {
      xhr.setRequestHeader('Content-Encoding', 'gzip');
    }

    const uploadStartedAt = performance.now();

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

      onAiProgress({
        ...INITIAL_AI_PROGRESS,
        phase: 'connecting',
        percent: 5,
      });
    };

    xhr.onload = () => {
      let parsed: JobStatusPayload = {};
      try {
        parsed = xhr.responseText ? (JSON.parse(xhr.responseText) as JobStatusPayload) : {};
      } catch {
        parsed = {};
      }

      if (xhr.status < 200 || xhr.status >= 300 || !parsed.jobId) {
        emitUpload({ stage: 'error' });
        reject(new Error(parsed.error || `خطا در شروع صف تحلیل پروژه با ${providerLabel}`));
        return;
      }

      resolve(parsed);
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
          `زمان انتظار برای ارسال اطلاعات به سرور به پایان رسید (Timeout). لطفاً دوباره تلاش کنید.`
        )
      );
    };

    if (signal?.aborted) {
      reject(new Error('فرایند آپلود لغو شد.'));
      return;
    }

    const handleAbort = () => {
      xhr.abort();
    };
    signal?.addEventListener('abort', handleAbort, { once: true });

    xhr.onloadend = () => {
      signal?.removeEventListener('abort', handleAbort);
    };

    xhr.send(encoded.body as XMLHttpRequestBodyInit);
  });

  if (jobInit.mode === 'map-reduce' && (jobInit.totalChunks ?? 0) >= 2) {
    onAiProgress({
      ...INITIAL_AI_PROGRESS,
      phase: 'thinking',
      percent: 8,
      statusHint: `صف پردازش چندمرحله‌ای فعال شد (${jobInit.totalChunks} بخش)...`,
    });
  }

  try {
    const result = await pollAnalysisJob({
      jobId: jobInit.jobId!,
      providerLabel,
      onAiProgress,
      signal,
      onUploadDownloadStats: (bytes, speedBps) => {
        emitUpload({
          downloadedBytes: bytes,
          downloadSpeedBps: speedBps > 0 ? speedBps : currentState.downloadSpeedBps,
        });
      },
    });
    emitUpload({ stage: 'done' });
    return result;
  } catch (err) {
    emitUpload({ stage: 'error' });
    throw err;
  }
}

