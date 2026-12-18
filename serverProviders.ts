import { GoogleGenAI } from "@google/genai";
import {
  extractFriendlyGeminiError,
  extractJsonObjectText,
  parseAnthropicSseDataLine,
  parseOpenAiSseDataLine,
  parseProviderModelsResponse,
  repairAndParseJsonObject,
  sanitizeApiKey,
  validateAndNormalizeProviderBaseUrl,
  type NormalizedProviderModel,
  type ServerAiProviderId,
} from "./serverHelpers.ts";
import type { ReasoningLevel } from "./src/utils/reasoningPlans.ts";

export interface ProviderExecConfig {
  provider: ServerAiProviderId;
  apiKey: string | undefined;
  baseUrl: string;
  model: string;
  usedServerFallbackKey: boolean;
}

const DEFAULT_MODELS: Record<ServerAiProviderId, string> = {
  gemini: "gemini-4-hydrogen",
  openai: "gpt-4o",
  anthropic: "claude-sonnet-4-20250514",
};

export function normalizeServerProvider(raw: unknown): ServerAiProviderId {
  if (raw === "openai" || raw === "anthropic" || raw === "gemini") {
    return raw;
  }
  return "gemini";
}

export function resolveProviderExecConfig(
  rawConfig: unknown,
  serverGeminiKey: string | undefined
): ProviderExecConfig {
  const rec =
    rawConfig && typeof rawConfig === "object"
      ? (rawConfig as {
          provider?: unknown;
          apiKey?: unknown;
          baseUrl?: unknown;
          model?: unknown;
        })
      : {};

  const provider = normalizeServerProvider(rec.provider);
  const customKey = sanitizeApiKey(typeof rec.apiKey === "string" ? rec.apiKey : undefined);
  const usedServerFallbackKey = provider === "gemini" && !customKey && Boolean(serverGeminiKey);
  const apiKey = customKey ?? (provider === "gemini" ? serverGeminiKey : undefined);
  const baseUrl = validateAndNormalizeProviderBaseUrl(rec.baseUrl, provider);
  const rawModel = typeof rec.model === "string" ? rec.model.trim() : "";
  const model = rawModel || DEFAULT_MODELS[provider];

  return {
    provider,
    apiKey,
    baseUrl,
    model,
    usedServerFallbackKey,
  };
}

function createGeminiClient(apiKey: string | undefined, apiVersion?: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    ...(apiVersion ? { apiVersion } : {}),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function buildJsonSchemaSystemPrompt(baseInstruction: string, schema: Record<string, unknown>): string {
  return [
    baseInstruction,
    "خروجی شما باید فقط و فقط یک شیء JSON معتبر و کامل پرشده با داده‌های واقعی پروژه مطابق ساختار زیر باشد. هرگز خود تعریف schema (مثل کلیدهای type/properties/required) را برنگردانید و هیچ متن اضافه بیرون از JSON ننویسید:",
    JSON.stringify(schema),
  ].join("\n\n");
}

function prepareOpenAiStrictSchema(schema: Record<string, unknown>): {
  schema: Record<string, unknown>;
  strict: boolean;
} {
  let allObjectsFullyRequired = true;

  const walk = (node: unknown): unknown => {
    if (!node || typeof node !== "object" || Array.isArray(node)) {
      return node;
    }
    const rec = { ...(node as Record<string, unknown>) };
    if (rec.type === "object" && rec.properties && typeof rec.properties === "object") {
      const propKeys = Object.keys(rec.properties as Record<string, unknown>);
      const reqList = Array.isArray(rec.required) ? (rec.required as string[]) : [];
      if (!propKeys.every((k) => reqList.includes(k))) {
        allObjectsFullyRequired = false;
      }
      rec.additionalProperties = false;
      const nextProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec.properties as Record<string, unknown>)) {
        nextProps[k] = walk(v);
      }
      rec.properties = nextProps;
    } else if (rec.type === "array" && rec.items) {
      rec.items = walk(rec.items);
    }
    return rec;
  };

  const cloned = walk(schema) as Record<string, unknown>;
  return { schema: cloned, strict: allObjectsFullyRequired };
}

class StreamStallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StreamStallError";
  }
}

export interface StreamTimeoutOptions {
  connectTimeoutMs?: number;
  firstTextTimeoutMs?: number;
  idleChunkTimeoutMs?: number;
  fallbackTimeoutMs?: number;
}

async function fetchWithAbortTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  isAborted: () => boolean,
  providerLabel: string
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const pollAbort = setInterval(() => {
    if (isAborted()) controller.abort();
  }, 400);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new StreamStallError(
        `اتصال به سرور ${providerLabel} بیش از حد طول کشید (${Math.round(timeoutMs / 1000)} ثانیه).`
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    clearInterval(pollAbort);
  }
}

async function raceWithIdleTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeoutMessage: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new StreamStallError(onTimeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function formatHttpProviderError(
  provider: ServerAiProviderId,
  status: number,
  rawBody: string
): { status: number; message: string } {
  let detail = "";
  try {
    const parsed = JSON.parse(rawBody) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed?.error === "string") detail = parsed.error;
    else if (typeof parsed?.error?.message === "string") detail = parsed.error.message;
    else if (typeof parsed?.message === "string") detail = parsed.message;
  } catch {
    detail = rawBody.slice(0, 180).trim();
  }

  const label = provider === "openai" ? "OpenAI" : provider === "anthropic" ? "Anthropic" : "Gemini";
  if (status === 401 || status === 403) {
    return {
      status,
      message: `توکن (API Key) برای ${label} معتبر نیست یا دسترسی لازم را ندارد.${detail ? ` (${detail})` : ""}`,
    };
  }
  if (status === 404) {
    return {
      status: 400,
      message: `آدرس Base URL یا مسیر مدل برای ${label} یافت نشد.${detail ? ` (${detail})` : ""}`,
    };
  }
  if (status === 429) {
    return {
      status: 429,
      message: `سهمیه یا محدودیت نرخ درخواست ${label} موقتاً تکمیل شده است.${detail ? ` (${detail})` : ""}`,
    };
  }
  return {
    status: status >= 400 && status < 600 ? status : 502,
    message: `خطا از سرور ${label} (کد ${status})${detail ? `: ${detail}` : ""}`,
  };
}

export function formatProviderRuntimeError(
  provider: ServerAiProviderId,
  err: unknown,
  apiKey: string | undefined
): { status: number; message: string } {
  if (provider === "gemini") {
    return extractFriendlyGeminiError(err, apiKey);
  }
  const msg = err instanceof Error ? err.message : String(err);
  const label = provider === "openai" ? "OpenAI" : "Anthropic";
  if (!apiKey) {
    return {
      status: 400,
      message: `کلید API برای سرویس ${label} تنظیم نشده است. از بخش تنظیمات (Settings) در بالای صفحه کلید خود را وارد کنید.`,
    };
  }
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) {
    return {
      status: 502,
      message: `برقراری ارتباط با سرویس ${label} ناموفق بود. Base URL و اتصال اینترنت را بررسی کنید. (${msg})`,
    };
  }
  return {
    status: 500,
    message: msg.startsWith("خطا") ? msg : `خطا در ارتباط با ${label}: ${msg}`,
  };
}

export async function checkProviderAndFetchModels(input: {
  provider: ServerAiProviderId;
  apiKey: string | undefined;
  baseUrl: string;
  usedServerFallbackKey: boolean;
}): Promise<{
  models: NormalizedProviderModel[];
  usedServerFallbackKey: boolean;
}> {
  const { provider, apiKey, baseUrl, usedServerFallbackKey } = input;
  if (!apiKey) {
    const label = provider === "gemini" ? "Gemini" : provider === "openai" ? "OpenAI" : "Anthropic";
    throw new Error(`لطفاً API Key سرویس ${label} را وارد کنید.`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12_000);

  try {
    let url = "";
    const headers: Record<string, string> = {};

    if (provider === "gemini") {
      url = `${baseUrl}/v1beta/models?pageSize=100`;
      headers["x-goog-api-key"] = apiKey;
    } else if (provider === "openai") {
      url = `${baseUrl}/models`;
      headers.Authorization = `Bearer ${apiKey}`;
    } else {
      url = `${baseUrl}/models?limit=100`;
      headers["x-api-key"] = apiKey;
      headers["anthropic-version"] = "2023-06-01";
    }

    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });

    const rawText = await res.text();
    if (!res.ok) {
      const formatted = formatHttpProviderError(provider, res.status, rawText);
      const err = new Error(formatted.message) as Error & { statusCode?: number };
      err.statusCode = formatted.status;
      throw err;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new Error("پاسخ دریافتی از آدرس واردشده فرمت JSON معتبر مدل‌ها را نداشت. Base URL را بررسی کنید.");
    }

    let models = parseProviderModelsResponse(provider, parsedJson);

    // Ensure studio default gemini-4-hydrogen remains selectable for Gemini if not returned by v1beta list
    if (provider === "gemini" && models.length > 0 && !models.some((m) => m.id === "gemini-4-hydrogen")) {
      models = [
        { id: "gemini-4-hydrogen", label: "gemini-4-hydrogen — پیش‌فرض استودیو" },
        ...models,
      ];
    }

    if (models.length === 0) {
      throw new Error("اتصال برقرار شد اما هیچ مدل فعالی در لیست دریافتی پیدا نشد.");
    }

    return { models, usedServerFallbackKey };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error("زمان پاسخ‌گویی سرور به پایان رسید (Timeout). اتصال اینترنت یا Base URL را بررسی کنید.");
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

async function readSseLinesFromBody(
  body: ReadableStream<Uint8Array>,
  isAborted: () => boolean,
  onLine: (trimmedLine: string) => boolean | void,
  opts?: {
    firstTextTimeoutMs?: number;
    idleChunkTimeoutMs?: number;
    hasReceivedText?: () => boolean;
    hasSeenFinishReason?: () => boolean;
    providerLabel?: string;
  }
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let lineBuf = "";
  let stopEarly = false;
  const startedAt = Date.now();
  const firstTextTimeoutMs = opts?.firstTextTimeoutMs ?? 28_000;
  const idleChunkTimeoutMs = opts?.idleChunkTimeoutMs ?? 20_000;
  const label = opts?.providerLabel ?? "هوش مصنوعی";

  try {
    while (!isAborted() && !stopEarly) {
      const hasText = opts?.hasReceivedText?.() ?? false;
      const seenFinish = opts?.hasSeenFinishReason?.() ?? false;

      let stepTimeoutMs = idleChunkTimeoutMs;
      if (!hasText) {
        const remainingFirstWindow = firstTextTimeoutMs - (Date.now() - startedAt);
        if (remainingFirstWindow <= 0) {
          throw new StreamStallError(`استریم ${label} پیش از شروع تولید متن متوقف ماند.`);
        }
        stepTimeoutMs = Math.min(idleChunkTimeoutMs, remainingFirstWindow);
      } else if (seenFinish) {
        // After finish_reason arrives, don't wait long if upstream forgot [DONE]
        stepTimeoutMs = Math.min(idleChunkTimeoutMs, 3_500);
      }

      let readResult: ReadableStreamReadResult<Uint8Array>;
      try {
        readResult = await raceWithIdleTimeout(
          reader.read(),
          stepTimeoutMs,
          `استریم ${label} بدون دریافت داده جدید متوقف شد.`
        );
      } catch (err) {
        if (err instanceof StreamStallError && hasText && seenFinish) {
          // Stream already finished generating text and just kept socket open
          break;
        }
        throw err;
      }

      const { done, value } = readResult;
      if (done) {
        lineBuf += decoder.decode();
        break;
      }
      lineBuf += decoder.decode(value, { stream: true });
      const lines = lineBuf.split(/\r?\n/);
      lineBuf = lines.pop() ?? "";

      for (const rawLine of lines) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        if (onLine(trimmed) === false) {
          stopEarly = true;
          break;
        }
      }
    }

    if (!isAborted() && !stopEarly && lineBuf.trim()) {
      for (const rawLine of lineBuf.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed) continue;
        if (onLine(trimmed) === false) break;
      }
    }
  } finally {
    if (isAborted() || stopEarly || !(opts?.hasReceivedText?.() ?? true)) {
      reader.cancel().catch(() => undefined);
    }
  }
}

function extractOpenAiMessageText(payload: unknown): string {
  const rec = payload as {
    error?: { message?: string } | string;
    choices?: Array<{
      message?: { content?: unknown };
      text?: unknown;
    }>;
  } | null;

  if (rec?.error) {
    const msg = typeof rec.error === "string" ? rec.error : rec.error.message || "خطای نامشخص OpenAI";
    throw new Error(msg);
  }

  const content = rec?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("");
  }
  if (typeof rec?.choices?.[0]?.text === "string") {
    return rec.choices[0].text;
  }
  return "";
}

function extractAnthropicMessageText(payload: unknown): string {
  const rec = payload as {
    error?: { message?: string } | string;
    content?: Array<{ type?: string; text?: string }>;
  } | null;

  if (rec?.error) {
    const msg =
      typeof rec.error === "string" ? rec.error : rec.error.message || "خطای نامشخص Anthropic";
    throw new Error(msg);
  }

  if (!Array.isArray(rec?.content)) return "";
  return rec.content
    .filter((b) => b?.type === "text" && typeof b.text === "string")
    .map((b) => b.text as string)
    .join("");
}

function parseProviderJsonResponse(rawText: string, providerLabel: string): unknown {
  try {
    return JSON.parse(rawText);
  } catch {
    const snippet = rawText.slice(0, 120).trim();
    throw new Error(
      `پاسخ دریافتی از ${providerLabel} فرمت JSON معتبر نداشت. آدرس Base URL و وضعیت سرویس را بررسی کنید.${snippet ? ` (${snippet})` : ""}`
    );
  }
}

async function sendOpenAiChatRequest(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  fullSystem: string;
  prompt: string;
  stream: boolean;
  schema?: Record<string, unknown>;
  level?: ReasoningLevel;
  timeoutMs?: number;
  isAborted?: () => boolean;
}): Promise<Response> {
  const isReasoningModel = /^(?:o1|o3|o4|gpt-5)/i.test(params.model);
  const strictCandidate = params.schema && !params.stream ? prepareOpenAiStrictSchema(params.schema) : null;

  type FormatMode = "json_schema" | "json_object" | "none";
  type TokenMode = "max_completion_tokens" | "max_tokens" | "none";

  // During streaming, use fast json_object first (avoiding strict:true CFG delays on gateways/reasoning models)
  let formatMode: FormatMode = strictCandidate ? "json_schema" : "json_object";
  let tokenMode: TokenMode = isReasoningModel ? "max_completion_tokens" : "max_tokens";
  let includeReasoningEffort = isReasoningModel && !/^o1-(?:mini|preview)/i.test(params.model);
  const timeoutMs = params.timeoutMs ?? (params.stream ? 25_000 : 75_000);
  const isAborted = params.isAborted ?? (() => false);

  const doRequest = () => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        { role: "system", content: params.fullSystem },
        { role: "user", content: params.prompt },
      ],
    };
    if (params.stream) {
      body.stream = true;
    }
    if (tokenMode === "max_completion_tokens") {
      body.max_completion_tokens = 16384;
    } else if (tokenMode === "max_tokens") {
      body.max_tokens = 16384;
    }
    if (includeReasoningEffort && params.level) {
      body.reasoning_effort = params.level;
    }
    if (formatMode === "json_schema" && strictCandidate) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: "graph_analysis",
          strict: strictCandidate.strict,
          schema: strictCandidate.schema,
        },
      };
    } else if (formatMode === "json_object") {
      body.response_format = { type: "json_object" };
    }

    return fetchWithAbortTimeout(
      `${params.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          "Content-Type": "application/json",
          Accept: params.stream ? "text/event-stream, application/json" : "application/json",
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
      isAborted,
      "OpenAI"
    );
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await doRequest();
    if (res.ok) return res;

    const errText = await res.text().catch(() => "");
    if (res.status !== 400) {
      throw new Error(formatHttpProviderError("openai", res.status, errText).message);
    }

    let changed = false;
    if (/reasoning_effort/i.test(errText) && includeReasoningEffort) {
      includeReasoningEffort = false;
      changed = true;
    }
    if (/max_tokens/i.test(errText) && tokenMode === "max_tokens") {
      tokenMode = /max_completion_tokens/i.test(errText) ? "max_completion_tokens" : "none";
      changed = true;
    } else if (/max_completion_tokens/i.test(errText) && tokenMode === "max_completion_tokens") {
      tokenMode = "none";
      changed = true;
    }
    if (
      /response_format|json_schema|json_object|additionalProperties|strict|unsupported|not supported/i.test(
        errText
      )
    ) {
      if (formatMode === "json_schema") {
        formatMode = "json_object";
        changed = true;
      } else if (formatMode === "json_object") {
        formatMode = "none";
        changed = true;
      }
    }

    if (!changed) {
      throw new Error(formatHttpProviderError("openai", res.status, errText).message);
    }
  }

  throw new Error(formatHttpProviderError("openai", 400, "پارامترهای درخواست با این مدل سازگار نبود.").message);
}

async function sendAnthropicMessageRequest(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  fullSystem: string;
  prompt: string;
  stream: boolean;
  timeoutMs?: number;
  isAborted?: () => boolean;
}): Promise<Response> {
  const defaultMaxTokens = /claude-3-(?:opus|sonnet|haiku)-2024/i.test(params.model) ? 4096 : 8192;
  const timeoutMs = params.timeoutMs ?? (params.stream ? 25_000 : 75_000);
  const isAborted = params.isAborted ?? (() => false);

  const makeRequest = (maxTokens: number) =>
    fetchWithAbortTimeout(
      `${params.baseUrl}/messages`,
      {
        method: "POST",
        headers: {
          "x-api-key": params.apiKey,
          "anthropic-version": "2023-06-01",
          "content-type": "application/json",
          accept: params.stream ? "text/event-stream, application/json" : "application/json",
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: maxTokens,
          ...(params.stream ? { stream: true } : {}),
          system: params.fullSystem,
          messages: [{ role: "user", content: params.prompt }],
        }),
      },
      timeoutMs,
      isAborted,
      "Anthropic"
    );

  let res = await makeRequest(defaultMaxTokens);
  if (!res.ok && res.status === 400 && defaultMaxTokens > 4096) {
    const errText = await res.text().catch(() => "");
    if (/max_tokens/i.test(errText)) {
      res = await makeRequest(4096);
    } else {
      throw new Error(formatHttpProviderError("anthropic", res.status, errText).message);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(formatHttpProviderError("anthropic", res.status, errText).message);
  }

  return res;
}

export async function streamProjectAnalysisAcrossProviders(params: {
  execConfig: ProviderExecConfig;
  defaultAiClient: GoogleGenAI;
  prompt: string;
  systemInstruction: string;
  level: ReasoningLevel;
  schema: Record<string, unknown>;
  isAborted: () => boolean;
  onStartThinking: () => void;
  onThoughtHint: (hint?: string) => void;
  onTextChunk: (delta: string) => void;
  onStatusHint?: (hint: string) => void;
  streamTimeouts?: StreamTimeoutOptions;
}): Promise<string> {
  const {
    execConfig,
    defaultAiClient,
    prompt,
    systemInstruction,
    level,
    schema,
    isAborted,
    onStartThinking,
    onThoughtHint,
    onTextChunk,
    onStatusHint,
    streamTimeouts,
  } = params;

  const connectTimeoutMs = streamTimeouts?.connectTimeoutMs ?? 25_000;
  const firstTextTimeoutMs = streamTimeouts?.firstTextTimeoutMs ?? 28_000;
  const idleChunkTimeoutMs = streamTimeouts?.idleChunkTimeoutMs ?? 20_000;
  const fallbackTimeoutMs = streamTimeouts?.fallbackTimeoutMs ?? 75_000;

  if (execConfig.provider === "gemini") {
    const client = execConfig.usedServerFallbackKey
      ? defaultAiClient
      : createGeminiClient(execConfig.apiKey);

    onStatusHint?.("در حال ارسال درخواست تحلیل به Gemini...");

    if (execConfig.model.startsWith("gemini-4")) {
      const stream = await raceWithIdleTimeout(
        client.interactions.create({
          model: execConfig.model,
          input: prompt,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: level,
            thinking_summaries: "auto",
          },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema,
          },
          stream: true,
          store: false,
        }),
        connectTimeoutMs,
        "برقراری ارتباط استریم با مدل جمینای بیش از حد طول کشید."
      );

      let accumulated = "";
      const iterator = stream[Symbol.asyncIterator]();
      while (!isAborted()) {
        const nextItem = await raceWithIdleTimeout(
          iterator.next(),
          accumulated ? idleChunkTimeoutMs : Math.max(firstTextTimeoutMs, 60_000),
          "پاسخ مدل جمینای بیش از حد بدون خروجی متوقف ماند."
        );
        if (nextItem.done) break;
        const event = nextItem.value;
        if (event.event_type === "error") {
          const errObj = event as { error?: { message?: string } };
          throw new Error(errObj.error?.message || "خطای استریم مدل جمینای");
        }
        if (event.event_type === "step.start") {
          onStartThinking();
        } else if (event.event_type === "step.delta") {
          const delta = event.delta;
          if (delta.type === "thought_summary" || delta.type === "thought_signature") {
            let hint: string | undefined;
            if (
              delta.type === "thought_summary" &&
              delta.content &&
              typeof delta.content === "object" &&
              "text" in delta.content &&
              typeof delta.content.text === "string" &&
              delta.content.text.trim()
            ) {
              hint = delta.content.text.trim().slice(0, 140);
            }
            onThoughtHint(hint);
          } else if (delta.type === "text" && delta.text) {
            accumulated += delta.text;
            onTextChunk(delta.text);
          }
        } else if (event.event_type === "interaction.completed") {
          if (!accumulated.trim() && Array.isArray(event.interaction.steps)) {
            const fallbackParts: string[] = [];
            for (const step of event.interaction.steps) {
              if (step.type === "model_output" && Array.isArray(step.content)) {
                for (const item of step.content) {
                  if (item.type === "text" && typeof item.text === "string") {
                    fallbackParts.push(item.text);
                  }
                }
              }
            }
            const fallbackText = fallbackParts.join("").trim();
            if (fallbackText) {
              accumulated = fallbackText;
              onTextChunk(fallbackText);
            }
          }
        }
      }
      return extractJsonObjectText(accumulated);
    }

    // Standard Gemini API models (e.g., gemini-2.5-flash, gemini-2.5-pro, gemini-3-*)
    const supportsThinkingBudget = /2\.5|3\.|thinking/i.test(execConfig.model);
    const thinkingBudget = level === "low" ? 1024 : level === "medium" ? 4096 : 8192;
    const responseStream = await raceWithIdleTimeout(
      client.models.generateContentStream({
        model: execConfig.model,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: "application/json",
          responseJsonSchema: schema,
          ...(supportsThinkingBudget
            ? {
                thinkingConfig: {
                  thinkingBudget,
                  includeThoughts: true,
                },
              }
            : {}),
        },
      }),
      connectTimeoutMs,
      "برقراری ارتباط استریم با مدل جمینای بیش از حد طول کشید."
    );
    onStartThinking();

    let accumulated = "";
    const iterator = responseStream[Symbol.asyncIterator]();
    while (!isAborted()) {
      const nextItem = await raceWithIdleTimeout(
        iterator.next(),
        accumulated ? idleChunkTimeoutMs : Math.max(firstTextTimeoutMs, 45_000),
        "پاسخ مدل جمینای بیش از حد بدون خروجی متوقف ماند."
      );
      if (nextItem.done) break;
      const chunk = nextItem.value;
      const parts = chunk.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          const p = part as { thought?: boolean; text?: string };
          if (typeof p.text !== "string" || !p.text) continue;
          if (p.thought) {
            onThoughtHint(p.text.trim().slice(0, 140) || undefined);
          } else {
            accumulated += p.text;
            onTextChunk(p.text);
          }
        }
      } else if (typeof chunk.text === "string" && chunk.text) {
        accumulated += chunk.text;
        onTextChunk(chunk.text);
      }
    }
    return extractJsonObjectText(accumulated);
  }

  if (!execConfig.apiKey) {
    throw new Error("کلید API وارد نشده است.");
  }

  const fullSystem = buildJsonSchemaSystemPrompt(systemInstruction, schema);

  if (execConfig.provider === "openai") {
    onStatusHint?.("در حال ارسال درخواست تحلیل به OpenAI...");
    let accumulated = "";
    let finishReason: string | undefined;
    let refusalMessage: string | undefined;
    let usedNonStreamingFallback = false;
    let streamStalledReason: string | undefined;

    try {
      const res = await sendOpenAiChatRequest({
        baseUrl: execConfig.baseUrl,
        apiKey: execConfig.apiKey,
        model: execConfig.model,
        fullSystem,
        prompt,
        stream: true,
        schema,
        level,
        timeoutMs: connectTimeoutMs,
        isAborted,
      });

      onStartThinking();
      onStatusHint?.("اتصال برقرار شد؛ در حال انتظار برای شروع تولید پاسخ OpenAI...");

      const contentType = res.headers.get("content-type") || "";
      if (contentType.includes("application/json") || !res.body) {
        usedNonStreamingFallback = true;
        const rawJson = await res.text();
        const parsedPayload = parseProviderJsonResponse(rawJson, "OpenAI");
        const directText = extractOpenAiMessageText(parsedPayload);
        if (directText) {
          accumulated = directText;
          onTextChunk(directText);
        }
      } else {
        await readSseLinesFromBody(
          res.body,
          isAborted,
          (trimmed) => {
            if (!trimmed.startsWith("data:")) return;
            const delta = parseOpenAiSseDataLine(trimmed.slice(5));
            if (delta.errorMessage) {
              throw new Error(delta.errorMessage);
            }
            if (delta.refusalMessage) {
              refusalMessage = (refusalMessage ? `${refusalMessage} ` : "") + delta.refusalMessage;
            }
            if (delta.finishReason) {
              finishReason = delta.finishReason;
            }
            if (delta.thinkingDelta) {
              onThoughtHint(delta.thinkingDelta);
            }
            if (delta.textDelta) {
              accumulated += delta.textDelta;
              onTextChunk(delta.textDelta);
            }
            if (delta.done) {
              return false;
            }
          },
          {
            firstTextTimeoutMs,
            idleChunkTimeoutMs,
            hasReceivedText: () => accumulated.length > 0,
            hasSeenFinishReason: () => Boolean(finishReason),
            providerLabel: "OpenAI",
          }
        );
      }
    } catch (err) {
      if (err instanceof StreamStallError && !isAborted()) {
        streamStalledReason = err.message;
      } else {
        throw err;
      }
    }

    if (refusalMessage && !accumulated.trim()) {
      throw new Error(`مدل OpenAI از پاسخ‌گویی خودداری کرد: ${refusalMessage}`);
    }

    let repairedObj = repairAndParseJsonObject(accumulated);

    // Automatic non-streaming recovery if stream stalled, returned empty, or gave invalid/incomplete JSON
    if (!repairedObj && !usedNonStreamingFallback && !isAborted()) {
      onStartThinking();
      onStatusHint?.(
        streamStalledReason
          ? "استریم با تأخیر مواجه شد؛ در حال دریافت مستقیم پاسخ از OpenAI..."
          : "در حال تکمیل و بازیابی خروجی از OpenAI..."
      );

      const recoveryPrompt =
        finishReason === "length" || accumulated.length > 0
          ? `${prompt}\n\nهشدار مهم: پاسخ قبلی ناقص قطع شد. لطفاً تمام خروجی را در یک شیء JSON معتبر، کامل و کمی فشرده‌تر بنویس تا انتهای JSON بسته شود.`
          : prompt;

      const fallbackRes = await sendOpenAiChatRequest({
        baseUrl: execConfig.baseUrl,
        apiKey: execConfig.apiKey,
        model: execConfig.model,
        fullSystem,
        prompt: recoveryPrompt,
        stream: false,
        schema,
        level,
        timeoutMs: fallbackTimeoutMs,
        isAborted,
      });
      const rawJson = await fallbackRes.text();
      const parsedFallback = parseProviderJsonResponse(rawJson, "OpenAI") as {
        choices?: Array<{ finish_reason?: string; message?: { refusal?: string } }>;
      };
      if (parsedFallback?.choices?.[0]?.finish_reason) {
        finishReason = parsedFallback.choices[0].finish_reason;
      }
      if (parsedFallback?.choices?.[0]?.message?.refusal) {
        throw new Error(`مدل OpenAI از پاسخ‌گویی خودداری کرد: ${parsedFallback.choices[0].message.refusal}`);
      }
      const directText = extractOpenAiMessageText(parsedFallback);
      if (directText) {
        accumulated = directText;
        onTextChunk(directText);
        repairedObj = repairAndParseJsonObject(accumulated);
      }
    }

    if (repairedObj) {
      return JSON.stringify(repairedObj);
    }

    if (!accumulated.trim()) {
      if (streamStalledReason) {
        throw new Error(streamStalledReason);
      }
      return "";
    }

    const detail = finishReason === "length" ? "محدودیت سقف توکن مدل (finish_reason=length)" : `طول پاسخ: ${accumulated.length} کاراکتر`;
    throw new Error(`خروجی مدل OpenAI ساختار JSON معتبری نداشت (${detail}).`);
  }

  // Anthropic Messages API (streaming SSE + stall/JSON-repair non-streaming recovery)
  onStatusHint?.("در حال ارسال درخواست تحلیل به Anthropic...");
  let accumulated = "";
  let stopReason: string | undefined;
  let usedNonStreamingFallback = false;
  let streamStalledReason: string | undefined;

  try {
    const res = await sendAnthropicMessageRequest({
      baseUrl: execConfig.baseUrl,
      apiKey: execConfig.apiKey,
      model: execConfig.model,
      fullSystem,
      prompt,
      stream: true,
      timeoutMs: connectTimeoutMs,
      isAborted,
    });

    onStartThinking();
    onStatusHint?.("اتصال برقرار شد؛ در حال انتظار برای شروع تولید پاسخ Anthropic...");

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json") || !res.body) {
      usedNonStreamingFallback = true;
      const rawJson = await res.text();
      const directText = extractAnthropicMessageText(parseProviderJsonResponse(rawJson, "Anthropic"));
      if (directText) {
        accumulated = directText;
        onTextChunk(directText);
      }
    } else {
      await readSseLinesFromBody(
        res.body,
        isAborted,
        (trimmed) => {
          if (!trimmed.startsWith("data:")) return;
          const delta = parseAnthropicSseDataLine(trimmed.slice(5));
          if (delta.errorMessage) {
            throw new Error(delta.errorMessage);
          }
          if (delta.finishReason) {
            stopReason = delta.finishReason;
          }
          if (delta.thinkingDelta) {
            onThoughtHint(delta.thinkingDelta);
          }
          if (delta.textDelta) {
            accumulated += delta.textDelta;
            onTextChunk(delta.textDelta);
          }
          if (delta.done) {
            return false;
          }
        },
        {
          firstTextTimeoutMs,
          idleChunkTimeoutMs,
          hasReceivedText: () => accumulated.length > 0,
          hasSeenFinishReason: () => Boolean(stopReason),
          providerLabel: "Anthropic",
        }
      );
    }
  } catch (err) {
    if (err instanceof StreamStallError && !isAborted()) {
      streamStalledReason = err.message;
    } else {
      throw err;
    }
  }

  let repairedObj = repairAndParseJsonObject(accumulated);

  if (!repairedObj && !usedNonStreamingFallback && !isAborted()) {
    onStartThinking();
    onStatusHint?.(
      streamStalledReason
        ? "استریم با تأخیر مواجه شد؛ در حال دریافت مستقیم پاسخ از Anthropic..."
        : "در حال تکمیل و بازیابی خروجی از Anthropic..."
    );

    const recoveryPrompt =
      stopReason === "max_tokens" || accumulated.length > 0
        ? `${prompt}\n\nهشدار مهم: پاسخ قبلی ناقص قطع شد. لطفاً فقط یک شیء JSON معتبر، کامل و فشرده برگردان تا انتهای JSON بسته شود.`
        : prompt;

    const fallbackRes = await sendAnthropicMessageRequest({
      baseUrl: execConfig.baseUrl,
      apiKey: execConfig.apiKey,
      model: execConfig.model,
      fullSystem,
      prompt: recoveryPrompt,
      stream: false,
      timeoutMs: fallbackTimeoutMs,
      isAborted,
    });
    const rawJson = await fallbackRes.text();
    const directText = extractAnthropicMessageText(parseProviderJsonResponse(rawJson, "Anthropic"));
    if (directText) {
      accumulated = directText;
      onTextChunk(directText);
      repairedObj = repairAndParseJsonObject(accumulated);
    }
  }

  if (repairedObj) {
    return JSON.stringify(repairedObj);
  }

  if (!accumulated.trim()) {
    if (streamStalledReason) {
      throw new Error(streamStalledReason);
    }
    return "";
  }

  const detail = stopReason === "max_tokens" ? "محدودیت سقف توکن مدل (max_tokens)" : `طول پاسخ: ${accumulated.length} کاراکتر`;
  throw new Error(`خروجی مدل Anthropic ساختار JSON معتبری نداشت (${detail}).`);
}

export async function generateFeatureWalkthroughAcrossProviders(params: {
  execConfig: ProviderExecConfig;
  defaultAiClient: GoogleGenAI;
  prompt: string;
  systemInstruction: string;
  level: ReasoningLevel;
  schema: Record<string, unknown>;
}): Promise<string> {
  const { execConfig, defaultAiClient, prompt, systemInstruction, level, schema } = params;
  const featureTimeoutMs = 95_000;

  if (execConfig.provider === "gemini") {
    const client = execConfig.usedServerFallbackKey
      ? defaultAiClient
      : createGeminiClient(execConfig.apiKey);

    if (execConfig.model.startsWith("gemini-4")) {
      const interaction = await raceWithIdleTimeout(
        client.interactions.create({
          model: execConfig.model,
          input: prompt,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: level,
          },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema,
          },
          store: false,
        }),
        featureTimeoutMs,
        "تحلیل خط‌به‌خط قابلیت توسط جمینای بیش از حد طول کشید."
      );
      return extractJsonObjectText(interaction.output_text ?? "");
    }

    const response = await raceWithIdleTimeout(
      client.models.generateContent({
        model: execConfig.model,
        contents: prompt,
        config: {
          systemInstruction,
          responseMimeType: "application/json",
          responseJsonSchema: schema,
        },
      }),
      featureTimeoutMs,
      "تحلیل خط‌به‌خط قابلیت توسط جمینای بیش از حد طول کشید."
    );
    return extractJsonObjectText(response.text ?? "");
  }

  if (!execConfig.apiKey) {
    throw new Error("کلید API وارد نشده است.");
  }

  const fullSystem = buildJsonSchemaSystemPrompt(systemInstruction, schema);

  if (execConfig.provider === "openai") {
    const res = await sendOpenAiChatRequest({
      baseUrl: execConfig.baseUrl,
      apiKey: execConfig.apiKey,
      model: execConfig.model,
      fullSystem,
      prompt,
      stream: false,
      schema,
      level,
      timeoutMs: featureTimeoutMs,
    });
    const rawText = await res.text();
    const text = extractOpenAiMessageText(parseProviderJsonResponse(rawText, "OpenAI"));
    const repaired = repairAndParseJsonObject(text);
    return repaired ? JSON.stringify(repaired) : extractJsonObjectText(text);
  }

  // Anthropic Messages API
  const res = await sendAnthropicMessageRequest({
    baseUrl: execConfig.baseUrl,
    apiKey: execConfig.apiKey,
    model: execConfig.model,
    fullSystem,
    prompt,
    stream: false,
    timeoutMs: featureTimeoutMs,
  });
  const rawText = await res.text();
  const text = extractAnthropicMessageText(parseProviderJsonResponse(rawText, "Anthropic"));
  const repaired = repairAndParseJsonObject(text);
  return repaired ? JSON.stringify(repaired) : extractJsonObjectText(text);
}

