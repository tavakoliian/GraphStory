import dotenv from "dotenv";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import {
  extractFriendlyGeminiError,
  extractStreamedAnalysisProgress,
  extractStreamedFeatureProgress,
  formatSourceFilesForPrompt,
  getExpectedAnalysisDurationSeconds,
  inflateGzipBufferSafe,
  normalizeFeatureWalkthroughResult,
  normalizeProjectAnalysisResult,
  repairAndParseJsonObject,
  sanitizeApiKey,
  sanitizeDigestForAI,
  sanitizeFeaturePayload,
  type AiStreamPhase,
  type FeatureStreamProgressSnapshot,
} from "./serverHelpers.ts";
import {
  InMemoryJobStore,
  buildMapChunkPrompt,
  buildReducePromptFromChunks,
  runWithConcurrency,
  shouldUseMapReduceForDigest,
  splitDigestIntoChunks,
  type MapChunkSummary,
} from "./serverJobs.ts";
import {
  checkProviderAndFetchModels,
  formatProviderRuntimeError,
  generateFeatureWalkthroughAcrossProviders,
  normalizeServerProvider,
  resolveProviderExecConfig,
  streamProjectAnalysisAcrossProviders,
  synthesizeSpeechWithOpenAi,
} from "./serverProviders.ts";
import {
  computeFeatureCountRange,
  getReasoningPlan,
  normalizeReasoningLevel,
} from "./src/utils/reasoningPlans.ts";
import {
  compactDigestNodeIds,
  enforceDigestCharBudget,
  expandAnalysisNodeIds,
  formatCompactDigestForPrompt,
  shrinkProjectDigestForAI,
  type DigestLike,
} from "./src/utils/digestCompact.ts";
import {
  deduplicateAndValidateFeatures,
  type NormalizedFeatureCandidate,
} from "./src/utils/featureDiscovery.ts";
import { normalizePathSlashes } from "./src/utils/pathFilter.ts";
import { getSpeakableSpeechChunks, mergeWavBuffers } from "./speechHelpers.ts";

if (fs.existsSync(path.resolve(process.cwd(), ".env.local"))) {
  dotenv.config({ path: ".env.local", override: false, quiet: true });
}
if (fs.existsSync(path.resolve(process.cwd(), ".env"))) {
  dotenv.config({ path: ".env", override: false, quiet: true });
}

const app = express();
const PORT = Number(process.env.PORT || 3000);
const MAX_JSON_BYTES = 25 * 1024 * 1024;
const analysisJobStore = new InMemoryJobStore();
const featureJobStore = new InMemoryJobStore<FeatureStreamProgressSnapshot>();

// Transparently inflate browser-compressed gzip JSON payloads with strict size bounds
app.use(async (req, res, next) => {
  const encoding = String(req.headers["content-encoding"] || "").toLowerCase();
  if (!encoding.includes("gzip")) {
    next();
    return;
  }
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    next();
    return;
  }
  try {
    const chunks: Buffer[] = [];
    let rawLen = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      rawLen += buf.length;
      if (rawLen > MAX_JSON_BYTES) {
        res.status(413).json({ error: "حجم بسته ارسالی بیش از حد مجاز (۲۵ مگابایت) است." });
        return;
      }
      chunks.push(buf);
    }
    const inflated = await inflateGzipBufferSafe(Buffer.concat(chunks, rawLen), MAX_JSON_BYTES);
    const parsedBody = JSON.parse(inflated.toString("utf-8"));
    req.body = parsedBody;
    // Mark as parsed so express.json() skips re-reading the drained stream
    (req as express.Request & { _body?: boolean })._body = true;
    delete req.headers["content-encoding"];
    next();
  } catch (err) {
    const statusCode = (err as { statusCode?: number } | null)?.statusCode;
    const status = statusCode === 413 ? 413 : 400;
    res.status(status).json({
      error:
        err instanceof Error
          ? err.message
          : "پردازش بسته فشرده JSON ارسال‌شده ناموفق بود.",
    });
  }
});

app.use(express.json({ limit: "25mb" }));

function getGeminiApiKey(): string | undefined {
  return sanitizeApiKey(process.env.GEMINI_API_KEY);
}

// Module-scope Gemini clients per @google/genai SDK guidelines
const ai = new GoogleGenAI({
  apiKey: getGeminiApiKey(),
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client for Gemini 3.8 TTS audio generation
const audioAi = new GoogleGenAI({
  apiKey: getGeminiApiKey(),
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

const ALLOWED_VOICES = new Set(["Kore", "Puck", "Charon", "Zephyr", "Fenrir"]);

const NETWORK_PROBE_PAYLOAD = Buffer.alloc(32 * 1024, "g");

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    hasApiKey: Boolean(getGeminiApiKey()),
  });
});

app.get("/api/network-probe", (_req, res) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", String(NETWORK_PROBE_PAYLOAD.length));
  res.send(NETWORK_PROBE_PAYLOAD);
});

app.post(
  "/api/network-probe",
  express.raw({ type: "application/octet-stream", limit: "256kb" }),
  (req, res) => {
    const receivedBytes = Buffer.isBuffer(req.body) ? req.body.length : 0;
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, receivedBytes });
  }
);

app.post("/api/provider/check", async (req, res) => {
  try {
    const execConfig = resolveProviderExecConfig(req.body ?? {}, getGeminiApiKey());
    const result = await checkProviderAndFetchModels({
      provider: execConfig.provider,
      apiKey: execConfig.apiKey,
      baseUrl: execConfig.baseUrl,
      usedServerFallbackKey: execConfig.usedServerFallbackKey,
    });
    res.json({
      ok: true,
      provider: execConfig.provider,
      normalizedBaseUrl: execConfig.baseUrl,
      models: result.models,
      usedServerFallbackKey: result.usedServerFallbackKey,
    });
  } catch (err) {
    const errWithCode = err as Error & { statusCode?: number };
    const status =
      typeof errWithCode.statusCode === "number" && errWithCode.statusCode >= 400
        ? errWithCode.statusCode
        : 400;
    res.status(status).json({
      ok: false,
      error: err instanceof Error ? err.message : "خطا در بررسی اتصال و دریافت مدل‌ها",
    });
  }
});

const PROJECT_ANALYSIS_SCHEMA = {
  type: "object",
  properties: {
    projectTitle: { type: "string" },
    appSummary: { type: "string" },
    architectureHighlight: { type: "string" },
    overviewStoryScript: { type: "string" },
    overviewChapters: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          summary: { type: "string" },
        },
        required: ["title", "summary"],
      },
    },
    features: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          summary: { type: "string" },
          category: { type: "string" },
          entryNodeId: { type: "string" },
          entryFile: { type: "string" },
          involvedNodeIds: {
            type: "array",
            items: { type: "string" },
          },
          involvedFiles: {
            type: "array",
            items: { type: "string" },
          },
          outcomeSummary: { type: "string" },
        },
        required: [
          "id",
          "title",
          "summary",
          "category",
          "entryNodeId",
          "entryFile",
          "involvedNodeIds",
          "involvedFiles",
          "outcomeSummary",
        ],
      },
    },
  },
  required: [
    "projectTitle",
    "appSummary",
    "architectureHighlight",
    "overviewStoryScript",
    "overviewChapters",
    "features",
  ],
};

const MAP_CHUNK_SCHEMA = {
  type: "object",
  properties: {
    moduleSummary: { type: "string" },
    candidateFeatures: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          summary: { type: "string" },
          category: { type: "string" },
          entryNodeId: { type: "string" },
          entryFile: { type: "string" },
          involvedNodeIds: { type: "array", items: { type: "string" } },
          involvedFiles: { type: "array", items: { type: "string" } },
        },
        required: [
          "title",
          "summary",
          "category",
          "entryNodeId",
          "entryFile",
          "involvedNodeIds",
          "involvedFiles",
        ],
      },
    },
  },
  required: ["moduleSummary", "candidateFeatures"],
};

const DISCOVER_MORE_FEATURES_SCHEMA = {
  type: "object",
  properties: {
    features: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          summary: { type: "string" },
          category: { type: "string" },
          entryNodeId: { type: "string" },
          entryFile: { type: "string" },
          involvedNodeIds: { type: "array", items: { type: "string" } },
          involvedFiles: { type: "array", items: { type: "string" } },
          outcomeSummary: { type: "string" },
          domain: { type: "string" },
        },
        required: [
          "id",
          "title",
          "summary",
          "category",
          "entryNodeId",
          "entryFile",
          "involvedNodeIds",
          "involvedFiles",
          "outcomeSummary",
        ],
      },
    },
  },
  required: ["features"],
};

function buildGraphValidationMaps(
  digest: DigestLike,
  aliasToNodeId: Map<string, string>
): {
  validNodeIds: Set<string>;
  nodeIdToFile: Map<string, string>;
  validFiles: Set<string>;
} {
  const validNodeIds = new Set<string>();
  const nodeIdToFile = new Map<string, string>();
  const validFiles = new Set<string>();

  for (const rawId of aliasToNodeId.values()) {
    if (rawId) validNodeIds.add(rawId);
  }
  if (Array.isArray(digest.rankedFiles)) {
    for (const f of digest.rankedFiles) {
      if (f.file) {
        validFiles.add(normalizePathSlashes(f.file).replace(/^\.\//, "").toLowerCase());
      }
      for (const s of f.symbols ?? []) {
        if (s?.id) {
          validNodeIds.add(s.id);
          if (f.file) nodeIdToFile.set(s.id, f.file);
        }
      }
    }
  }
  if (Array.isArray(digest.featureSeeds)) {
    for (const seed of digest.featureSeeds) {
      if (seed.entryFile) {
        validFiles.add(normalizePathSlashes(seed.entryFile).replace(/^\.\//, "").toLowerCase());
      }
      if (seed.entryNodeId) {
        validNodeIds.add(seed.entryNodeId);
        if (seed.entryFile) nodeIdToFile.set(seed.entryNodeId, seed.entryFile);
      }
    }
  }
  if (Array.isArray(digest.sampleIndexedPaths)) {
    for (const p of digest.sampleIndexedPaths) {
      if (typeof p === "string" && p.trim()) {
        validFiles.add(normalizePathSlashes(p).replace(/^\.\//, "").toLowerCase());
      }
    }
  }
  return { validNodeIds, nodeIdToFile, validFiles };
}

function getDynamicFeaturesRangeLabel(
  level: ReturnType<typeof normalizeReasoningLevel>,
  targetDigest: DigestLike
): string {
  const rankedCount = Array.isArray(targetDigest.rankedFiles) ? targetDigest.rankedFiles.length : 0;
  const communityCount = Array.isArray(targetDigest.communities) ? targetDigest.communities.length : 0;
  const seedCount = Array.isArray(targetDigest.featureSeeds) ? targetDigest.featureSeeds.length : 0;
  return computeFeatureCountRange(level, rankedCount, communityCount, seedCount).label;
}

function buildDirectAnalyzePrompt(params: {
  plan: ReturnType<typeof getReasoningPlan>;
  hasSourceCode: boolean;
  targetDigest: DigestLike;
}): string {
  const { plan, hasSourceCode, targetDigest } = params;
  const dynamicFeaturesRange = getDynamicFeaturesRangeLabel(plan.id, targetDigest);
  return [
    "شما یک معمار ارشد نرم‌افزار و قصه‌گوی فنی هستید که پروژه‌های نرم‌افزاری را به زبان فارسی روان، داستانی و آموزشی توضیح می‌دهید.",
    `راهنمای پلن انتخاب‌شده (${plan.title} - ${plan.levelLabel}): ${plan.systemHint}`,
    "بر اساس داده‌های ساختاریافته زیر که از خروجی ابزار Graphify استخراج شده‌اند:",
    `۱. یک داستان کلی و جذاب (overviewStoryScript) به زبان فارسی بنویسید که مخصوص تبدیل به صدا (TTS) باشد؛ بنابراین از علامت‌های مارک‌داون، بکتیک، کدنویسی یا خط تیره تزیینی استفاده نکنید. هرگز متن را به فهرست‌کردن نام فایل‌ها یا نام توابع محدود نکنید؛ به‌جای آن توضیح دهید این اپلیکیشن چه مسئله‌ای را حل می‌کند، هر لایه معماری چرا ساخته شده و درخواست کاربر چگونه از شروع تا نتیجه نهایی پردازش می‌شود (حدود ${plan.storyWordRange}).`,
    `۲. بخش‌های اصلی داستان را در ${plan.chaptersRange} دسته‌بندی کنید (overviewChapters).`,
    `۳. فهرستی از ${dynamicFeaturesRange} استخراج کنید (features — بر اساس FEATURE_SEEDS، routeها، action/loaderها، کنترلرها، jobs، webhooks، سرویس‌ها و هاب‌های گراف). تمام دامنه‌های مختلف پروژه را پوشش دهید و ماژول‌های کوچک‌تر (تنظیمات، اعلان، گزارش، cron یا ادمین) را حذف نکنید. برای هر قابلیت:`,
    "   - id یکتا و انگلیسی کوتاه",
    "   - title فارسی شفاف و کاربردی",
    "   - summary توضیح یک‌خطی فارسی",
    "   - category دسته‌بندی کوتاه فارسی (مثل احراز هویت، مدیریت دوره‌ها، آزمون و ارزیابی، پرداخت، داشبورد)",
    "   - entryNodeId حتماً یکی از idهای کوتاه گره‌ها (مثل n1, n2) در بخش RANKED_FILES یا FEATURE_SEEDS باشد",
    "   - entryFile مسیر فایل ورودی واقعی از بخش RANKED_FILES یا FEATURE_SEEDS",
    "   - involvedNodeIds آرایه‌ای از چند id کوتاه گره مرتبط از بخش RANKED_FILES",
    "   - involvedFiles آرایه‌ای از مسیر فایل‌های مرتبط از بخش RANKED_FILES",
    "   - outcomeSummary خلاصه فارسی نتیجه نهایی اجرای این قابلیت",
    hasSourceCode
      ? "توجه: فایل‌های سورس‌کد واقعی کاربر هم در مرورگر بارگذاری شده‌اند و در مرحله بعد هنگام کلیک روی هر قابلیت برای تحلیل خط‌به‌خط استفاده خواهند شد."
      : "توجه: کاربر فعلاً در حالت پیش‌نمایش بدون سورس‌کد کامل است.",
    "",
    "داده فشرده گراف پروژه:",
    formatCompactDigestForPrompt(targetDigest),
  ].join("\n");
}

function normalizeMapChunkSummary(
  raw: unknown,
  chunkIndex: number,
  maxCandidates = 8
): MapChunkSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as { moduleSummary?: unknown; candidateFeatures?: unknown };
  const moduleSummary = typeof rec.moduleSummary === "string" ? rec.moduleSummary.trim() : "";
  const candidateFeatures = Array.isArray(rec.candidateFeatures)
    ? rec.candidateFeatures
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
        .slice(0, Math.max(4, maxCandidates))
        .map((f) => ({
          title: typeof f.title === "string" ? f.title.trim() : "",
          summary: typeof f.summary === "string" ? f.summary.trim() : "",
          category: typeof f.category === "string" ? f.category.trim() : "عمومی",
          entryNodeId: typeof f.entryNodeId === "string" ? f.entryNodeId.trim() : "",
          entryFile: typeof f.entryFile === "string" ? f.entryFile.trim() : "",
          involvedNodeIds: Array.isArray(f.involvedNodeIds)
            ? f.involvedNodeIds.filter((x): x is string => typeof x === "string")
            : [],
          involvedFiles: Array.isArray(f.involvedFiles)
            ? f.involvedFiles.filter((x): x is string => typeof x === "string")
            : [],
          ...(typeof f.domain === "string" && f.domain.trim() ? { domain: f.domain.trim() } : {}),
        }))
        .filter((f) => f.title && f.entryFile)
    : [];

  if (!moduleSummary && candidateFeatures.length === 0) return null;
  return {
    chunkIndex,
    moduleSummary: moduleSummary || "بخش پردازش‌شده از کدهای پروژه",
    candidateFeatures,
  };
}

// Multi-stage async job queue so huge monorepo analyses never hit HTTP proxy timeouts
app.post("/api/analyze-jobs", (req, res) => {
  try {
    const { digest, hasSourceCode, reasoningLevel, providerConfig } = req.body ?? {};
    if (!digest || typeof digest !== "object") {
      res.status(400).json({ error: "اطلاعات گراف پروژه ارسال نشده است." });
      return;
    }

    const execConfig = resolveProviderExecConfig(providerConfig, getGeminiApiKey());
    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const level = normalizeReasoningLevel(reasoningLevel);
    const plan = getReasoningPlan(level);
    const sanitizedDigest = sanitizeDigestForAI(digest as Record<string, unknown>) as DigestLike;
    // Compact raw Graphify node IDs BEFORE budgeting so long IDs never evict core files
    const { compactedDigest: preBudgetCompacted, aliasToNodeId } = compactDigestNodeIds(sanitizedDigest);
    const compactedDigest = enforceDigestCharBudget(preBudgetCompacted, plan.maxDigestChars);
    const useMapReduce = shouldUseMapReduceForDigest(compactedDigest, level);
    const chunks = useMapReduce
      ? splitDigestIntoChunks(compactedDigest, { maxFilesPerChunk: 24, maxChunks: 6 })
      : [];
    const effectiveMode = chunks.length >= 2 ? "map-reduce" : "direct";

    const job = analysisJobStore.createJob({
      mode: effectiveMode,
      totalChunks: effectiveMode === "map-reduce" ? chunks.length : 1,
      provider: execConfig.provider,
      model: execConfig.model,
      initialProgress: extractStreamedAnalysisProgress(
        "",
        "connecting",
        0,
        undefined,
        0,
        effectiveMode === "map-reduce"
          ? `صف پردازش چندمرحله‌ای فعال شد (${chunks.length} بخش)...`
          : `ارسال مستقیم به ${execConfig.provider === "openai" ? "OpenAI" : execConfig.provider === "anthropic" ? "Anthropic" : "Gemini"}...`
      ),
    });

    res.status(202).json({
      jobId: job.jobId,
      status: job.status,
      mode: job.mode,
      totalChunks: job.totalChunks,
    });

    const startedAt = Date.now();
    const getElapsedSeconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const providerLabel =
      execConfig.provider === "openai"
        ? "OpenAI"
        : execConfig.provider === "anthropic"
          ? "Anthropic"
          : "Gemini";
    const systemInstruction =
      "همیشه فقط خروجی JSON معتبر مطابق schema برگردان. همه متون توضیحی باید به زبان فارسی استاندارد، دقیق، داستانی و قابل فهم باشند و دقیقاً بر پایه فایل‌ها و گره‌های واقعی پروژه استوار باشند.";
    const fallbackName =
      typeof sanitizedDigest.projectName === "string" ? sanitizedDigest.projectName : "";

    // Run detached background analysis so polling survives transient network hiccups
    void (async () => {
      let currentPhase: AiStreamPhase = "thinking";
      let thinkingCount = 0;
      let statusHint = job.progress.statusHint;
      let accumulatedText = "";
      let maxEmittedPercent = job.progress.percent;
      const expectedDurationSeconds =
        getExpectedAnalysisDurationSeconds(level, false) *
        (effectiveMode === "map-reduce" ? Math.min(2.6, 1 + chunks.length * 0.25) : 1);

      const updateJobProgress = (percentOverride?: number, customHint?: string) => {
        if (customHint !== undefined) statusHint = customHint;
        const snap = extractStreamedAnalysisProgress(
          accumulatedText,
          currentPhase,
          thinkingCount,
          undefined,
          getElapsedSeconds(),
          statusHint,
          expectedDurationSeconds
        );
        const rawNext =
          percentOverride !== undefined ? Math.max(snap.percent, percentOverride) : snap.percent;
        const clampedPercent = Math.max(maxEmittedPercent, rawNext);
        maxEmittedPercent = clampedPercent;
        analysisJobStore.updateJob(job.jobId, {
          progress: {
            ...snap,
            percent: clampedPercent,
          },
        });
      };

      const heartbeat = setInterval(() => {
        const live = analysisJobStore.getJob(job.jobId);
        if (!live || live.aborted || live.status !== "running") return;
        if (currentPhase === "thinking") {
          thinkingCount += 1;
        }
        updateJobProgress();
      }, 1000);

      analysisJobStore.updateJob(job.jobId, { status: "running" });

      try {
        const isJobAborted = () => {
          const live = analysisJobStore.getJob(job.jobId);
          return !live || live.aborted;
        };

        let reducePrompt = buildDirectAnalyzePrompt({
          plan,
          hasSourceCode: Boolean(hasSourceCode),
          targetDigest: compactedDigest,
        });
        let reduceRetryPrompt = () =>
          buildDirectAnalyzePrompt({
            plan,
            hasSourceCode: Boolean(hasSourceCode),
            targetDigest: shrinkProjectDigestForAI(compactedDigest, 0.55),
          });

        if (effectiveMode === "map-reduce") {
          let completedChunks = 0;
          const mapLevel = level === "high" ? "high" : level === "medium" ? "medium" : "low";
          const dynamicFeaturesRange = getDynamicFeaturesRangeLabel(level, compactedDigest);
          updateJobProgress(10, `مرحله ۱ از ۲: تحلیل موازی ${chunks.length} خوشه پروژه...`);

          const runSingleMapChunk = async (
            chunkObj: (typeof chunks)[number],
            retryMode = false
          ): Promise<MapChunkSummary | null> => {
            const effectiveChunk = retryMode
              ? {
                  ...chunkObj,
                  rankedFiles: chunkObj.rankedFiles.slice(
                    0,
                    Math.max(10, Math.ceil(chunkObj.rankedFiles.length * 0.7))
                  ),
                  keyEdges: chunkObj.keyEdges.slice(0, 45),
                }
              : chunkObj;
            const mapPrompt = buildMapChunkPrompt(
              fallbackName,
              effectiveChunk,
              plan.maxMapCandidates
            );
            const mapRaw = await streamProjectAnalysisAcrossProviders({
              execConfig,
              defaultAiClient: ai,
              prompt: mapPrompt,
              systemInstruction:
                "فقط JSON معتبر مطابق schema برگردان. توضیحات دقیق فارسی درباره تمام قابلیت‌های واقعی و متمایز همین بخش بنویس.",
              level: retryMode ? "medium" : mapLevel,
              schema: MAP_CHUNK_SCHEMA,
              isAborted: isJobAborted,
              onStartThinking: () => {},
              onThoughtHint: () => {},
              onTextChunk: () => {},
              onStatusHint: (hint) => {
                if (!isJobAborted()) updateJobProgress(undefined, hint);
              },
              streamTimeouts: { fallbackTimeoutMs: retryMode ? 120_000 : 180_000 },
            });
            const repairedMap = repairAndParseJsonObject(mapRaw);
            return normalizeMapChunkSummary(repairedMap, chunkObj.index, plan.maxMapCandidates);
          };

          const chunkSummariesRaw = await runWithConcurrency(chunks, 2, async (chunk) => {
            if (isJobAborted()) return null;
            let normalizedMap: MapChunkSummary | null = null;
            try {
              normalizedMap = await runSingleMapChunk(chunk, false);
            } catch {
              normalizedMap = null;
            }
            // Retry malformed or failed chunk once before dropping it
            if (!normalizedMap && !isJobAborted()) {
              try {
                normalizedMap = await runSingleMapChunk(chunk, true);
              } catch {
                normalizedMap = null;
              }
            }
            completedChunks += 1;
            analysisJobStore.updateJob(job.jobId, { completedChunks });
            const mapPercent = 10 + Math.round((completedChunks / chunks.length) * 42);
            updateJobProgress(
              mapPercent,
              `مرحله ۱ از ۲: بخش ${completedChunks} از ${chunks.length} تحلیل شد...`
            );
            return normalizedMap;
          });

          if (isJobAborted()) return;

          const validSummaries = chunkSummariesRaw.filter(
            (s): s is MapChunkSummary => s !== null
          );
          if (validSummaries.length >= 2) {
            updateJobProgress(56, `مرحله ۲ از ۲: ترکیب ${validSummaries.length} بخش و نگارش داستان معماری...`);
            reducePrompt = buildReducePromptFromChunks({
              planTitle: plan.title,
              planLevelLabel: plan.levelLabel,
              planSystemHint: plan.systemHint,
              storyWordRange: plan.storyWordRange,
              chaptersRange: plan.chaptersRange,
              featuresRange: dynamicFeaturesRange,
              hasSourceCode: Boolean(hasSourceCode),
              compactedDigest,
              chunkSummaries: validSummaries,
            });
            reduceRetryPrompt = () =>
              buildDirectAnalyzePrompt({
                plan,
                hasSourceCode: Boolean(hasSourceCode),
                targetDigest: shrinkProjectDigestForAI(compactedDigest, 0.55),
              });
          } else {
            updateJobProgress(50, `ادامه با تحلیل مستقیم فشرده در ${providerLabel}...`);
          }
        }

        const rawText = await streamProjectAnalysisAcrossProviders({
          execConfig,
          defaultAiClient: ai,
          prompt: reducePrompt,
          systemInstruction,
          level,
          schema: PROJECT_ANALYSIS_SCHEMA,
          isAborted: isJobAborted,
          buildRetryPrompt: reduceRetryPrompt,
          onStatusHint: (hint) => {
            updateJobProgress(undefined, hint);
          },
          onStartThinking: () => {
            currentPhase = "thinking";
            updateJobProgress();
          },
          onThoughtHint: () => {
            currentPhase = "thinking";
            thinkingCount += 1;
            updateJobProgress();
          },
          onTextChunk: (delta) => {
            currentPhase = "generating";
            accumulatedText += delta;
            updateJobProgress();
          },
        });

        if (isJobAborted()) return;

        const finalText = rawText.trim();
        if (!finalText) {
          analysisJobStore.updateJob(job.jobId, {
            status: "error",
            error: "پاسخ متنی از مدل هوش مصنوعی دریافت نشد.",
          });
          return;
        }

        const repaired = repairAndParseJsonObject(finalText);
        const validationMaps = buildGraphValidationMaps(sanitizedDigest, aliasToNodeId);
        const rawParsed = repaired
          ? normalizeProjectAnalysisResult(repaired, fallbackName)
          : null;
        const expanded = rawParsed ? expandAnalysisNodeIds(rawParsed, aliasToNodeId) : null;
        const parsed = expanded
          ? {
              ...expanded,
              features: deduplicateAndValidateFeatures(
                (expanded.features as NormalizedFeatureCandidate[]) ?? [],
                validationMaps
              ),
            }
          : null;

        if (!parsed) {
          analysisJobStore.updateJob(job.jobId, {
            status: "error",
            error: `خروجی مدل ${providerLabel} ساختار JSON کامل و معتبری نداشت یا به‌علت محدودیت توکن نیمه‌کاره ماند. لطفاً مدل دیگری انتخاب کنید یا دوباره تلاش کنید.`,
          });
          return;
        }

        analysisJobStore.updateJob(job.jobId, {
          status: "done",
          completedChunks: job.totalChunks,
          result: parsed as unknown as Record<string, unknown>,
          progress: {
            ...extractStreamedAnalysisProgress(
              finalText,
              "generating",
              thinkingCount,
              undefined,
              getElapsedSeconds(),
              "تحلیل معماری تکمیل شد"
            ),
            percent: 100,
          },
        });
      } catch (err) {
        if (analysisJobStore.getJob(job.jobId)?.aborted) return;
        const friendly = formatProviderRuntimeError(execConfig.provider, err, execConfig.apiKey);
        analysisJobStore.updateJob(job.jobId, {
          status: "error",
          error: friendly.message,
        });
      } finally {
        clearInterval(heartbeat);
      }
    })();
  } catch (err) {
    const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
    res.status(statusCode === 400 ? 400 : 500).json({
      error: err instanceof Error ? err.message : "خطا در ایجاد صف تحلیل پروژه",
    });
  }
});

app.get("/api/analyze-jobs/:jobId", (req, res) => {
  const job = analysisJobStore.getJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: "شناسه پردازش یافت نشد یا منقضی شده است." });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json({
    jobId: job.jobId,
    status: job.status,
    mode: job.mode,
    totalChunks: job.totalChunks,
    completedChunks: job.completedChunks,
    progress: job.progress,
    ...(job.status === "done" && job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
  });
});

app.post("/api/analyze-jobs/:jobId/cancel", (req, res) => {
  const ok = analysisJobStore.cancelJob(req.params.jobId);
  res.json({ ok });
});

app.post("/api/discover-more-features", async (req, res) => {
  let execProvider: "gemini" | "openai" | "anthropic" = "gemini";
  let execApiKey: string | undefined = getGeminiApiKey();

  try {
    const { digest, existingFeatures, reasoningLevel, providerConfig } = req.body ?? {};
    if (!digest || typeof digest !== "object") {
      res.status(400).json({ error: "اطلاعات گراف پروژه ارسال نشده است." });
      return;
    }

    const execConfig = resolveProviderExecConfig(providerConfig, getGeminiApiKey());
    execProvider = execConfig.provider;
    execApiKey = execConfig.apiKey;
    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const level = normalizeReasoningLevel(reasoningLevel);
    const plan = getReasoningPlan(level);
    const sanitizedDigest = sanitizeDigestForAI(digest as Record<string, unknown>) as DigestLike;
    const { compactedDigest: preBudgetCompacted, aliasToNodeId } = compactDigestNodeIds(sanitizedDigest);
    const compactedDigest = enforceDigestCharBudget(preBudgetCompacted, plan.maxDigestChars);

    const existingList = Array.isArray(existingFeatures) ? existingFeatures : [];
    const coveredFiles = new Set<string>();
    const existingLines: string[] = [];
    for (const feat of existingList) {
      if (!feat || typeof feat !== "object") continue;
      const rec = feat as { title?: unknown; entryFile?: unknown; involvedFiles?: unknown };
      const title = typeof rec.title === "string" ? rec.title.trim() : "";
      const entryFile = typeof rec.entryFile === "string" ? rec.entryFile.trim() : "";
      if (entryFile) coveredFiles.add(normalizePathSlashes(entryFile).replace(/^\.\//, "").toLowerCase());
      if (Array.isArray(rec.involvedFiles)) {
        for (const f of rec.involvedFiles) {
          if (typeof f === "string" && f.trim()) {
            coveredFiles.add(normalizePathSlashes(f).replace(/^\.\//, "").toLowerCase());
          }
        }
      }
      if (title) {
        existingLines.push(`- ${title}${entryFile ? ` (${entryFile})` : ""}`);
      }
    }

    const allSeeds = Array.isArray(compactedDigest.featureSeeds) ? compactedDigest.featureSeeds : [];
    const uncoveredSeeds = allSeeds.filter(
      (s) => !coveredFiles.has(normalizePathSlashes(s.entryFile || "").replace(/^\.\//, "").toLowerCase())
    );
    const focusedDigest: DigestLike = {
      ...compactedDigest,
      featureSeeds: uncoveredSeeds.length > 0 ? uncoveredSeeds : allSeeds,
    };

    const prompt = [
      "شما یک معمار ارشد نرم‌افزار هستید که به دنبال قابلیت‌های واقعیِ **کشف‌نشده** در گراف پروژه می‌گردید.",
      `قابلیت‌های زیر قبلاً استخراج شده‌اند و نباید هیچ‌کدام دوباره تکرار یا بازنویسی شوند:`,
      existingLines.length > 0 ? existingLines.join("\n") : "(هنوز قابلیتی ثبت نشده)",
      "",
      "وظیفه تو:",
      "۱. بر اساس بخش‌های پوشش‌داده‌نشده در FEATURE_SEEDS، RANKED_FILES و KEY_EDGES، بین ۳ تا ۸ قابلیت واقعی و متمایزِ **جدید** استخراج کن (features).",
      "۲. روی ماژول‌های حاشیه‌ای یا نادیده‌گرفته‌شده (تنظیمات، اعلان، گزارش‌گیری، ادمین، cron، webhook، CLI، کش، مجوزها، صادرات/واردات داده و مسیرهای API فرعی) تمرکز کن.",
      "۳. اگر هیچ قابلیت واقعی جدیدی باقی نمانده است، آرایه خالی features: [] برگردان. هرگز قابلیت تکراری یا ساختگی نساز.",
      "۴. entryNodeId و involvedNodeIds حتماً از idهای کوتاه واقعی (مثل n1, n2) و مسیر فایل‌ها از RANKED_FILES باشند.",
      "",
      "داده فشرده گراف پروژه:",
      formatCompactDigestForPrompt(focusedDigest),
    ].join("\n");

    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });

    const rawText = await streamProjectAnalysisAcrossProviders({
      execConfig,
      defaultAiClient: ai,
      prompt,
      systemInstruction:
        "فقط JSON معتبر مطابق schema برگردان. همه متون فارسی، دقیق و مبتنی بر فایل‌ها و گره‌های واقعی باشند و هیچ قابلیت تکراری برنگردان.",
      level,
      schema: DISCOVER_MORE_FEATURES_SCHEMA,
      isAborted: () => clientClosed,
      onStartThinking: () => {},
      onThoughtHint: () => {},
      onTextChunk: () => {},
      streamTimeouts: { fallbackTimeoutMs: 90_000 },
    });

    if (clientClosed) {
      if (!res.writableEnded) res.end();
      return;
    }

    const repaired = repairAndParseJsonObject(rawText.trim());
    const rawFeatures = Array.isArray(repaired?.features) ? repaired.features : [];
    const normalizedCandidates: NormalizedFeatureCandidate[] = rawFeatures
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === "object"))
      .map((f, idx) => {
        const title = typeof f.title === "string" ? f.title.trim() : "";
        const summary = typeof f.summary === "string" ? f.summary.trim() : "";
        return {
          id:
            typeof f.id === "string" && f.id.trim()
              ? f.id.trim()
              : `discovered-${existingList.length + idx + 1}`,
          title,
          summary: summary || title,
          category:
            typeof f.category === "string" && f.category.trim() ? f.category.trim() : "قابلیت تکمیلی",
          entryNodeId: typeof f.entryNodeId === "string" ? f.entryNodeId.trim() : "",
          entryFile: typeof f.entryFile === "string" ? f.entryFile.trim() : "",
          involvedNodeIds: Array.isArray(f.involvedNodeIds)
            ? f.involvedNodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
            : [],
          involvedFiles: Array.isArray(f.involvedFiles)
            ? f.involvedFiles.filter((file): file is string => typeof file === "string" && file.trim().length > 0)
            : [],
          outcomeSummary: typeof f.outcomeSummary === "string" ? f.outcomeSummary.trim() : summary,
          ...(typeof f.domain === "string" && f.domain.trim() ? { domain: f.domain.trim() } : {}),
        };
      })
      .filter((f) => f.title.length > 0);

    const expanded = expandAnalysisNodeIds({ features: normalizedCandidates }, aliasToNodeId);
    const validationMaps = buildGraphValidationMaps(sanitizedDigest, aliasToNodeId);
    const validatedNew = deduplicateAndValidateFeatures(
      (expanded.features as NormalizedFeatureCandidate[]) ?? [],
      validationMaps
    ).map((f) => ({
      ...f,
      source: "discovered" as const,
    }));

    res.json({
      features: validatedNew,
      remainingSeedCount: Math.max(0, uncoveredSeeds.length - validatedNew.length),
    });
  } catch (err) {
    const friendly = formatProviderRuntimeError(execProvider, err, execApiKey);
    res.status(friendly.status).json({ error: friendly.message });
  }
});

app.post("/api/analyze-project", async (req, res) => {
  let execProvider: "gemini" | "openai" | "anthropic" = "gemini";
  let execApiKey: string | undefined = getGeminiApiKey();

  try {
    const { digest, hasSourceCode, reasoningLevel, providerConfig } = req.body ?? {};
    if (!digest || typeof digest !== "object") {
      res.status(400).json({ error: "اطلاعات گراف پروژه ارسال نشده است." });
      return;
    }

    execProvider = normalizeServerProvider(
      providerConfig && typeof providerConfig === "object"
        ? (providerConfig as { provider?: unknown }).provider
        : undefined
    );
    const execConfig = resolveProviderExecConfig(providerConfig, getGeminiApiKey());
    execProvider = execConfig.provider;
    execApiKey = execConfig.apiKey;

    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const level = normalizeReasoningLevel(reasoningLevel);
    const plan = getReasoningPlan(level);
    const sanitizedDigest = sanitizeDigestForAI(digest as Record<string, unknown>) as DigestLike;
    const { compactedDigest: preBudgetCompacted, aliasToNodeId } = compactDigestNodeIds(sanitizedDigest);
    const compactedDigest = enforceDigestCharBudget(preBudgetCompacted, plan.maxDigestChars);

    const prompt = buildDirectAnalyzePrompt({
      plan,
      hasSourceCode: Boolean(hasSourceCode),
      targetDigest: compactedDigest,
    });
    const buildRetryPrompt = () =>
      buildDirectAnalyzePrompt({
        plan,
        hasSourceCode: Boolean(hasSourceCode),
        targetDigest: shrinkProjectDigestForAI(compactedDigest, 0.55),
      });

    const projectSchema = PROJECT_ANALYSIS_SCHEMA;

    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });

    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const writeEvent = (payload: Record<string, unknown>) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const startedAt = Date.now();
    const getElapsedSeconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));

    let phase: AiStreamPhase = "connecting";
    let thinkingCount = 0;
    let accumulatedText = "";
    let lastEmitAt = 0;
    let lastFeaturesCount = 0;
    let lastTitleFound = false;
    let lastStoryFound = false;
    let lastThoughtHint: string | undefined;
    let statusHint: string | undefined;
    let maxEmittedPercent = 0;

    const emitProgressSnapshot = (snapshot: ReturnType<typeof extractStreamedAnalysisProgress>) => {
      const clampedPercent = Math.max(maxEmittedPercent, snapshot.percent);
      maxEmittedPercent = clampedPercent;
      writeEvent({
        type: "progress",
        snapshot: {
          ...snapshot,
          percent: clampedPercent,
        },
      });
    };

    emitProgressSnapshot(
      extractStreamedAnalysisProgress("", "connecting", 0, undefined, 0, statusHint)
    );

    const expectedDurationSeconds = getExpectedAnalysisDurationSeconds(level, false);
    const heartbeat = setInterval(() => {
      if (clientClosed || phase === "generating") return;
      if (phase === "thinking") {
        thinkingCount += 1;
      }
      emitProgressSnapshot(
        extractStreamedAnalysisProgress(
          accumulatedText,
          phase,
          thinkingCount,
          lastThoughtHint,
          getElapsedSeconds(),
          statusHint,
          expectedDurationSeconds
        )
      );
    }, 1000);

    let rawText = "";
    try {
      rawText = await streamProjectAnalysisAcrossProviders({
        execConfig,
        defaultAiClient: ai,
        prompt,
        systemInstruction:
          "همیشه فقط خروجی JSON معتبر مطابق schema برگردان. همه متون توضیحی باید به زبان فارسی استاندارد، دقیق، داستانی و قابل فهم باشند و دقیقاً بر پایه فایل‌ها و گره‌های واقعی پروژه استوار باشند.",
        level,
        schema: projectSchema,
        isAborted: () => clientClosed,
        buildRetryPrompt,
        onStatusHint: (hint) => {
          statusHint = hint;
          emitProgressSnapshot(
            extractStreamedAnalysisProgress(
              accumulatedText,
              phase,
              thinkingCount,
              lastThoughtHint,
              getElapsedSeconds(),
              statusHint,
              expectedDurationSeconds
            )
          );
        },
        onStartThinking: () => {
          if (phase === "connecting") {
            phase = "thinking";
            emitProgressSnapshot(
              extractStreamedAnalysisProgress(
                accumulatedText,
                phase,
                thinkingCount,
                lastThoughtHint,
                getElapsedSeconds(),
                statusHint,
                expectedDurationSeconds
              )
            );
          }
        },
        onThoughtHint: (hint) => {
          phase = "thinking";
          thinkingCount += 1;
          if (hint) lastThoughtHint = hint;
          const now = Date.now();
          if (now - lastEmitAt >= 150) {
            lastEmitAt = now;
            emitProgressSnapshot(
              extractStreamedAnalysisProgress(
                accumulatedText,
                phase,
                thinkingCount,
                lastThoughtHint,
                getElapsedSeconds(),
                statusHint,
                expectedDurationSeconds
              )
            );
          }
        },
        onTextChunk: (delta) => {
          phase = "generating";
          statusHint = undefined;
          accumulatedText += delta;
          const snapshot = extractStreamedAnalysisProgress(
            accumulatedText,
            phase,
            thinkingCount,
            lastThoughtHint,
            getElapsedSeconds(),
            statusHint,
            expectedDurationSeconds
          );
          const now = Date.now();
          const milestoneChanged =
            snapshot.discoveredFeaturesCount > lastFeaturesCount ||
            snapshot.hasTitle !== lastTitleFound ||
            snapshot.hasStory !== lastStoryFound;

          if (milestoneChanged || now - lastEmitAt >= 140) {
            lastEmitAt = now;
            lastFeaturesCount = snapshot.discoveredFeaturesCount;
            lastTitleFound = snapshot.hasTitle;
            lastStoryFound = snapshot.hasStory;
            emitProgressSnapshot(snapshot);
          }
        },
      });
    } finally {
      clearInterval(heartbeat);
    }

    if (clientClosed) {
      if (!res.writableEnded) res.end();
      return;
    }

    const finalText = rawText.trim();
    if (!finalText) {
      writeEvent({ type: "error", error: "پاسخ متنی از مدل هوش مصنوعی دریافت نشد." });
      res.end();
      return;
    }

    const repaired = repairAndParseJsonObject(finalText);
    const fallbackName =
      typeof (sanitizedDigest as { projectName?: unknown }).projectName === "string"
        ? ((sanitizedDigest as { projectName?: string }).projectName ?? "")
        : "";
    const validationMaps = buildGraphValidationMaps(sanitizedDigest, aliasToNodeId);
    const rawParsed = repaired ? normalizeProjectAnalysisResult(repaired, fallbackName) : null;
    const expanded = rawParsed ? expandAnalysisNodeIds(rawParsed, aliasToNodeId) : null;
    const parsed = expanded
      ? {
          ...expanded,
          features: deduplicateAndValidateFeatures(
            (expanded.features as NormalizedFeatureCandidate[]) ?? [],
            validationMaps
          ),
        }
      : null;

    if (!parsed) {
      const providerLabel =
        execProvider === "openai" ? "OpenAI" : execProvider === "anthropic" ? "Anthropic" : "Gemini";
      writeEvent({
        type: "error",
        error: `خروجی مدل ${providerLabel} ساختار JSON کامل و معتبری نداشت یا به‌علت محدودیت توکن نیمه‌کاره ماند. لطفاً مدل دیگری انتخاب کنید یا دوباره تلاش کنید.`,
      });
      res.end();
      return;
    }
    writeEvent({
      type: "progress",
      snapshot: {
        ...extractStreamedAnalysisProgress(
          finalText,
          "generating",
          thinkingCount,
          lastThoughtHint,
          getElapsedSeconds(),
          statusHint
        ),
        percent: 100,
      },
    });
    writeEvent({ type: "result", data: parsed });
    res.end();
  } catch (err) {
    const validationStatus = (err as { statusCode?: unknown } | null)?.statusCode;
    if (validationStatus === 400) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.status(400).json({ error: message });
      } else if (!res.writableEnded) {
        res.write(`${JSON.stringify({ type: "error", error: message })}\n`);
        res.end();
      }
      return;
    }
    const friendly = formatProviderRuntimeError(execProvider, err, execApiKey);
    if (!res.headersSent) {
      res.status(friendly.status).json({ error: friendly.message });
    } else if (!res.writableEnded) {
      res.write(`${JSON.stringify({ type: "error", error: friendly.message })}\n`);
      res.end();
    }
  }
});

const FEATURE_WALKTHROUGH_SCHEMA = {
  type: "object",
  properties: {
    featureId: { type: "string" },
    featureTitle: { type: "string" },
    featureGoal: { type: "string" },
    analogy: { type: "string" },
    entryPointSummary: { type: "string" },
    completionSummary: { type: "string" },
    fullAudioScript: { type: "string" },
    steps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          stepIndex: { type: "integer" },
          phase: { type: "string" },
          title: { type: "string" },
          nodeId: { type: "string" },
          fromNodeId: { type: "string" },
          edgeLabel: { type: "string" },
          edgeKind: {
            type: "string",
            enum: ["sequential", "branch", "error", "parallel", "return"],
          },
          layerKind: {
            type: "string",
            enum: ["ui", "api", "validation", "logic", "db", "cache", "external"],
          },
          ioHint: { type: "string" },
          inputsDetail: { type: "string" },
          whatItDoes: { type: "string" },
          challengeSolved: { type: "string" },
          outputsDetail: { type: "string" },
          whyItExists: { type: "string" },
          ifRemovedOrFails: { type: "string" },
          concreteExample: { type: "string" },
          glossary: {
            type: "array",
            items: {
              type: "object",
              properties: {
                term: { type: "string" },
                meaning: { type: "string" },
              },
              required: ["term", "meaning"],
            },
          },
          filePath: { type: "string" },
          symbolName: { type: "string" },
          startLine: { type: "integer" },
          endLine: { type: "integer" },
          codeSnippet: { type: "string" },
          lineExplanations: {
            type: "array",
            items: {
              type: "object",
              properties: {
                lineNumber: { type: "integer" },
                codeLine: { type: "string" },
                explanation: { type: "string" },
                why: { type: "string" },
                role: {
                  type: "string",
                  enum: ["guard", "validation", "transform", "call", "state", "io", "error", "return"],
                },
              },
              required: ["lineNumber", "codeLine", "explanation", "why", "role"],
            },
          },
          narration: { type: "string" },
        },
        required: [
          "stepIndex",
          "phase",
          "title",
          "nodeId",
          "edgeLabel",
          "ioHint",
          "inputsDetail",
          "whatItDoes",
          "challengeSolved",
          "outputsDetail",
          "whyItExists",
          "ifRemovedOrFails",
          "concreteExample",
          "glossary",
          "filePath",
          "symbolName",
          "startLine",
          "endLine",
          "codeSnippet",
          "lineExplanations",
          "narration",
        ],
      },
    },
  },
  required: [
    "featureId",
    "featureTitle",
    "featureGoal",
    "analogy",
    "entryPointSummary",
    "completionSummary",
    "fullAudioScript",
    "steps",
  ],
};

const FEATURE_SYSTEM_INSTRUCTION =
  "فقط JSON ساختاریافته مطابق schema برگردان. تو یک معمار ارشد نرم‌افزار و مربی سخت‌گیر، موشکاف و بسیار باحوصله هستی که قرار است یک قابلیت واقعی را برای کسی که می‌خواهد منطق کد را تا ریشه بفهمد (نه یک خلاصه سطحی بشنود) شرح دهی. توضیح کلی، کوتاه، مبهم یا صرفاً روخوانی نام توابع اکیداً ممنوع است. برای هر گام باید با تکیه بر خودِ کد و متغیرهای واقعی نشان دهی: (۱) دقیقاً چه ورودی‌هایی با چه نام، ساختار و منبعی وارد می‌شوند، (۲) درون بدنه تابع دقیقاً چه مراحل منطقی، شرط‌ها و تبدیل‌های داده‌ای رخ می‌دهد، (۳) چه چالش مهندسی، حالت مرزی (edge case)، خطر یا محدودیت واقعی باعث نوشتن این کد شده و چرا این روش انتخاب شده، (۴) دقیقاً چه خروجی، تغییر وضعیت (state mutation) یا اثر جانبی (DB/cache/network/event) تولید می‌شود و به گام بعدی تحویل داده می‌شود، (۵) اگر حذف شود یا خطا بدهد دقیقاً چه اتفاقی می‌افتد، و (۶) یک مثال عینی و واقعی از تبدیل داده نشان دهی. روایت صوتی (narration) هر گام باید مفصل، داستانی، آموزشی و دقیق باشد (۷ تا ۱۲ جمله فارسی روان، حدود ۱۴۰ تا ۲۳۰ کلمه) تا شنونده بدون نگاه کردن به کد هم بفهمد ورودی چیست، داخل تابع چه می‌گذرد، چرا انجام می‌شود، چه چالشی حل می‌شود و خروجی چیست. برای دیاگرام نیز edgeLabel فارسی کوتاه (هرگز 'calls')، layerKind دقیق و مسیرهای شاخه‌ای/خطای واقعی کد را مشخص کن.";

function prepareFeatureAnalysisInput(body: Record<string, unknown>) {
  const {
    projectName,
    feature,
    subgraphNodes,
    subgraphEdges,
    sourceFiles,
    reasoningLevel,
    diveContext,
  } = body;

  if (!feature || !Array.isArray(subgraphNodes)) {
    return null;
  }

  const level = normalizeReasoningLevel(reasoningLevel);
  const plan = getReasoningPlan(level);

  const sanitized = sanitizeFeaturePayload({
    feature,
    subgraphNodes,
    subgraphEdges: Array.isArray(subgraphEdges) ? subgraphEdges : [],
    sourceFiles,
  });
  const cleanFeature = sanitized.feature as { title?: string; summary?: string };
  const cleanSubgraphNodes = sanitized.subgraphNodes;
  const cleanSubgraphEdges = sanitized.subgraphEdges;
  const cleanSourceFiles = sanitized.sourceFiles;
  const hasRealFiles = Object.keys(cleanSourceFiles).length > 0;

  const rawDive =
    diveContext && typeof diveContext === "object"
      ? (diveContext as Record<string, unknown>)
      : null;
  const isDiveMode = Boolean(
    rawDive && typeof rawDive.symbolName === "string" && rawDive.symbolName.trim()
  );
  const diveSymbol = isDiveMode ? String(rawDive!.symbolName).trim() : "";
  const diveFile = isDiveMode && typeof rawDive!.filePath === "string" ? rawDive!.filePath.trim() : "";
  const diveStart = isDiveMode && typeof rawDive!.startLine === "number" ? Math.max(1, Math.floor(rawDive!.startLine)) : 1;
  const diveEnd = isDiveMode && typeof rawDive!.endLine === "number" ? Math.max(diveStart, Math.floor(rawDive!.endLine)) : diveStart;
  const diveCallerSymbol = isDiveMode && typeof rawDive!.callerSymbol === "string" ? rawDive!.callerSymbol.trim() : "";
  const diveCallerFile = isDiveMode && typeof rawDive!.callerFile === "string" ? rawDive!.callerFile.trim() : "";
  const diveStackPath =
    isDiveMode && Array.isArray(rawDive!.callStackPath)
      ? rawDive!.callStackPath.filter((x): x is string => typeof x === "string" && x.trim().length > 0).slice(0, 8)
      : [];

  const compactNodes = cleanSubgraphNodes.slice(0, 18).map((n: Record<string, unknown>) => ({
    id: n.id,
    label: n.label,
    source_file: n.source_file,
  }));

  const compactEdges = cleanSubgraphEdges
    .filter((e: Record<string, unknown>) => e.label !== "contains")
    .slice(0, 35)
    .map((e: Record<string, unknown>) => ({
      from: e.from,
      to: e.to,
      label: e.label,
    }));

  const stepsTarget = isDiveMode
    ? level === "high"
      ? "۴ تا ۶ گام کاملاً داخلی از بدنه خودِ تابع"
      : "۳ تا ۵ گام کاملاً داخلی از بدنه خودِ تابع"
    : level === "high"
      ? "۵ تا ۷ گام بسیار دقیق و کامل"
      : level === "medium"
        ? "۴ تا ۶ گام کامل و موشکافانه"
        : "۳ تا ۵ گام متمرکز و عمیق";

  const headerLines = isDiveMode
    ? [
        `حالت بررسی عمیق (ورود به داخل تابع — Step Into):`,
        `پروژه: ${typeof projectName === "string" && projectName ? projectName : "نامشخص"}`,
        `تابع هدف: ${diveSymbol} در فایل ${diveFile} (خطوط ${diveStart} تا ${diveEnd})`,
        diveCallerSymbol
          ? `فراخوانی‌شده از: ${diveCallerSymbol}${diveCallerFile ? ` (${diveCallerFile})` : ""}`
          : "",
        diveStackPath.length > 0 ? `مسیر فراخوانی (Call Stack): ${diveStackPath.join(" ← ")}` : "",
        `زمینه قابلیت مادر: ${cleanFeature.title ?? ""}`,
        "",
        `مأموریت بسیار دقیق: الان کاربر دقیقاً **وارد بدنه واقعی تابع ${diveSymbol}** شده است. به هیچ وجه توضیح سطحی مثل «این تابع X را می‌سازد» یا «این تابع کار Y را زمان‌بندی می‌کند» نده! تمام تمرکزت باید روی **آنچه واقعاً درون خطوط ${diveStart} تا ${diveEnd} این تابع می‌گذرد** باشد.`,
        `بدنه واقعی تابع ${diveSymbol} را به ${stepsTarget} تقسیم کن:`,
        "- گام ۱ با phase='entry': امضای تابع، دقیقاً چه ورودی‌ها/پارامترهایی می‌گیرد و چه پیش‌شرط/guardهایی اول تابع چک می‌شود.",
        "- گام‌های میانی با phase='execution': بلوک‌های واقعی منطق داخل بدنه (حلقه‌ها، شرط‌ها، ساخت ساختارهای داده، قفل/هم‌زمانی، فراخوانی توابع داخلی با ذکر آرگومان‌های ارسالی و مسیر خطاها).",
        "- گام آخر با phase='completion': مقدار برگشتی، تغییر وضعیت/اثر جانبی واقعی و خطاهایی که ممکن است به فراخواننده برگردند.",
        `- مهم: در تمام گام‌ها filePath باید '${diveFile}' (یا فایل واقعی مربوط به گره) باشد و startLine/endLine دقیقاً داخل بازه خطوط واقعی ${diveStart} تا ${diveEnd} باشند!`,
      ]
    : [
        `پروژه: ${typeof projectName === "string" && projectName ? projectName : "نامشخص"}`,
        `قابلیت: ${cleanFeature.title ?? ""} — ${cleanFeature.summary ?? ""}`,
        `سطح استدلال (${plan.title}): ${plan.systemHint}`,
        "",
        `یک مسیر گام‌به‌گام و موشکافانه از ورود درخواست تا نتیجه نهایی در ${stepsTarget} طراحی کن:`,
        "- گام ۱ با phase='entry' (ورود درخواست، محل دریافت ورودی‌ها و پیش‌نیازها)، گام‌های میانی با phase='execution' (منطق داخلی، تصمیم‌گیری‌ها، تبدیل داده و تعامل با لایه‌های دیگر به ترتیب دقیق اجرا)، و گام آخر با phase='completion' (خروجی نهایی، ذخیره‌سازی، اثر جانبی و تحویل پاسخ).",
      ];

  const prompt = [
    ...headerLines,
    "",
    "قواعد سخت‌گیرانه آموزشی و روایت‌پردازی عمیق (تخطی از هر مورد ممنوع است):",
    "۱. ممنوعیت مطلق کلی‌گویی و روخوانی نام کد:",
    "   - نمونه بد (ممنوع): «در این گام تابع createService فراخوانی می‌شود و داده‌ها را پردازش می‌کند تا سرویس ساخته شود.»",
    "   - نمونه خوب (الزامی): «این تابع پارامتر project از نوع ساختار پروژه و serviceName را از گام اعتبارسنجی می‌گیرد، ابتدا با بررسی map سرویس‌های فعال مطمئن می‌شود دو کانتینر هم‌نام هم‌زمان ساخته نشوند، سپس پیکربندی پورت‌ها و volumeها را به قالب API داکر تبدیل می‌کند و در صورت نبود image محلی، مسیر دانلود را فعال می‌سازد تا در نهایت شناسه کانتینر تازه ساخته‌شده را به گام بعدی تحویل دهد.»",
    "   - همیشه به نام واقعی پارامترها، فیلدها، شرط‌ها و متغیرهایی که در کد می‌بینی استناد کن؛ هرگز از خودت رفتار ناموجود نساز و اگر بخش کوچکی در فایل برش خورده، صادقانه فقط بر اساس کد و یال‌های واقعی موجود توضیح بده.",
    "۲. سطح کل قابلیت:",
    "   - featureGoal: در ۲ تا ۳ جمله دقیق و قابل‌فهم بنویس این قابلیت چه مشکل واقعی از کاربر یا سیستم را حل می‌کند، چه چیزی را دریافت می‌کند و نتیجه ملموس نهایی چیست.",
    "   - analogy: در ۱ تا ۲ جمله یک تشبیه ملموس و واقعی بنویس که ساختار و چالش اصلی این قابلیت را در ذهن جا بیندازد.",
    "۳. سطح هر گام (تمام این فیلدها اجباری هستند و نباید خالی یا یک‌خطی باشند):",
    "   - inputsDetail (۲ تا ۳ جمله): دقیقاً بگو چه ورودی‌ها/پارامترهایی (با نام، نوع یا شکل داده) وارد این تابع می‌شوند و از کدام گام قبلی، کاربر یا وضعیت/context می‌آیند. اگر پارامتری ندارد اما از state/closure/environment می‌خواند، دقیقاً نام آن منبع را بنویس.",
    "   - whatItDoes (۳ تا ۵ جمله): منطق داخلی بدنه تابع را به ترتیب واقعی اجرا باز کن؛ شرط‌های مهم، حلقه‌ها، تبدیل داده، فراخوانی توابع کمکی، قفل‌ها یا مدیریت خطا را با جزئیات شرح بده.",
    "   - challengeSolved (۲ تا ۳ جمله): دقیقاً چه چالش واقعی مهندسی، حالت مرزی (edge case)، خطر امنیتی، race condition، تداخل منابع یا محدودیت معماری باعث شده نویسنده کد این منطق را این‌گونه بنویسد.",
    "   - whyItExists (۲ جمله): جایگاه این گام در زنجیره کلی چیست و چرا دقیقاً در این نقطه (بعد از گام قبلی و قبل از گام بعدی) اجرا می‌شود.",
    "   - outputsDetail (۲ تا ۳ جمله): دقیقاً چه مقداری برگردانده می‌شود، چه وضعیت‌هایی (حافظه، فایل، دیتابیس، کش یا شبکه) تغییر می‌کنند، چه خطاهایی ممکن است برگردد و چه چیزی به گام بعدی تحویل داده می‌شود.",
    "   - ifRemovedOrFails (۲ جمله): اگر این گام حذف شود، شرطش برعکس شود یا در زمان اجرا خطا بدهد، دقیقاً چه مشکلی برای داده، سیستم یا کاربر اتفاق می‌افتد.",
    "   - concreteExample: یک مثال عینی، واقعی و خوانا از تبدیل داده با مقادیر نمونه بنویس (ورودی واقعی ← پردازش کلیدی ← خروجی واقعی یا خطا).",
    "   - glossary: تا ۴ اصطلاح فنی یا مفهومی مهم این گام را به شکل {term, meaning} در ۱ جمله ساده و روشن تعریف کن.",
    "۴. دیاگرام و جریان: هر nodeId باید دقیقاً یکی از idهای subgraphNodes باشد. اگر کد واقعاً شرط، شاخه جایگزین، مسیر خطا یا فراخوانی موازی دارد، fromNodeId را روی گره والد (یکی از گام‌های قبلی) بگذار و edgeKind را 'branch'، 'error'، 'parallel' یا 'return' بگذار. فیلد edgeLabel باید یک عبارت فعلی فارسی کوتاه باشد (هرگز 'calls' ننویس). layerKind را از (ui, api, validation, logic, db, cache, external) و ioHint را کوتاه و شفاف به شکل «ورودی دقیق ← خروجی دقیق» بنویس.",
    hasRealFiles
      ? "۵. فایل‌های واقعی کد با شماره خط در ادامه آمده‌اند. در هر گام ۶ تا ۱۵ خط پیوسته و کلیدی از کد واقعی را دقیقاً به‌صورت چندخطی (با حفظ کامل خطوط جدید \\n و تورفتگی اصلی و بدون فشرده‌سازی در یک خط) در codeSnippet بگذار (startLine و endLine دقیقاً مطابق شماره خطوط فایل). در lineExplanations برای ۵ تا ۸ خط کلیدی، علاوه بر explanation (۲ جمله دقیق درباره اینکه این خط با چه داده‌ای کار می‌کند، چه شرط یا تبدیلی انجام می‌دهد و چه نتیجه‌ای می‌سازد)، فیلد why (۱ تا ۲ جمله درباره اینکه چرا این خط لازم است و بدون آن یا در حالت مرزی چه رخ می‌دهد) و role (یکی از guard, validation, transform, call, state, io, error, return) را با دقت پر کن."
      : "۵. بدون سورس‌کد واقعی (پیش‌نمایش گراف): یک قطعه کد خوانای چندخطی (۵ تا ۱۰ خط با خطوط جدید \\n واقعی) تولید کن (خط اول کامنت بازسازی) و برای ۴ تا ۶ خط کلیدی، فیلدهای explanation، why و role را مفصل و دقیق پر کن.",
    "۶. روایت صوتی مفصل و داستانی (مهم‌ترین بخش برای شنونده):",
    "   - narration هر گام: **۷ تا ۱۲ جمله فارسی روان، صمیمی، مربی‌گونه و بسیار دقیق (حدود ۱۴۰ تا ۲۳۰ کلمه)** بنویس، کاملاً بدون مارک‌داون، بدون بکتیک، بدون بولت و بدون خواندن خامِ کد مثل خط‌به‌خط علامت‌گذاری. باید به این ترتیب داستان آن گام را کامل تعریف کند: (الف) پیوند کوتاه به گام قبلی و دلیل رسیدن به این تابع، (ب) چه ورودی‌هایی با چه شکلی و از کجا می‌آیند، (پ) درون این تابع به ترتیب چه کارهایی روی داده انجام می‌شود، (ت) چرا این کار لازم است و چه چالش یا حالت مرزی را حل می‌کند، (ث) اگر این بخش نبود یا خطا می‌داد چه پیامدی رخ می‌داد، (ج) چه خروجی یا تغییری تولید می‌شود و چگونه به گام بعدی می‌رسد.",
    "   - fullAudioScript: یک داستان پیوسته، جذاب و بسیار دقیق **۱۰ تا ۱۶ جمله‌ای (حدود ۲۲۰ تا ۳۴۰ کلمه)** بنویس که کل سفر داده از نیاز کاربر، ورودی‌ها، چالش‌های مهم در مسیر، تصمیم‌های کلیدی کد تا نتیجه نهایی را به‌صورت یکپارچه توضیح دهد.",
    "",
    "گره‌های زیرگراف:",
    JSON.stringify(compactNodes),
    "",
    "یال‌های اجرایی زیرگراف:",
    JSON.stringify(compactEdges),
    "",
    hasRealFiles ? "سورس‌کد مرتبط (با شماره خط):" : "",
    hasRealFiles ? formatSourceFilesForPrompt(cleanSourceFiles) : "",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    level,
    prompt,
    cleanSubgraphNodes,
    cleanSubgraphEdges,
  };
}

// Detached async job queue for feature walkthroughs so slow reasoning models never hit proxy timeouts
app.post("/api/feature-jobs", (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const prepared = prepareFeatureAnalysisInput(body);
    if (!prepared) {
      res.status(400).json({ error: "اطلاعات قابلیت یا زیرگراف ارسال نشده است." });
      return;
    }

    const execConfig = resolveProviderExecConfig(body.providerConfig, getGeminiApiKey());
    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const providerLabel =
      execConfig.provider === "openai"
        ? "OpenAI"
        : execConfig.provider === "anthropic"
          ? "Anthropic"
          : "Gemini";

    const job = featureJobStore.createJob({
      mode: "direct",
      totalChunks: 1,
      provider: execConfig.provider,
      model: execConfig.model,
      initialProgress: extractStreamedFeatureProgress({
        partialJson: "",
        phase: "connecting",
        thinkingCount: 0,
        elapsedSeconds: 0,
        receiveSpeedBps: 0,
        providerLabel,
        model: execConfig.model,
      }),
    });

    res.status(202).json({
      jobId: job.jobId,
      status: job.status,
    });

    const startedAt = Date.now();
    const getElapsedSeconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));

    void (async () => {
      let phase: AiStreamPhase = "thinking";
      let accumulatedText = "";
      let statusHint: string | undefined;
      let lastThoughtHint: string | undefined;
      let thinkingCount = 0;
      let firstTextByteAt: number | null = null;
      let maxEmittedPercent = job.progress.percent;
      const expectedDurationSeconds = getExpectedAnalysisDurationSeconds(prepared.level, true);

      const pushProgress = () => {
        const receiveSpeedBps =
          firstTextByteAt !== null && accumulatedText.length > 0
            ? Math.round((accumulatedText.length * 1000) / Math.max(400, Date.now() - firstTextByteAt))
            : 0;
        const snap = extractStreamedFeatureProgress({
          partialJson: accumulatedText,
          phase,
          thinkingCount,
          thoughtHint: lastThoughtHint,
          elapsedSeconds: getElapsedSeconds(),
          receiveSpeedBps,
          providerLabel,
          model: execConfig.model,
          statusHint,
          expectedDurationSeconds,
        });
        const clampedPercent = Math.max(maxEmittedPercent, snap.percent);
        maxEmittedPercent = clampedPercent;
        featureJobStore.updateJob(job.jobId, {
          progress: {
            ...snap,
            percent: clampedPercent,
          },
        });
      };

      const isJobAborted = () => {
        const live = featureJobStore.getJob(job.jobId);
        return !live || live.aborted;
      };

      const heartbeat = setInterval(() => {
        const live = featureJobStore.getJob(job.jobId);
        if (!live || live.aborted || live.status !== "running") return;
        if (phase === "thinking") {
          thinkingCount += 1;
        }
        pushProgress();
      }, 1000);

      featureJobStore.updateJob(job.jobId, { status: "running" });

      try {
        const rawText = (
          await generateFeatureWalkthroughAcrossProviders({
            execConfig,
            defaultAiClient: ai,
            prompt: prepared.prompt,
            systemInstruction: FEATURE_SYSTEM_INSTRUCTION,
            level: prepared.level,
            schema: FEATURE_WALKTHROUGH_SCHEMA,
            isAborted: isJobAborted,
            onStatusHint: (hint) => {
              statusHint = hint;
              pushProgress();
            },
            onStartThinking: () => {
              phase = "thinking";
              pushProgress();
            },
            onThoughtHint: (hint) => {
              phase = "thinking";
              thinkingCount += 1;
              if (hint) lastThoughtHint = hint;
              pushProgress();
            },
            onTextChunk: (delta) => {
              phase = "generating";
              statusHint = undefined;
              if (firstTextByteAt === null) firstTextByteAt = Date.now();
              accumulatedText += delta;
              pushProgress();
            },
          })
        ).trim();

        if (isJobAborted()) return;

        if (!rawText) {
          featureJobStore.updateJob(job.jobId, {
            status: "error",
            error: "تحلیل مسیر قابلیت از مدل هوش مصنوعی دریافت نشد.",
          });
          return;
        }

        const parsed = repairAndParseJsonObject(rawText);
        if (!parsed) {
          featureJobStore.updateJob(job.jobId, {
            status: "error",
            error: `خروجی مدل ${providerLabel} برای تحلیل این قابلیت ساختار JSON معتبری نداشت. لطفاً دوباره تلاش کنید یا مدل دیگری انتخاب کنید.`,
          });
          return;
        }

        const normalizedWalkthrough = normalizeFeatureWalkthroughResult(
          parsed,
          prepared.cleanSubgraphNodes as Array<Record<string, unknown>>
        );
        accumulatedText = rawText;
        featureJobStore.updateJob(job.jobId, {
          status: "done",
          completedChunks: 1,
          result: {
            ...normalizedWalkthrough,
            subgraphNodes: prepared.cleanSubgraphNodes,
            subgraphEdges: prepared.cleanSubgraphEdges,
          },
          progress: {
            ...extractStreamedFeatureProgress({
              partialJson: rawText,
              phase: "generating",
              thinkingCount,
              thoughtHint: lastThoughtHint,
              elapsedSeconds: getElapsedSeconds(),
              receiveSpeedBps:
                firstTextByteAt !== null
                  ? Math.round((rawText.length * 1000) / Math.max(400, Date.now() - firstTextByteAt))
                  : 0,
              providerLabel,
              model: execConfig.model,
            }),
            percent: 100,
          },
        });
      } catch (err) {
        if (featureJobStore.getJob(job.jobId)?.aborted) return;
        const friendly = formatProviderRuntimeError(execConfig.provider, err, execConfig.apiKey);
        featureJobStore.updateJob(job.jobId, {
          status: "error",
          error: friendly.message,
        });
      } finally {
        clearInterval(heartbeat);
      }
    })();
  } catch (err) {
    const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
    res.status(statusCode === 400 ? 400 : 500).json({
      error: err instanceof Error ? err.message : "خطا در ایجاد صف تحلیل قابلیت",
    });
  }
});

app.get("/api/feature-jobs/:jobId", (req, res) => {
  const job = featureJobStore.getJob(req.params.jobId);
  if (!job) {
    res.status(404).json({ error: "شناسه تحلیل قابلیت یافت نشد یا منقضی شده است." });
    return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.json({
    jobId: job.jobId,
    status: job.status,
    progress: job.progress,
    ...(job.status === "done" && job.result ? { result: job.result } : {}),
    ...(job.error ? { error: job.error } : {}),
  });
});

app.post("/api/feature-jobs/:jobId/cancel", (req, res) => {
  const ok = featureJobStore.cancelJob(req.params.jobId);
  res.json({ ok });
});

app.post("/api/analyze-feature", async (req, res) => {
  let execProvider: "gemini" | "openai" | "anthropic" = "gemini";
  let execApiKey: string | undefined = getGeminiApiKey();

  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const prepared = prepareFeatureAnalysisInput(body);
    if (!prepared) {
      res.status(400).json({ error: "اطلاعات قابلیت یا زیرگراف ارسال نشده است." });
      return;
    }

    const { level, prompt, cleanSubgraphNodes, cleanSubgraphEdges } = prepared;
    const providerConfig = body.providerConfig;

    execProvider = normalizeServerProvider(
      providerConfig && typeof providerConfig === "object"
        ? (providerConfig as { provider?: unknown }).provider
        : undefined
    );
    const execConfig = resolveProviderExecConfig(providerConfig, getGeminiApiKey());
    execProvider = execConfig.provider;
    execApiKey = execConfig.apiKey;

    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const featureSchema = FEATURE_WALKTHROUGH_SCHEMA;

    const wantsStream =
      typeof req.headers.accept === "string" &&
      req.headers.accept.includes("application/x-ndjson");

    let clientClosed = false;
    res.on("close", () => {
      if (!res.writableFinished) {
        clientClosed = true;
      }
    });

    if (wantsStream) {
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
    }

    const writeStreamEvent = (payload: Record<string, unknown>) => {
      if (!wantsStream || clientClosed || res.writableEnded) return;
      res.write(`${JSON.stringify(payload)}\n`);
    };

    const startedAt = Date.now();
    const getElapsedSeconds = () => Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
    const providerLabel =
      execProvider === "openai" ? "OpenAI" : execProvider === "anthropic" ? "Anthropic" : "Gemini";

    let phase: AiStreamPhase = "connecting";
    let accumulatedText = "";
    let statusHint: string | undefined;
    let lastThoughtHint: string | undefined;
    let thinkingCount = 0;
    let firstTextByteAt: number | null = null;
    let lastEmitAt = 0;
    let lastStepsCount = 0;
    let lastSummaryFound = false;
    let lastAudioFound = false;
    let maxEmittedPercent = 0;

    const buildSnapshot = (): FeatureStreamProgressSnapshot => {
      const receiveSpeedBps =
        firstTextByteAt !== null && accumulatedText.length > 0
          ? Math.round((accumulatedText.length * 1000) / Math.max(400, Date.now() - firstTextByteAt))
          : 0;
      const expectedDurationSeconds = getExpectedAnalysisDurationSeconds(level, true);
      const snap = extractStreamedFeatureProgress({
        partialJson: accumulatedText,
        phase,
        thinkingCount,
        thoughtHint: lastThoughtHint,
        elapsedSeconds: getElapsedSeconds(),
        receiveSpeedBps,
        providerLabel,
        model: execConfig.model,
        statusHint,
        expectedDurationSeconds,
      });
      const clampedPercent = Math.max(maxEmittedPercent, snap.percent);
      maxEmittedPercent = clampedPercent;
      return {
        ...snap,
        percent: clampedPercent,
      };
    };

    const emitProgress = (force = false) => {
      if (!wantsStream || clientClosed || res.writableEnded) return;
      const snapshot = buildSnapshot();
      const now = Date.now();
      const milestoneChanged =
        snapshot.discoveredStepsCount > lastStepsCount ||
        snapshot.hasSummary !== lastSummaryFound ||
        snapshot.hasAudioScript !== lastAudioFound;
      if (!force && !milestoneChanged && now - lastEmitAt < 140) {
        return;
      }
      lastEmitAt = now;
      lastStepsCount = snapshot.discoveredStepsCount;
      lastSummaryFound = snapshot.hasSummary;
      lastAudioFound = snapshot.hasAudioScript;
      writeStreamEvent({
        type: "progress",
        progress: snapshot,
      });
    };

    if (wantsStream) {
      emitProgress(true);
    }

    const heartbeat = wantsStream
      ? setInterval(() => {
          if (clientClosed) return;
          if (phase === "thinking") {
            thinkingCount += 1;
          }
          emitProgress(true);
        }, 1000)
      : null;

    let rawText = "";
    try {
      rawText = (
        await generateFeatureWalkthroughAcrossProviders({
          execConfig,
          defaultAiClient: ai,
          prompt,
          systemInstruction: FEATURE_SYSTEM_INSTRUCTION,
          level,
          schema: featureSchema,
          isAborted: () => clientClosed,
          onStatusHint: (hint) => {
            statusHint = hint;
            emitProgress(true);
          },
          onStartThinking: () => {
            if (phase === "connecting") {
              phase = "thinking";
              emitProgress(true);
            }
          },
          onThoughtHint: (hint) => {
            phase = "thinking";
            thinkingCount += 1;
            if (hint) lastThoughtHint = hint;
            emitProgress(false);
          },
          onTextChunk: (delta) => {
            phase = "generating";
            statusHint = undefined;
            if (firstTextByteAt === null) {
              firstTextByteAt = Date.now();
            }
            accumulatedText += delta;
            emitProgress(false);
          },
        })
      ).trim();
    } finally {
      if (heartbeat) clearInterval(heartbeat);
    }

    if (clientClosed) {
      if (!res.writableEnded) res.end();
      return;
    }

    if (!rawText) {
      const msg = "تحلیل مسیر قابلیت از مدل هوش مصنوعی دریافت نشد.";
      if (wantsStream) {
        writeStreamEvent({ type: "error", error: msg });
        res.end();
      } else {
        res.status(502).json({ error: msg });
      }
      return;
    }

    const parsed = repairAndParseJsonObject(rawText);
    if (!parsed) {
      const msg = `خروجی مدل ${providerLabel} برای تحلیل این قابلیت ساختار JSON معتبری نداشت. لطفاً دوباره تلاش کنید یا مدل دیگری انتخاب کنید.`;
      if (wantsStream) {
        writeStreamEvent({ type: "error", error: msg });
        res.end();
      } else {
        res.status(502).json({ error: msg });
      }
      return;
    }

    const normalizedWalkthrough = normalizeFeatureWalkthroughResult(
      parsed,
      cleanSubgraphNodes as Array<Record<string, unknown>>
    );
    const resultPayload = {
      ...normalizedWalkthrough,
      subgraphNodes: cleanSubgraphNodes,
      subgraphEdges: cleanSubgraphEdges,
    };

    if (wantsStream) {
      accumulatedText = rawText;
      writeStreamEvent({
        type: "progress",
        progress: {
          ...buildSnapshot(),
          percent: 100,
        },
      });
      writeStreamEvent({ type: "result", data: resultPayload });
      res.end();
    } else {
      res.json(resultPayload);
    }
  } catch (err) {
    const validationStatus = (err as { statusCode?: unknown } | null)?.statusCode;
    if (validationStatus === 400) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) {
        res.status(400).json({ error: message });
      } else if (!res.writableEnded) {
        res.write(`${JSON.stringify({ type: "error", error: message })}\n`);
        res.end();
      }
      return;
    }
    const friendly = formatProviderRuntimeError(execProvider, err, execApiKey);
    if (!res.headersSent) {
      res.status(friendly.status).json({ error: friendly.message });
    } else if (!res.writableEnded) {
      res.write(`${JSON.stringify({ type: "error", error: friendly.message })}\n`);
      res.end();
    }
  }
});

app.post("/api/narrate", async (req, res) => {
  const { text, voice, style, geminiApiKey, providerConfig, ttsModel } = req.body ?? {};
  const rawProvider =
    providerConfig && typeof providerConfig === "object"
      ? (providerConfig as { provider?: unknown }).provider
      : undefined;
  const activeProvider = normalizeServerProvider(rawProvider);

  let clientClosed = false;
  res.on("close", () => {
    if (!res.writableFinished) {
      clientClosed = true;
    }
  });

  if (typeof text !== "string" || !text.trim()) {
    res.status(400).json({ error: "متن برای تولید صدا ارسال نشده است." });
    return;
  }

  const speechStyle =
    typeof style === "string" && style.trim()
      ? style.trim()
      : "Warm, articulate Persian educational software storyteller with clear pacing";

  if (activeProvider === "openai") {
    let execApiKey: string | undefined;
    try {
      const execConfig = resolveProviderExecConfig(providerConfig, undefined);
      execApiKey = execConfig.apiKey;
      const result = await synthesizeSpeechWithOpenAi({
        baseUrl: execConfig.baseUrl,
        apiKey: execConfig.apiKey,
        text,
        voice: typeof voice === "string" ? voice : undefined,
        style: speechStyle,
        preferredModel: typeof ttsModel === "string" ? ttsModel : undefined,
        isAborted: () => clientClosed,
      });
      if (clientClosed || res.writableEnded) return;
      res.json({
        audioBase64: result.audioBuffer.toString("base64"),
        mimeType: result.mimeType,
        provider: "openai",
        model: result.modelUsed,
        voice: result.voiceUsed,
      });
    } catch (err) {
      if (clientClosed || res.writableEnded) return;
      const validationStatus = (err as { statusCode?: unknown } | null)?.statusCode;
      if (validationStatus === 400) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
      const friendly = formatProviderRuntimeError("openai", err, execApiKey);
      res.status(friendly.status).json({ error: friendly.message });
    }
    return;
  }

  if (activeProvider === "anthropic") {
    res.status(400).json({
      error:
        "سرویس Anthropic قابلیت تولید صوت (TTS) ندارد. برای پخش صوتی، ارائه‌دهنده را در تنظیمات (Settings) روی OpenAI یا Gemini قرار دهید.",
    });
    return;
  }

  const customGeminiKey = sanitizeApiKey(
    typeof providerConfig?.apiKey === "string" && providerConfig.apiKey.trim()
      ? providerConfig.apiKey
      : typeof geminiApiKey === "string"
        ? geminiApiKey
        : undefined
  );
  const effectiveAudioKey = customGeminiKey ?? getGeminiApiKey();

  try {
    const chosenVoice = typeof voice === "string" && ALLOWED_VOICES.has(voice) ? voice : "Kore";

    const chunks = getSpeakableSpeechChunks(text, 1050);
    if (chunks.length === 0) {
      res.status(400).json({ error: "متن برای تولید صدا ارسال نشده است." });
      return;
    }
    const wavBuffers: Buffer[] = [];
    const ttsClient = customGeminiKey
      ? new GoogleGenAI({
          apiKey: customGeminiKey,
          apiVersion: "v1beta",
          httpOptions: { headers: { "User-Agent": "aistudio-build" } },
        })
      : audioAi;

    for (const chunk of chunks) {
      const interaction = await ttsClient.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: chunk,
            annotations: [
              {
                type: "speech_metadata",
                style: speechStyle,
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              voice: chosenVoice,
            },
          ],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({ error: "خروجی صوتی از مدل TTS جمینای دریافت نشد." });
        return;
      }
      wavBuffers.push(Buffer.from(audio.data, "base64"));
    }

    const finalWav = mergeWavBuffers(wavBuffers);
    res.json({
      audioBase64: finalWav.toString("base64"),
      mimeType: "audio/wav",
      provider: "gemini",
      model: "gemini-3.8-flash-lite-tts",
      voice: chosenVoice,
    });
  } catch (err) {
    const friendly = extractFriendlyGeminiError(err, effectiveAudioKey);
    res.status(friendly.status).json({ error: friendly.message });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      const indexFile = path.join(distDir, "index.html");
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build artifacts not found.");
      }
    });
  }

  const httpServer = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
  httpServer.requestTimeout = 300_000;
  httpServer.headersTimeout = 60_000;
}

startServer();
