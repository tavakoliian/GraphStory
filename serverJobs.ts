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
  domains: string[];
  rankedFiles: DigestRankedFileEntry[];
  keyEdges: Array<{ from: string; to: string; label: string }>;
  featureSeeds: Array<{
    id: string;
    kind: string;
    domain: string;
    entryNodeId: string;
    entryFile: string;
    label: string;
  }>;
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
    domain?: string;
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

function getClusterKeyForFile(entry: DigestRankedFileEntry): string {
  if (typeof entry.community === "number") return `c:${entry.community}`;
  if (entry.domain && entry.domain !== "root") return `d:${entry.domain}`;
  const norm = String(entry.file || "").replace(/\\/g, "/").replace(/^\.\//, "");
  const parts = norm.split("/").filter(Boolean);
  if (parts.length <= 1) return "d:root";
  return `d:${parts.slice(0, Math.min(2, parts.length - 1)).join("/")}`;
}

/**
 * Splits a compacted digest's ranked files into balanced cluster-aware chunks
 * (grouped by Graphify community or domain folder) so multi-file features stay
 * together inside the same Map chunk.
 */
export function splitDigestIntoChunks(
  digest: DigestLike,
  options?: { maxFilesPerChunk?: number; maxChunks?: number }
): DigestChunk[] {
  const files = Array.isArray(digest.rankedFiles) ? digest.rankedFiles : [];
  if (files.length === 0) return [];

  const maxFilesPerChunk = Math.max(12, options?.maxFilesPerChunk ?? 24);
  const maxChunks = Math.max(2, options?.maxChunks ?? 6);
  const targetChunks = Math.min(maxChunks, Math.max(2, Math.ceil(files.length / maxFilesPerChunk)));
  const allEdges = Array.isArray(digest.keyEdges) ? digest.keyEdges : [];
  const allSeeds = Array.isArray(digest.featureSeeds) ? digest.featureSeeds : [];

  // Group files by community/domain cluster so related files land in the same chunk
  const clusterMap = new Map<string, DigestRankedFileEntry[]>();
  for (const f of files) {
    const key = getClusterKeyForFile(f);
    const list = clusterMap.get(key) ?? [];
    list.push(f);
    clusterMap.set(key, list);
  }

  // Sort clusters largest-first for balanced greedy bin packing
  const sortedClusters = Array.from(clusterMap.values()).sort((a, b) => b.length - a.length);
  const buckets: DigestRankedFileEntry[][] = Array.from({ length: targetChunks }, () => []);

  for (const cluster of sortedClusters) {
    if (cluster.length <= Math.ceil(files.length / targetChunks) + 4) {
      // Assign whole cluster to the currently smallest bucket
      let minIdx = 0;
      for (let i = 1; i < buckets.length; i++) {
        if (buckets[i].length < buckets[minIdx].length) minIdx = i;
      }
      buckets[minIdx].push(...cluster);
    } else {
      // Very large single cluster: spread its files across smallest buckets cleanly
      for (const file of cluster) {
        let minIdx = 0;
        for (let i = 1; i < buckets.length; i++) {
          if (buckets[i].length < buckets[minIdx].length) minIdx = i;
        }
        buckets[minIdx].push(file);
      }
    }
  }

  const chunks: DigestChunk[] = [];
  for (const slice of buckets) {
    if (slice.length === 0) continue;
    const nodeIds = new Set<string>();
    const fileSet = new Set<string>();
    const domainSet = new Set<string>();

    for (const f of slice) {
      fileSet.add(f.file);
      if (f.domain && f.domain !== "root") domainSet.add(f.domain);
      for (const s of f.symbols ?? []) {
        if (s?.id) nodeIds.add(s.id);
      }
    }

    // Prioritize intra-chunk edges first, then cross-chunk boundary edges
    const intraEdges: Array<{ from: string; to: string; label: string }> = [];
    const crossEdges: Array<{ from: string; to: string; label: string }> = [];
    for (const e of allEdges) {
      const hasFrom = nodeIds.has(e.from);
      const hasTo = nodeIds.has(e.to);
      if (hasFrom && hasTo) {
        intraEdges.push(e);
      } else if (hasFrom || hasTo) {
        crossEdges.push(e);
      }
    }
    const chunkEdges = [...intraEdges, ...crossEdges].slice(0, 80);

    const chunkSeeds = allSeeds
      .filter((seed) => fileSet.has(seed.entryFile) || (seed.entryNodeId && nodeIds.has(seed.entryNodeId)))
      .map((s) => ({
        id: s.id,
        kind: s.kind,
        domain: s.domain,
        entryNodeId: s.entryNodeId,
        entryFile: s.entryFile,
        label: s.label,
      }));

    chunks.push({
      index: chunks.length,
      total: 0,
      domains: Array.from(domainSet).slice(0, 8),
      rankedFiles: slice,
      keyEdges: chunkEdges,
      featureSeeds: chunkSeeds,
    });
  }

  for (const c of chunks) {
    c.total = chunks.length;
  }
  return chunks;
}

export function buildMapChunkPrompt(
  projectName: string,
  chunk: DigestChunk,
  maxCandidates = 6
): string {
  const fileLines = chunk.rankedFiles.map((f) => {
    const syms = (f.symbols ?? []).map((s) => `${s.id}:${s.label}(${s.degree ?? 1})`).join(", ");
    const meta = f.entryKind ? ` [${f.entryKind}]` : "";
    return `${f.file}${meta} => ${syms}`;
  });
  const edgeLines = chunk.keyEdges.map((e) => `${e.from} -[${e.label}]-> ${e.to}`);
  const seedLines = (chunk.featureSeeds ?? []).map((s) => {
    const idPart = s.entryNodeId ? `${s.entryNodeId}@` : "";
    return `- [${s.kind}/${s.domain}] ${idPart}${s.entryFile} (${s.label})`;
  });

  return [
    `تحلیل بخش ${chunk.index + 1} از ${chunk.total} برای پروژه «${projectName || "نامشخص"}».`,
    chunk.domains.length > 0 ? `دامنه‌های اصلی این بخش: ${chunk.domains.join(", ")}` : "",
    "نقش تو استخراج تمام قابلیت‌های واقعی و متمایز این زیرمجموعه از فایل‌های پروژه است تا هیچ ماژول کوچکی در مرحله ترکیب نهایی گم نشود.",
    "فقط JSON معتبر مطابق schema برگردان:",
    "- moduleSummary: ۱ تا ۲ جمله فارسی درباره مسئولیت اصلی این بخش و ارتباط آن با سایر لایه‌ها",
    `- candidateFeatures: فهرست ۲ تا ${maxCandidates} قابلیت واقعی مهم و متمایز در همین بخش با idهای کوتاه گره (مثل n1, n2) و مسیر فایل واقعی. هرگز دو قابلیت متفاوت را در یک عنوان مبهم ادغام نکن.`,
    seedLines.length > 0 ? `\nFEATURE_SEEDS (نقاط ورود واقعی شناسایی‌شده در همین بخش):\n${seedLines.join("\n")}` : "",
    "",
    "RANKED_FILES (file [kind] => id:symbol(deg)):",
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
      ? params.compactedDigest.rankedFiles.slice(0, 60)
      : [],
    keyEdges: Array.isArray(params.compactedDigest.keyEdges)
      ? params.compactedDigest.keyEdges.slice(0, 100)
      : [],
    featureSeeds: Array.isArray(params.compactedDigest.featureSeeds)
      ? params.compactedDigest.featureSeeds.slice(0, 28)
      : [],
    sampleIndexedPaths: [],
  };

  const chunkBlocks = params.chunkSummaries.map((cs) => {
    const featLines = cs.candidateFeatures
      .map(
        (f) =>
          `  * ${f.title} [${f.category}] | entry=${f.entryNodeId}@${f.entryFile} | files=${f.involvedFiles.slice(0, 5).join(",")} | nodes=${f.involvedNodeIds.slice(0, 6).join(",")} | ${f.summary}`
      )
      .join("\n");
    return `CHUNK ${cs.chunkIndex + 1}: ${cs.moduleSummary}\n${featLines}`;
  });

  const totalCandidates = params.chunkSummaries.reduce(
    (sum, cs) => sum + cs.candidateFeatures.length,
    0
  );

  return [
    "شما یک معمار ارشد نرم‌افزار و قصه‌گوی فنی هستید که نتایج تحلیل بخش‌بندی‌شده یک پروژه بزرگ را به یک گزارش منسجم فارسی تبدیل می‌کنید.",
    `راهنمای پلن انتخاب‌شده (${params.planTitle} - ${params.planLevelLabel}): ${params.planSystemHint}`,
    `۱. یک داستان کلی و روان (overviewStoryScript) مخصوص تبدیل به صدا بنویسید (بدون مارک‌داون/بکتیک، حدود ${params.storyWordRange}).`,
    `۲. فصل‌های داستان را در ${params.chaptersRange} دسته‌بندی کنید (overviewChapters).`,
    `۳. با ترکیب و حذف صرفاً موارد واقعاً تکراری از بین ${totalCandidates} کاندیدای پایین، ${params.featuresRange} استخراج کنید (features).`,
    "   - از هر بخش (CHUNK) حداقل یک قابلیت واقعی متمایز را حفظ کن تا هیچ ماژول فرعی (مثل تنظیمات، اعلان، گزارش، cron یا ادمین) حذف نشود.",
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
