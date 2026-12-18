import { GoogleGenAI } from "@google/genai";
import {
  extractFriendlyGeminiError,
  extractJsonObjectText,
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

async function readResponseTextWithTimeout(
  res: Response,
  timeoutMs: number,
  isAborted: () => boolean,
  providerLabel: string
): Promise<string> {
  const reader = res.body ? res.body.getReader() : null;
  let readPromise: Promise<string>;
  if (reader) {
    const decoder = new TextDecoder();
    let text = "";
    readPromise = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
        return text;
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    })();
  } else {
    readPromise = res.text();
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let pollAbort: ReturnType<typeof setInterval> | undefined;
  const cancelBody = () => {
    if (reader) {
      reader.cancel().catch(() => {});
    }
  };

  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      cancelBody();
      reject(
        new StreamStallError(
          `اتصال به سرور ${providerLabel} بیش از حد طول کشید (${Math.round(timeoutMs / 1000)} ثانیه).`
        )
      );
    }, timeoutMs);
    pollAbort = setInterval(() => {
      if (isAborted()) {
        cancelBody();
        reject(new StreamStallError(`اتصال به سرور ${providerLabel} به‌دلیل لغو درخواست متوقف شد.`));
      }
    }, 400);
  });

  try {
    return await Promise.race([readPromise, guard]);
  } finally {
    if (timer) clearTimeout(timer);
    if (pollAbort) clearInterval(pollAbort);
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

function createProviderHttpError(
  provider: ServerAiProviderId,
  status: number,
  rawBody: string
): Error {
  const formatted = formatHttpProviderError(provider, status, rawBody);
  const err = new Error(formatted.message) as Error & { statusCode?: number };
  err.statusCode = formatted.status;
  return err;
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
  if (
    err instanceof StreamStallError ||
    /بیش از حد طول کشید|متوقف ماند|متوقف شد|timeout/i.test(msg)
  ) {
    return {
      status: 504,
      message: msg.startsWith("خطا") ? msg : `خطا در ارتباط با ${label}: ${msg}`,
    };
  }
  const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
  if (
    typeof statusCode === "number" &&
    Number.isFinite(statusCode) &&
    statusCode >= 400 &&
    statusCode <= 599
  ) {
    return {
      status: statusCode,
      message: msg,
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

function extractOpenAiMessageText(payload: unknown): string {
  const rec = payload as {
    error?: { message?: string } | string;
    output_text?: unknown;
    output?: Array<{
      content?: Array<{ text?: unknown; content?: unknown }>;
    }>;
    choices?: Array<{
      message?: {
        content?: unknown;
        parsed?: unknown;
        tool_calls?: Array<{ function?: { arguments?: unknown } }>;
        function_call?: { arguments?: unknown };
        reasoning_content?: unknown;
        reasoning?: unknown;
      };
      delta?: {
        content?: unknown;
      };
      text?: unknown;
    }>;
  } | null;

  if (rec?.error) {
    const msg = typeof rec.error === "string" ? rec.error : rec.error.message || "خطای نامشخص OpenAI";
    throw new Error(msg);
  }

  const readParts = (rawContent: unknown): string => {
    if (typeof rawContent === "string") return rawContent;
    if (Array.isArray(rawContent)) {
      return rawContent
        .map((part) => {
          if (typeof part === "string") return part;
          if (!part || typeof part !== "object") return "";
          const p = part as { text?: unknown; content?: unknown; json?: unknown };
          if (typeof p.text === "string") return p.text;
          if (p.text && typeof p.text === "object" && typeof (p.text as { value?: unknown }).value === "string") {
            return (p.text as { value: string }).value;
          }
          if (typeof p.content === "string") return p.content;
          if (p.json && typeof p.json === "object") return JSON.stringify(p.json);
          return "";
        })
        .join("");
    }
    if (rawContent && typeof rawContent === "object") {
      return JSON.stringify(rawContent);
    }
    return "";
  };

  const firstChoice = rec?.choices?.[0];
  const msg = firstChoice?.message;

  const directText = readParts(msg?.content);
  if (directText.trim()) return directText;

  if (msg?.parsed && typeof msg.parsed === "object") {
    return JSON.stringify(msg.parsed);
  }

  const toolArgs = msg?.tool_calls?.[0]?.function?.arguments;
  if (typeof toolArgs === "string" && toolArgs.trim()) {
    return toolArgs;
  }

  const fnArgs = msg?.function_call?.arguments;
  if (typeof fnArgs === "string" && fnArgs.trim()) {
    return fnArgs;
  }

  const deltaText = readParts(firstChoice?.delta?.content);
  if (deltaText.trim()) return deltaText;

  if (typeof firstChoice?.text === "string" && firstChoice.text.trim()) {
    return firstChoice.text;
  }

  if (typeof rec?.output_text === "string" && rec.output_text.trim()) {
    return rec.output_text;
  }

  if (Array.isArray(rec?.output)) {
    const responsesOut = rec.output
      .map((item) => readParts(item?.content))
      .join("")
      .trim();
    if (responsesOut) return responsesOut;
  }

  // Last resort for OpenAI-compatible reasoning proxies that emit JSON inside reasoning fields
  const reasoningFallback =
    typeof msg?.reasoning_content === "string"
      ? msg.reasoning_content
      : typeof msg?.reasoning === "string"
        ? msg.reasoning
        : "";
  if (reasoningFallback.trim() && repairAndParseJsonObject(reasoningFallback)) {
    return reasoningFallback;
  }

  return directText;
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
  level?: ReasoningLevel;
  timeoutMs?: number;
  disableJsonFormat?: boolean;
  isAborted?: () => boolean;
}): Promise<Response> {
  const isReasoningModel = /(?:^|\/)(?:o1|o3|o4|gpt-5)/i.test(params.model);

  type FormatMode = "json_object" | "none";
  type TokenMode = "max_completion_tokens" | "max_tokens" | "none";

  // Always use fast json_object (never slow strict:true CFG compilation) and non-streaming requests
  let formatMode: FormatMode = params.disableJsonFormat ? "none" : "json_object";
  let tokenMode: TokenMode = isReasoningModel ? "max_completion_tokens" : "max_tokens";
  let tokenLimit = 16384;
  let includeReasoningEffort = isReasoningModel && !/(?:^|\/)o1-(?:mini|preview)/i.test(params.model);
  let mergeSystemIntoUser = false;
  const timeoutMs = params.timeoutMs ?? 180_000;
  const isAborted = params.isAborted ?? (() => false);

  const doRequest = () => {
    const messages = mergeSystemIntoUser
      ? [{ role: "user", content: `${params.fullSystem}\n\n${params.prompt}` }]
      : [
          { role: "system", content: params.fullSystem },
          { role: "user", content: params.prompt },
        ];

    const body: Record<string, unknown> = {
      model: params.model,
      stream: false,
      messages,
    };
    if (tokenMode === "max_completion_tokens") {
      body.max_completion_tokens = tokenLimit;
    } else if (tokenMode === "max_tokens") {
      body.max_tokens = tokenLimit;
    }
    if (includeReasoningEffort && params.level) {
      body.reasoning_effort = params.level;
    }
    if (formatMode === "json_object") {
      body.response_format = { type: "json_object" };
    }

    return fetchWithAbortTimeout(
      `${params.baseUrl}/chat/completions`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
      isAborted,
      "OpenAI"
    );
  };

  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await doRequest();
    if (res.ok) return res;

    const errText = await readResponseTextWithTimeout(res, timeoutMs, isAborted, "OpenAI").catch(
      (readErr) => {
        if (readErr instanceof StreamStallError) throw readErr;
        return "";
      }
    );
    if (res.status !== 400) {
      throw createProviderHttpError("openai", res.status, errText);
    }

    let changed = false;
    if (/reasoning_effort/i.test(errText) && includeReasoningEffort) {
      includeReasoningEffort = false;
      changed = true;
    }
    if (
      /4096|less than or equal|maximum context length|at most \d+|(?:max_tokens|max_completion_tokens).*too large/i.test(
        errText
      ) &&
      tokenLimit > 4096
    ) {
      tokenLimit = 4096;
      changed = true;
    } else if (/max_tokens/i.test(errText) && tokenMode === "max_tokens") {
      tokenMode = /max_completion_tokens/i.test(errText) ? "max_completion_tokens" : "none";
      changed = true;
    } else if (/max_completion_tokens/i.test(errText) && tokenMode === "max_completion_tokens") {
      tokenMode = "none";
      changed = true;
    }
    if (
      /response_format|json_schema|json_object|additionalProperties|strict|unsupported|not supported/i.test(
        errText
      ) &&
      formatMode === "json_object"
    ) {
      formatMode = "none";
      changed = true;
    }
    if (
      /(?:role|system).*not supported|does not support.*system/i.test(errText) &&
      !mergeSystemIntoUser
    ) {
      mergeSystemIntoUser = true;
      changed = true;
    }

    if (!changed) {
      throw createProviderHttpError("openai", res.status, errText);
    }
  }

  throw createProviderHttpError("openai", 400, "پارامترهای درخواست با این مدل سازگار نبود.");
}

async function sendAnthropicMessageRequest(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  fullSystem: string;
  prompt: string;
  timeoutMs?: number;
  isAborted?: () => boolean;
}): Promise<Response> {
  const defaultMaxTokens = /claude-3-(?:opus|sonnet|haiku)-2024/i.test(params.model) ? 4096 : 8192;
  const timeoutMs = params.timeoutMs ?? 180_000;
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
          accept: "application/json",
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: maxTokens,
          stream: false,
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
    const errText = await readResponseTextWithTimeout(res, timeoutMs, isAborted, "Anthropic").catch(
      (readErr) => {
        if (readErr instanceof StreamStallError) throw readErr;
        return "";
      }
    );
    if (/max_tokens/i.test(errText)) {
      res = await makeRequest(4096);
    } else {
      throw createProviderHttpError("anthropic", res.status, errText);
    }
  }

  if (!res.ok) {
    const errText = await readResponseTextWithTimeout(res, timeoutMs, isAborted, "Anthropic").catch(
      (readErr) => {
        if (readErr instanceof StreamStallError) throw readErr;
        return "";
      }
    );
    throw createProviderHttpError("anthropic", res.status, errText);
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

  const requestTimeoutMs = streamTimeouts?.fallbackTimeoutMs ?? 180_000;

  if (execConfig.provider === "gemini") {
    const client = execConfig.usedServerFallbackKey
      ? defaultAiClient
      : createGeminiClient(execConfig.apiKey);

    const runGeminiInteractions = async (
      targetModel: string,
      passThinkingLevel: boolean,
      timeoutMs: number
    ): Promise<string> => {
      const interaction = await raceWithIdleTimeout(
        client.interactions.create({
          model: targetModel,
          input: prompt,
          system_instruction: systemInstruction,
          ...(passThinkingLevel
            ? {
                generation_config: {
                  thinking_level: level,
                  thinking_summaries: "auto",
                },
              }
            : {}),
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema,
          },
          stream: false,
          store: false,
        }),
        timeoutMs,
        `دریافت پاسخ از مدل ${targetModel} بیش از حد طول کشید (${Math.round(timeoutMs / 1000)} ثانیه).`
      );

      if (isAborted()) return "";

      let rawOutput = typeof interaction.output_text === "string" ? interaction.output_text.trim() : "";
      if (!rawOutput && Array.isArray(interaction.steps)) {
        const parts: string[] = [];
        for (const step of interaction.steps) {
          if (step.type === "model_output" && Array.isArray(step.content)) {
            for (const item of step.content) {
              if (item.type === "text" && typeof item.text === "string") {
                parts.push(item.text);
              }
            }
          }
        }
        rawOutput = parts.join("").trim();
      }
      return extractJsonObjectText(rawOutput);
    };

    const runGeminiGenerateContent = async (
      targetModel: string,
      timeoutMs: number
    ): Promise<string> => {
      const supportsThinkingBudget = /2\.5|thinking/i.test(targetModel);
      const thinkingBudget = level === "low" ? 1024 : level === "medium" ? 4096 : 8192;
      const response = await raceWithIdleTimeout(
        client.models.generateContent({
          model: targetModel,
          contents: prompt,
          config: {
            systemInstruction,
            responseMimeType: "application/json",
            responseJsonSchema: schema,
            ...(supportsThinkingBudget
              ? {
                  thinkingConfig: {
                    thinkingBudget,
                    includeThoughts: false,
                  },
                }
              : {}),
          },
        }),
        timeoutMs,
        `دریافت پاسخ از مدل ${targetModel} بیش از حد طول کشید (${Math.round(timeoutMs / 1000)} ثانیه).`
      );

      if (isAborted()) return "";

      let rawOutput = "";
      const parts = response.candidates?.[0]?.content?.parts;
      if (Array.isArray(parts)) {
        rawOutput = parts
          .filter(
            (p) =>
              !(p as { thought?: boolean }).thought &&
              typeof (p as { text?: unknown }).text === "string"
          )
          .map((p) => (p as { text: string }).text)
          .join("");
      } else if (typeof response.text === "string") {
        rawOutput = response.text;
      }

      return extractJsonObjectText(rawOutput.trim());
    };

    const isTransientGeminiFailoverError = (err: unknown): boolean => {
      if (err instanceof StreamStallError) return true;
      const msg = err instanceof Error ? err.message : String(err);
      return /503|504|UNAVAILABLE|high demand|overloaded|timed?\s*out|بیش از حد طول کشید/i.test(
        msg
      );
    };

    onStartThinking();
    onStatusHint?.(`در حال ارسال درخواست مستقیم به Gemini (${execConfig.model})...`);

    const useInteractions = /^gemini-(?:4|3\.5)/i.test(execConfig.model);
    let extracted = "";

    if (useInteractions) {
      const primaryTimeoutMs = /^gemini-4/i.test(execConfig.model)
        ? Math.min(requestTimeoutMs, 25_000)
        : requestTimeoutMs;

      try {
        extracted = await runGeminiInteractions(
          execConfig.model,
          /^gemini-4/i.test(execConfig.model),
          primaryTimeoutMs
        );
      } catch (primaryErr) {
        if (isAborted() || !isTransientGeminiFailoverError(primaryErr)) {
          throw primaryErr;
        }
        onStatusHint?.(
          `مدل ${execConfig.model} با تأخیر یا ترافیک مواجه شد؛ در حال دریافت سریع پاسخ از gemini-3.5-flash-lite...`
        );
        try {
          extracted = await runGeminiInteractions(
            "gemini-3.5-flash-lite",
            false,
            Math.min(requestTimeoutMs, 45_000)
          );
        } catch (secondaryErr) {
          if (isAborted() || !isTransientGeminiFailoverError(secondaryErr)) {
            throw secondaryErr;
          }
          onStatusHint?.("در حال دریافت پاسخ جایگزین از gemini-2.5-flash...");
          extracted = await runGeminiGenerateContent("gemini-2.5-flash", 60_000);
        }
      }
    } else {
      try {
        extracted = await runGeminiGenerateContent(execConfig.model, requestTimeoutMs);
      } catch (primaryErr) {
        if (isAborted() || !isTransientGeminiFailoverError(primaryErr)) {
          throw primaryErr;
        }
        onStatusHint?.(
          `مدل ${execConfig.model} شلوغ است؛ در حال دریافت سریع پاسخ از gemini-3.5-flash-lite...`
        );
        extracted = await runGeminiInteractions(
          "gemini-3.5-flash-lite",
          false,
          Math.min(requestTimeoutMs, 45_000)
        );
      }
    }

    if (extracted) {
      onTextChunk(extracted);
      return extracted;
    }
    if (isAborted()) return "";
    throw new Error(
      `مدل جمینای (${execConfig.model}) پاسخ متنی خالی برگرداند. لطفاً دوباره تلاش کنید یا مدل دیگری را امتحان کنید.`
    );
  }

  if (!execConfig.apiKey) {
    throw new Error("کلید API وارد نشده است.");
  }

  const fullSystem = buildJsonSchemaSystemPrompt(systemInstruction, schema);

  if (execConfig.provider === "openai") {
    onStartThinking();
    onStatusHint?.(`در حال ارسال درخواست مستقیم به OpenAI (${execConfig.model})...`);

    const executeOpenAiOnce = async (activePrompt: string, disableJsonFormat = false) => {
      const res = await sendOpenAiChatRequest({
        baseUrl: execConfig.baseUrl,
        apiKey: execConfig.apiKey!,
        model: execConfig.model,
        fullSystem,
        prompt: activePrompt,
        level,
        timeoutMs: requestTimeoutMs,
        disableJsonFormat,
        isAborted,
      });

      const rawJson = await readResponseTextWithTimeout(
        res,
        requestTimeoutMs,
        isAborted,
        "OpenAI"
      );
      const parsedPayload = parseProviderJsonResponse(rawJson, "OpenAI") as {
        choices?: Array<{ finish_reason?: string; message?: { refusal?: string } }>;
      };
      const finishReason = parsedPayload?.choices?.[0]?.finish_reason;
      const refusal = parsedPayload?.choices?.[0]?.message?.refusal;
      if (refusal) {
        throw new Error(`مدل OpenAI از پاسخ‌گویی خودداری کرد: ${refusal}`);
      }
      return {
        text: extractOpenAiMessageText(parsedPayload),
        finishReason,
        choicesCount: Array.isArray(parsedPayload?.choices) ? parsedPayload.choices.length : 0,
      };
    };

    const firstPass = await executeOpenAiOnce(prompt, false);
    let accumulated = firstPass.text;
    let finishReason = firstPass.finishReason;
    let choicesCount = firstPass.choicesCount;
    let repairedObj = repairAndParseJsonObject(accumulated);

    if (finishReason === "content_filter" && !accumulated.trim()) {
      throw new Error(
        `مدل OpenAI (${execConfig.model}) به‌دلیل فیلتر محتوا (content_filter) پاسخی برنگرداند. لطفاً مدل دیگری انتخاب کنید یا دوباره تلاش کنید.`
      );
    }

    if (!repairedObj && !isAborted()) {
      if (finishReason === "length" || accumulated.trim().length > 0) {
        onStatusHint?.("در حال تکمیل و فشرده‌سازی خروجی JSON از OpenAI...");
        const recoveryPrompt = `${prompt}\n\nهشدار مهم: پاسخ قبلی به‌علت طولانی بودن ناقص ماند. لطفاً تمام خروجی را در یک شیء JSON معتبر، کامل و کمی فشرده‌تر برگردان تا ساختار JSON تا انتها بسته شود.`;
        const secondPass = await executeOpenAiOnce(recoveryPrompt, false);
        if (secondPass.text) {
          accumulated = secondPass.text;
          finishReason = secondPass.finishReason;
          choicesCount = secondPass.choicesCount;
          repairedObj = repairAndParseJsonObject(accumulated);
        }
      } else {
        onStatusHint?.("پاسخ اولیه OpenAI خالی بود؛ در حال ارسال درخواست سازگارتر...");
        const fallbackPrompt = `${prompt}\n\nتوجه: خروجی را فقط به شکل یک شیء JSON کامل و معتبر (شروع با { و پایان با }) داخل متن پاسخ بنویس.`;
        const secondPass = await executeOpenAiOnce(fallbackPrompt, true);
        if (secondPass.text) {
          accumulated = secondPass.text;
          finishReason = secondPass.finishReason;
          choicesCount = secondPass.choicesCount;
          repairedObj = repairAndParseJsonObject(accumulated);
        }
      }
    }

    if (repairedObj) {
      const serialized = JSON.stringify(repairedObj);
      onTextChunk(serialized);
      return serialized;
    }

    if (!accumulated.trim()) {
      if (finishReason === "length") {
        throw new Error(
          "مدل OpenAI سقف توکن خود را صرف استدلال کرد و متن خروجی تولید نشد. لطفاً پلن سریع‌تر یا مدل دیگری انتخاب کنید."
        );
      }
      if (isAborted()) return "";
      const detail = finishReason ? `finish_reason=${finishReason}` : `choices=${choicesCount}`;
      throw new Error(
        `مدل OpenAI (${execConfig.model}) پاسخ متنی خالی برگرداند (${detail}). لطفاً مدل دیگری انتخاب کنید یا دوباره تلاش کنید.`
      );
    }

    const detail =
      finishReason === "length"
        ? "محدودیت سقف توکن مدل (finish_reason=length)"
        : `طول پاسخ: ${accumulated.length} کاراکتر`;
    throw new Error(`خروجی مدل OpenAI ساختار JSON معتبری نداشت (${detail}).`);
  }

  // Anthropic Messages API (direct non-streaming + compact JSON recovery)
  onStartThinking();
  onStatusHint?.(`در حال ارسال درخواست مستقیم به Anthropic (${execConfig.model})...`);

  const executeAnthropicOnce = async (activePrompt: string) => {
    const res = await sendAnthropicMessageRequest({
      baseUrl: execConfig.baseUrl,
      apiKey: execConfig.apiKey!,
      model: execConfig.model,
      fullSystem,
      prompt: activePrompt,
      timeoutMs: requestTimeoutMs,
      isAborted,
    });
    const rawJson = await readResponseTextWithTimeout(
      res,
      requestTimeoutMs,
      isAborted,
      "Anthropic"
    );
    const parsedPayload = parseProviderJsonResponse(rawJson, "Anthropic") as {
      stop_reason?: string;
    };
    return {
      text: extractAnthropicMessageText(parsedPayload),
      stopReason: parsedPayload?.stop_reason,
    };
  };

  const firstAnthropic = await executeAnthropicOnce(prompt);
  let accumulated = firstAnthropic.text;
  let stopReason = firstAnthropic.stopReason;
  let repairedObj = repairAndParseJsonObject(accumulated);

  if (!repairedObj && !isAborted() && (stopReason === "max_tokens" || accumulated.trim().length > 0)) {
    onStatusHint?.("در حال تکمیل خروجی JSON از Anthropic...");
    const recoveryPrompt = `${prompt}\n\nهشدار مهم: پاسخ قبلی ناقص قطع شد. لطفاً فقط یک شیء JSON معتبر، کامل و فشرده برگردان تا انتهای JSON بسته شود.`;
    const secondAnthropic = await executeAnthropicOnce(recoveryPrompt);
    if (secondAnthropic.text) {
      accumulated = secondAnthropic.text;
      stopReason = secondAnthropic.stopReason;
      repairedObj = repairAndParseJsonObject(accumulated);
    }
  }

  if (repairedObj) {
    const serialized = JSON.stringify(repairedObj);
    onTextChunk(serialized);
    return serialized;
  }

  if (!accumulated.trim()) {
    if (isAborted()) return "";
    const detail = stopReason ? `stop_reason=${stopReason}` : "empty content";
    throw new Error(
      `مدل Anthropic (${execConfig.model}) پاسخ متنی خالی برگرداند (${detail}). لطفاً دوباره تلاش کنید یا مدل دیگری انتخاب کنید.`
    );
  }

  const detail =
    stopReason === "max_tokens"
      ? "محدودیت سقف توکن مدل (max_tokens)"
      : `طول پاسخ: ${accumulated.length} کاراکتر`;
  throw new Error(`خروجی مدل Anthropic ساختار JSON معتبری نداشت (${detail}).`);
}

export async function generateFeatureWalkthroughAcrossProviders(params: {
  execConfig: ProviderExecConfig;
  defaultAiClient: GoogleGenAI;
  prompt: string;
  systemInstruction: string;
  level: ReasoningLevel;
  schema: Record<string, unknown>;
  isAborted?: () => boolean;
  onStartThinking?: () => void;
  onThoughtHint?: (hint?: string) => void;
  onTextChunk?: (delta: string) => void;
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
    isAborted = () => false,
    onStartThinking = () => {},
    onThoughtHint = () => {},
    onTextChunk = () => {},
    onStatusHint,
    streamTimeouts,
  } = params;

  const featureReasoningLevel: ReasoningLevel =
    execConfig.provider === "openai"
      ? level === "high"
        ? "medium"
        : "low"
      : level;

  return streamProjectAnalysisAcrossProviders({
    execConfig,
    defaultAiClient,
    prompt,
    systemInstruction,
    level: featureReasoningLevel,
    schema,
    isAborted,
    onStartThinking,
    onThoughtHint,
    onTextChunk,
    onStatusHint,
    streamTimeouts: {
      fallbackTimeoutMs: streamTimeouts?.fallbackTimeoutMs ?? 180_000,
    },
  });
}

