import dotenv from "dotenv";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import {
  extractFriendlyGeminiError,
  extractStreamedAnalysisProgress,
  normalizeProjectAnalysisResult,
  repairAndParseJsonObject,
  sanitizeApiKey,
  sanitizeDigestForAI,
  sanitizeFeaturePayload,
  type AiStreamPhase,
} from "./serverHelpers.ts";
import {
  checkProviderAndFetchModels,
  formatProviderRuntimeError,
  generateFeatureWalkthroughAcrossProviders,
  resolveProviderExecConfig,
  streamProjectAnalysisAcrossProviders,
} from "./serverProviders.ts";
import {
  getReasoningPlan,
  normalizeReasoningLevel,
} from "./src/utils/reasoningPlans.ts";

if (fs.existsSync(path.resolve(process.cwd(), ".env"))) {
  dotenv.config({ path: ".env", override: true, quiet: true });
}
if (fs.existsSync(path.resolve(process.cwd(), ".env.local"))) {
  dotenv.config({ path: ".env.local", override: true, quiet: true });
}

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: "15mb" }));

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

function cleanTextForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Merges multiple 24kHz mono 16-bit PCM WAV buffers into a single valid RIFF WAV buffer.
 */
function mergeWavBuffers(buffers: Buffer[]): Buffer {
  if (buffers.length === 1) return buffers[0];
  const pcmParts = buffers.map((buf) => (buf.length > 44 ? buf.subarray(44) : buf));
  const totalPcmBytes = pcmParts.reduce((sum, part) => sum + part.length, 0);

  const header = Buffer.alloc(44);
  buffers[0].copy(header, 0, 0, Math.min(44, buffers[0].length));
  header.writeUInt32LE(36 + totalPcmBytes, 4);
  header.writeUInt32LE(totalPcmBytes, 40);

  return Buffer.concat([header, ...pcmParts]);
}

function splitSpeechChunks(text: string, maxChars = 1100): string[] {
  const cleaned = cleanTextForSpeech(text);
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.split(/(?<=[.!؟\n])\s+/);
  const chunks: string[] = [];
  let current = "";

  for (const sentence of sentences) {
    if ((current + " " + sentence).trim().length > maxChars && current.trim().length > 0) {
      chunks.push(current.trim());
      current = sentence;
    } else {
      current = (current + " " + sentence).trim();
    }
  }
  if (current.trim().length > 0) {
    chunks.push(current.trim());
  }
  return chunks.length > 0 ? chunks : [cleaned.slice(0, maxChars)];
}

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

app.post("/api/analyze-project", async (req, res) => {
  let execProvider: "gemini" | "openai" | "anthropic" = "gemini";
  let execApiKey: string | undefined = getGeminiApiKey();

  try {
    const { digest, hasSourceCode, reasoningLevel, providerConfig } = req.body ?? {};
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
    const sanitizedDigest = sanitizeDigestForAI(digest as Record<string, unknown>);

    const prompt = [
      "شما یک معمار ارشد نرم‌افزار و قصه‌گوی فنی هستید که پروژه‌های نرم‌افزاری را به زبان فارسی روان، داستانی و آموزشی توضیح می‌دهید.",
      `راهنمای پلن انتخاب‌شده (${plan.title} - ${plan.levelLabel}): ${plan.systemHint}`,
      "بر اساس داده‌های ساختاریافته زیر که از خروجی ابزار Graphify استخراج شده‌اند:",
      `۱. یک داستان کلی و جذاب (overviewStoryScript) به زبان فارسی بنویسید که مخصوص تبدیل به صدا (TTS) باشد؛ بنابراین از علامت‌های مارک‌داون، بکتیک، کدنویسی یا خط تیره تزیینی استفاده نکنید و جمله‌ها را روان، شنیدنی و پیوسته بنویسید تا گوینده آن را مانند روایت یک مستند فنی درباره هدف و کارکرد اپلیکیشن بخواند (حدود ${plan.storyWordRange}).`,
      `۲. بخش‌های اصلی داستان را در ${plan.chaptersRange} دسته‌بندی کنید (overviewChapters).`,
      `۳. فهرستی از ${plan.featuresRange} واقعی این اپلیکیشن استخراج کنید (features — بر اساس routeها، action/loaderها، سرویس‌ها و هاب‌های گراف). برای هر قابلیت:`,
      "   - id یکتا و انگلیسی کوتاه",
      "   - title فارسی شفاف و کاربردی",
      "   - summary توضیح یک‌خطی فارسی",
      "   - category دسته‌بندی کوتاه فارسی (مثل احراز هویت، مدیریت دوره‌ها، آزمون و ارزیابی، پرداخت، داشبورد)",
      "   - entryNodeId حتماً یکی از idهای گره‌های موجود در digest.rankedFiles باشد",
      "   - entryFile مسیر فایل ورودی واقعی از digest",
      "   - involvedNodeIds آرایه‌ای از چند node id مرتبط از digest",
      "   - involvedFiles آرایه‌ای از مسیر فایل‌های مرتبط از digest",
      "   - outcomeSummary خلاصه فارسی نتیجه نهایی اجرای این قابلیت",
      hasSourceCode
        ? "توجه: فایل‌های سورس‌کد واقعی کاربر هم در مرورگر بارگذاری شده‌اند و در مرحله بعد هنگام کلیک روی هر قابلیت برای تحلیل خط‌به‌خط استفاده خواهند شد."
        : "توجه: کاربر فعلاً در حالت پیش‌نمایش بدون سورس‌کد کامل است.",
      "",
      "داده گراف پروژه:",
      JSON.stringify(sanitizedDigest),
    ].join("\n");

    const projectSchema = {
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

    let phase: AiStreamPhase = "connecting";
    let thinkingCount = 0;
    let accumulatedText = "";
    let lastEmitAt = 0;
    let lastFeaturesCount = 0;
    let lastTitleFound = false;
    let lastStoryFound = false;
    let lastThoughtHint: string | undefined;

    writeEvent({
      type: "progress",
      snapshot: extractStreamedAnalysisProgress("", "connecting", 0),
    });

    const heartbeat = setInterval(() => {
      if (clientClosed || phase === "generating") return;
      phase = "thinking";
      thinkingCount += 1;
      writeEvent({
        type: "progress",
        snapshot: extractStreamedAnalysisProgress(
          accumulatedText,
          phase,
          thinkingCount,
          lastThoughtHint
        ),
      });
    }, 1200);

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
        onStartThinking: () => {
          if (phase === "connecting") {
            phase = "thinking";
            writeEvent({
              type: "progress",
              snapshot: extractStreamedAnalysisProgress(
                accumulatedText,
                phase,
                thinkingCount,
                lastThoughtHint
              ),
            });
          }
        },
        onThoughtHint: (hint) => {
          phase = "thinking";
          thinkingCount += 1;
          if (hint) lastThoughtHint = hint;
          const now = Date.now();
          if (now - lastEmitAt >= 150) {
            lastEmitAt = now;
            writeEvent({
              type: "progress",
              snapshot: extractStreamedAnalysisProgress(
                accumulatedText,
                phase,
                thinkingCount,
                lastThoughtHint
              ),
            });
          }
        },
        onTextChunk: (delta) => {
          phase = "generating";
          accumulatedText += delta;
          const snapshot = extractStreamedAnalysisProgress(
            accumulatedText,
            phase,
            thinkingCount,
            lastThoughtHint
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
            writeEvent({ type: "progress", snapshot });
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
    const parsed = repaired ? normalizeProjectAnalysisResult(repaired, fallbackName) : null;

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
        ...extractStreamedAnalysisProgress(finalText, "generating", thinkingCount, lastThoughtHint),
        percent: 100,
      },
    });
    writeEvent({ type: "result", data: parsed });
    res.end();
  } catch (err) {
    const friendly = formatProviderRuntimeError(execProvider, err, execApiKey);
    if (!res.headersSent) {
      res.status(friendly.status).json({ error: friendly.message });
    } else if (!res.writableEnded) {
      res.write(`${JSON.stringify({ type: "error", error: friendly.message })}\n`);
      res.end();
    }
  }
});

app.post("/api/analyze-feature", async (req, res) => {
  let execProvider: "gemini" | "openai" | "anthropic" = "gemini";
  let execApiKey: string | undefined = getGeminiApiKey();

  try {
    const {
      projectName,
      feature,
      subgraphNodes,
      subgraphEdges,
      sourceFiles,
      reasoningLevel,
      providerConfig,
    } = req.body ?? {};
    if (!feature || !Array.isArray(subgraphNodes)) {
      res.status(400).json({ error: "اطلاعات قابلیت یا زیرگراف ارسال نشده است." });
      return;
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

    const compactNodes = cleanSubgraphNodes.map((n: Record<string, unknown>) => ({
      id: n.id,
      label: n.label,
      source_file: n.source_file,
      degree: n.degree,
    }));

    const compactEdges = cleanSubgraphEdges.map(
      (e: Record<string, unknown>) => ({
        from: e.from,
        to: e.to,
        label: e.label,
      })
    );

    const prompt = [
      `پروژه: ${projectName || "نامشخص"}`,
      `قابلیت انتخاب‌شده: ${cleanFeature.title ?? ""} — ${cleanFeature.summary ?? ""}`,
      `سطح استدلال انتخابی (${plan.title}): ${plan.systemHint}`,
      "",
      `وظیفه شما طراحی یک روایت گام‌به‌گام، انیمیشنی و کاملاً دقیق از مسیر اجرای این قابلیت است. مسیر باید در ${plan.walkthroughStepsRange} مرتب از لحظه ورود درخواست تا پایان اجرا چیده شود:`,
      "- گام اول حتماً با phase برابر 'entry' باشد: دقیقاً توضیح دهد درخواست کجا وارد می‌شود (route، endpoint، action/loader، یا کامپوننت UI).",
      "- گام‌های میانی با phase برابر 'execution' باشند: نشان دهند کدام توابع/سرویس‌ها پشت هم صدا زده می‌شوند و چه کدی اجرا می‌شود.",
      "- گام آخر حتماً با phase برابر 'completion' باشد: نشان دهد در پایان کار چه اتفاقی می‌افتد (پاسخ HTTP، ثبت در دیتابیس، تغییر وضعیت UI یا ریدایرکت).",
      "",
      "قواعد بسیار مهم:",
      "۱. مقدار nodeId در هر گام باید دقیقاً یکی از idهای داخل subgraphNodes زیر باشد تا گراف همزمان روی همان گره روشن شود. برای گام‌های پس از گام اول، fromNodeId را گره قبلی در زنجیره قرار دهید.",
      hasRealFiles
        ? "۲. فایل‌های واقعی کد با شماره خط در ادامه آمده‌اند. در هر گام، codeSnippet باید دقیقاً بخشی از کد واقعی همان فایل باشد و startLine / endLine و lineExplanations دقیقاً منطبق با شماره خط‌های واقعی فایل باشند. برای هر خط کلیدی داخل قطعه کد (حداقل ۳ تا ۸ خط در هر گام)، در lineExplanations توضیح روشن فارسی بنویسید که آن خط دقیقاً چه کاری انجام می‌دهد."
        : "۲. فایل‌های سورس‌کد در دسترس نیستند (حالت پیش‌نمایش نمونه). بر اساس نام توابع و فایل‌های گراف، یک کد شبه‌واقعی خوانا و مستند تولید کنید و در شروع codeSnippet با کامنت مشخص کنید که بازسازی‌شده از گراف است، و برای هر خط آن توضیح خط‌به‌خط بنویسید.",
      "۳. متن narration در هر گام باید یک روایت صوتی فارسی روان و داستانی (۲ تا ۴ جمله، بدون علامت مارک‌داون یا بکتیک) باشد تا کاربر همزمان با انیمیشن گراف و هایلایت خط کد، آن را بشنود.",
      "۴. در fullAudioScript کل داستان این قابلیت را در یک متن پیوسته و خوش‌آهنگ بدون علائم مارک‌داون جمع‌بندی کنید.",
      "",
      "گره‌های زیرگراف (subgraphNodes):",
      JSON.stringify(compactNodes),
      "",
      "یال‌های زیرگراف (subgraphEdges):",
      JSON.stringify(compactEdges),
      "",
      hasRealFiles ? "سورس‌کد واقعی فایل‌های مرتبط (با شماره خط):" : "",
      hasRealFiles ? JSON.stringify(cleanSourceFiles) : "",
    ]
      .filter(Boolean)
      .join("\n");

    const execConfig = resolveProviderExecConfig(providerConfig, getGeminiApiKey());
    execProvider = execConfig.provider;
    execApiKey = execConfig.apiKey;

    if (!execConfig.apiKey) {
      const err = formatProviderRuntimeError(execConfig.provider, new Error("Missing API key"), undefined);
      res.status(err.status).json({ error: err.message });
      return;
    }

    const featureSchema = {
      type: "object",
      properties: {
        featureId: { type: "string" },
        featureTitle: { type: "string" },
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
                  },
                  required: ["lineNumber", "codeLine", "explanation"],
                },
              },
              narration: { type: "string" },
            },
            required: [
              "stepIndex",
              "phase",
              "title",
              "nodeId",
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
        "entryPointSummary",
        "completionSummary",
        "fullAudioScript",
        "steps",
      ],
    };

    const rawText = (
      await generateFeatureWalkthroughAcrossProviders({
        execConfig,
        defaultAiClient: ai,
        prompt,
        systemInstruction:
          "فقط JSON ساختاریافته مطابق schema برگردان. توضیحات فارسی باید آموزشی، دقیق، صمیمی و منطبق بر خطوط کد واقعی و گره‌های Graphify باشد.",
        level,
        schema: featureSchema,
      })
    ).trim();

    if (!rawText) {
      res.status(502).json({ error: "تحلیل مسیر قابلیت از مدل هوش مصنوعی دریافت نشد." });
      return;
    }

    const parsed = repairAndParseJsonObject(rawText);
    if (!parsed) {
      const providerLabel =
        execProvider === "openai" ? "OpenAI" : execProvider === "anthropic" ? "Anthropic" : "Gemini";
      res.status(502).json({
        error: `خروجی مدل ${providerLabel} برای تحلیل این قابلیت ساختار JSON معتبری نداشت. لطفاً دوباره تلاش کنید یا مدل دیگری انتخاب کنید.`,
      });
      return;
    }
    res.json({
      ...parsed,
      subgraphNodes: cleanSubgraphNodes,
      subgraphEdges: cleanSubgraphEdges,
    });
  } catch (err) {
    const friendly = formatProviderRuntimeError(execProvider, err, execApiKey);
    res.status(friendly.status).json({ error: friendly.message });
  }
});

app.post("/api/narrate", async (req, res) => {
  const customGeminiKey = sanitizeApiKey(
    typeof req.body?.geminiApiKey === "string" ? req.body.geminiApiKey : undefined
  );
  const effectiveAudioKey = customGeminiKey ?? getGeminiApiKey();

  try {
    const { text, voice, style } = req.body ?? {};
    if (typeof text !== "string" || !text.trim()) {
      res.status(400).json({ error: "متن برای تولید صدا ارسال نشده است." });
      return;
    }

    const chosenVoice = typeof voice === "string" && ALLOWED_VOICES.has(voice) ? voice : "Kore";
    const speechStyle =
      typeof style === "string" && style.trim()
        ? style.trim()
        : "Warm, articulate Persian educational software storyteller with clear pacing";

    const chunks = splitSpeechChunks(text, 1050);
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

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
