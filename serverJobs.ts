import crypto from "node:crypto";
import type { AiStreamProgressSnapshot } from "./serverHelpers.ts";
import {
  formatCompactDigestForPrompt,
  type DigestLike,
  type DigestRankedFileEntry,
} from "./src/utils/digestCompact.ts";
import type { ReasoningLevel } from "./src/utils/reasoningPlans.ts";

export type AnalysisJobStatus = "queued" | "running" | "done" | "error" | "cancelled";
export type AnalysisJobMode = "direct" | "map-reduce";

export interface AnalysisJobRecord<
  TProgress extends { percent: number } = AiStreamProgressSnapshot,
> {
  jobId: string;
  status: AnalysisJobStatus;
  mode: AnalysisJobMode;
  totalChunks: number;
  completedChunks: number;
  provider: string;
  model: string;
  progress: TProgress;
  result?: Record<string, unknown>;
  error?: string;
  createdAt: number;
  updatedAt: number;
  aborted: boolean;
}

export interface DigestChunk {
  index: number;
  total: number;
  rankedFiles: DigestRankedFileEntry[];
  keyEdges: Array<{ from: string; to: string; label: string }>;
}

export interface MapChunkSummary {
  chunkIndex: number;
  moduleSummary: string;
  candidateFeatures: Array<{
    title: string;
    summary: string;
    category: string;
    entryNodeId: string;
    entryFile: string;
    involvedNodeIds: string[];
    involvedFiles: string[];
  }>;
}

const JOB_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_JOBS = 100;

export class InMemoryJobStore<
  TProgress extends { percent: number } = AiStreamProgressSnapshot,
> {
  private readonly jobs = new Map<string, AnalysisJobRecord<TProgress>>();
  private readonly ttlMs: number;
  private readonly maxJobs: number;

  constructor(options?: { ttlMs?: number; maxJobs?: number }) {
    this.ttlMs = options?.ttlMs ?? JOB_TTL_MS;
    this.maxJobs = options?.maxJobs ?? MAX_JOBS;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (now - job.updatedAt > this.ttlMs) {
        this.jobs.delete(id);
      }
    }
    if (this.jobs.size > this.maxJobs) {
      const sorted = Array.from(this.jobs.values()).sort((a, b) => a.updatedAt - b.updatedAt);
      const excess = this.jobs.size - this.maxJobs;
      for (let i = 0; i < excess; i++) {
        this.jobs.delete(sorted[i].jobId);
      }
    }
  }

  createJob(init: {
    mode: AnalysisJobMode;
    totalChunks: number;
    provider: string;
    model: string;
    initialProgress: TProgress;
  }): AnalysisJobRecord<TProgress> {
    this.pruneExpired();
    const now = Date.now();
    const jobId = crypto.randomUUID();
    const record: AnalysisJobRecord<TProgress> = {
      jobId,
      status: "queued",
      mode: init.mode,
      totalChunks: Math.max(1, init.totalChunks),
      completedChunks: 0,
      provider: init.provider,
      model: init.model,
      progress: init.initialProgress,
      createdAt: now,
      updatedAt: now,
      aborted: false,
    };
    this.jobs.set(jobId, record);
    return record;
  }

  getJob(jobId: string): AnalysisJobRecord<TProgress> | null {
    this.pruneExpired();
    return this.jobs.get(jobId) ?? null;
  }

  updateJob(
    jobId: string,
    patch: Partial<Omit<AnalysisJobRecord<TProgress>, "jobId" | "createdAt">>
  ): AnalysisJobRecord<TProgress> | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (patch.progress) {
      const nextPercent = Math.max(job.progress.percent, patch.progress.percent);
      job.progress = { ...patch.progress, percent: nextPercent };
    }
    if (patch.status !== undefined) job.status = patch.status;
    if (patch.mode !== undefined) job.mode = patch.mode;
    if (patch.totalChunks !== undefined) job.totalChunks = patch.totalChunks;
    if (patch.completedChunks !== undefined) job.completedChunks = patch.completedChunks;
    if (patch.result !== undefined) job.result = patch.result;
    if (patch.error !== undefined) job.error = patch.error;
    if (patch.aborted !== undefined) job.aborted = patch.aborted;
    job.updatedAt = Date.now();
    return job;
  }

  cancelJob(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    job.aborted = true;
    if (job.status === "queued" || job.status === "running") {
      job.status = "cancelled";
      job.error = "تحلیل پروژه توسط کاربر متوقف شد.";
    }
    job.updatedAt = Date.now();
    return true;
  }
}

/**
 * Decides whether a project digest is large enough to benefit from multi-stage
 * Map-Reduce chunking instead of a single monolithic LLM prompt.
 */
export function shouldUseMapReduceForDigest(
  digest: DigestLike,
  reasoningLevel: ReasoningLevel
): boolean {
  const rankedCount = Array.isArray(digest.rankedFiles) ? digest.rankedFiles.length : 0;
  const serializedSize = JSON.stringify(digest).length;
  if (rankedCount < 45) return false;
  if (reasoningLevel === "high" && serializedSize >= 16_000) return true;
  return rankedCount >= 60 && serializedSize >= 20_000;
}

/**
 * Splits a compacted digest's ranked files into balanced architectural chunks
 * with induced key edges, bounded by both file count and char budget.
 */
export function splitDigestIntoChunks(
  digest: DigestLike,
  options?: { maxFilesPerChunk?: number; maxChunks?: number }
): DigestChunk[] {
  const files = Array.isArray(digest.rankedFiles) ? digest.rankedFiles : [];
  if (files.length === 0) return [];

  const maxFilesPerChunk = Math.max(12, options?.maxFilesPerChunk ?? 24);
  const maxChunks = Math.max(2, options?.maxChunks ?? 4);
  const targetChunks = Math.min(maxChunks, Math.max(2, Math.ceil(files.length / maxFilesPerChunk)));
  const chunkSize = Math.ceil(files.length / targetChunks);
  const allEdges = Array.isArray(digest.keyEdges) ? digest.keyEdges : [];

  const chunks: DigestChunk[] = [];
  for (let i = 0; i < files.length; i += chunkSize) {
    const slice = files.slice(i, i + chunkSize);
    if (slice.length === 0) continue;
    const nodeIds = new Set<string>();
    for (const f of slice) {
      for (const s of f.symbols ?? []) {
        if (s?.id) nodeIds.add(s.id);
      }
    }
    const chunkEdges = allEdges
      .filter((e) => nodeIds.has(e.from) || nodeIds.has(e.to))
      .slice(0, 60);

    chunks.push({
      index: chunks.length,
      total: 0,
      rankedFiles: slice,
      keyEdges: chunkEdges,
    });
  }

  for (const c of chunks) {
    c.total = chunks.length;
  }
  return chunks;
}

export function buildMapChunkPrompt(
  projectName: string,
  chunk: DigestChunk
): string {
  const fileLines = chunk.rankedFiles.map((f) => {
    const syms = (f.symbols ?? []).map((s) => `${s.id}:${s.label}(${s.degree ?? 1})`).join(", ");
    return `${f.file} => ${syms}`;
  });
  const edgeLines = chunk.keyEdges.map((e) => `${e.from} -[${e.label}]-> ${e.to}`);

  return [
    `تحلیل بخش ${chunk.index + 1} از ${chunk.total} برای پروژه «${projectName || "نامشخص"}».`,
    "نقش تو خلاصه‌سازی دقیق این زیرمجموعه از فایل‌های پروژه برای مرحله ترکیب نهایی است.",
    "فقط JSON معتبر مطابق schema برگردان:",
    "- moduleSummary: ۱ تا ۲ جمله فارسی درباره مسئولیت اصلی این بخش و ارتباط آن با سایر لایه‌ها",
    "- candidateFeatures: فهرست ۲ تا ۴ قابلیت واقعی مهم در همین بخش با idهای کوتاه گره (مثل n1, n2) و مسیر فایل واقعی.",
    "",
    "RANKED_FILES (id:symbol(deg)):",
    fileLines.join("\n"),
    edgeLines.length > 0 ? `\nKEY_EDGES:\n${edgeLines.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildReducePromptFromChunks(params: {
  planTitle: string;
  planLevelLabel: string;
  planSystemHint: string;
  storyWordRange: string;
  chaptersRange: string;
  featuresRange: string;
  hasSourceCode: boolean;
  compactedDigest: DigestLike;
  chunkSummaries: MapChunkSummary[];
}): string {
  const summaryDigest: DigestLike = {
    projectName: params.compactedDigest.projectName,
    totalNodes: params.compactedDigest.totalNodes,
    totalEdges: params.compactedDigest.totalEdges,
    totalSourceFilesIndexed: params.compactedDigest.totalSourceFilesIndexed,
    summaryLines: params.compactedDigest.summaryLines,
    godNodes: params.compactedDigest.godNodes,
    communities: params.compactedDigest.communities,
    surprisingConnections: params.compactedDigest.surprisingConnections,
    rankedFiles: Array.isArray(params.compactedDigest.rankedFiles)
      ? params.compactedDigest.rankedFiles.slice(0, 28)
      : [],
    keyEdges: Array.isArray(params.compactedDigest.keyEdges)
      ? params.compactedDigest.keyEdges.slice(0, 45)
      : [],
    sampleIndexedPaths: [],
  };

  const chunkBlocks = params.chunkSummaries.map((cs) => {
    const featLines = cs.candidateFeatures
      .map(
        (f) =>
          `  * ${f.title} [${f.category}] | entry=${f.entryNodeId}@${f.entryFile} | files=${f.involvedFiles.slice(0, 4).join(",")} | nodes=${f.involvedNodeIds.slice(0, 5).join(",")} | ${f.summary}`
      )
      .join("\n");
    return `CHUNK ${cs.chunkIndex + 1}: ${cs.moduleSummary}\n${featLines}`;
  });

  return [
    "شما یک معمار ارشد نرم‌افزار و قصه‌گوی فنی هستید که نتایج تحلیل بخش‌بندی‌شده یک پروژه بزرگ را به یک گزارش منسجم فارسی تبدیل می‌کنید.",
    `راهنمای پلن انتخاب‌شده (${params.planTitle} - ${params.planLevelLabel}): ${params.planSystemHint}`,
    `۱. یک داستان کلی و روان (overviewStoryScript) مخصوص تبدیل به صدا بنویسید (بدون مارک‌داون/بکتیک، حدود ${params.storyWordRange}).`,
    `۲. فصل‌های داستان را در ${params.chaptersRange} دسته‌بندی کنید (overviewChapters).`,
    `۳. با ترکیب و حذف موارد تکراری از بخش‌های پایین، ${params.featuresRange} واقعی و کلیدی استخراج کنید (features).`,
    "   - entryNodeId و involvedNodeIds باید از idهای کوتاه واقعی (مثل n1, n2) موجود در بخش‌ها یا RANKED_FILES باشند.",
    "   - entryFile و involvedFiles باید مسیر فایل واقعی پروژه باشند.",
    params.hasSourceCode
      ? "توجه: سورس‌کد واقعی کاربر در مرورگر بارگذاری شده و برای تحلیل خط‌به‌خط هر قابلیت استفاده می‌شود."
      : "توجه: کاربر در حالت پیش‌نمایش بدون سورس‌کد کامل است.",
    "",
    "خلاصه تحلیل بخش‌های پروژه (MAP RESULTS):",
    chunkBlocks.join("\n\n"),
    "",
    "نمای کلی فشرده گراف پروژه:",
    formatCompactDigestForPrompt(summaryDigest),
  ].join("\n");
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let cursor = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: count }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}
