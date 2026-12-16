import { hasIgnoredDirSegment, shouldIgnorePath } from "./src/utils/pathFilter.ts";

export type AiStreamPhase = "connecting" | "thinking" | "generating";

export interface AiStreamProgressSnapshot {
  phase: AiStreamPhase;
  percent: number;
  streamedChars: number;
  projectTitle?: string;
  hasTitle: boolean;
  hasSummary: boolean;
  hasStory: boolean;
  hasChapters: boolean;
  hasFeatures: boolean;
  discoveredFeaturesCount: number;
  discoveredFeatureTitles: string[];
  thoughtHint?: string;
}

function unescapeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

export function sliceJsonArrayContentAfterKey(partialJson: string, key: string): string {
  const keyRegex = new RegExp(`"${key}"\\s*:\\s*\\[`);
  const match = keyRegex.exec(partialJson);
  if (!match) return "";

  const start = match.index + match[0].length;
  let depth = 1;
  let inString = false;
  let escaped = false;

  for (let i = start; i < partialJson.length; i++) {
    const ch = partialJson[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth++;
    } else if (ch === "]") {
      depth--;
      if (depth === 0) {
        return partialJson.slice(start, i);
      }
    }
  }
  return partialJson.slice(start);
}

export function extractStreamedAnalysisProgress(
  partialJson: string,
  phase: AiStreamPhase,
  thinkingEventsCount = 0,
  thoughtHint?: string
): AiStreamProgressSnapshot {
  const hasTitle = /"projectTitle"\s*:/.test(partialJson);
  const hasSummary = /"(?:appSummary|architectureHighlight)"\s*:/.test(partialJson);
  const hasStory = /"overviewStoryScript"\s*:/.test(partialJson);
  const hasChapters = /"overviewChapters"\s*:/.test(partialJson);
  const hasFeatures = /"features"\s*:/.test(partialJson);

  let projectTitle: string | undefined;
  const titleMatch = partialJson.match(/"projectTitle"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  if (titleMatch?.[1]) {
    projectTitle = unescapeJsonString(titleMatch[1]).trim() || undefined;
  }

  const featuresSlice = sliceJsonArrayContentAfterKey(partialJson, "features");
  const discoveredFeatureTitles: string[] = [];
  if (featuresSlice) {
    const featureTitleRegex = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = featureTitleRegex.exec(featuresSlice)) !== null) {
      const cleaned = unescapeJsonString(m[1]).trim();
      if (cleaned) discoveredFeatureTitles.push(cleaned);
    }
  }

  let percent = 6;
  if (phase === "thinking") {
    percent = Math.min(28, 10 + thinkingEventsCount * 3);
  } else if (phase === "generating") {
    let score = 30;
    if (hasTitle) score += 6;
    if (hasSummary) score += 8;
    if (hasStory) score += 16;
    if (hasChapters) score += 10;
    if (hasFeatures) score += 6;
    score += Math.min(20, discoveredFeatureTitles.length * 3);
    // Smooth bonus for streamed characters if JSON keys appear in unusual order
    const charBonus = Math.min(8, Math.floor(partialJson.length / 600));
    percent = Math.min(97, Math.max(30, score + charBonus));
  }

  return {
    phase,
    percent,
    streamedChars: partialJson.length,
    projectTitle,
    hasTitle,
    hasSummary,
    hasStory,
    hasChapters,
    hasFeatures,
    discoveredFeaturesCount: discoveredFeatureTitles.length,
    discoveredFeatureTitles,
    thoughtHint,
  };
}

export function sanitizeApiKey(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned === "MY_GEMINI_API_KEY") {
    return undefined;
  }
  return cleaned;
}

export function isIgnoredPath(filePath: unknown): boolean {
  return typeof filePath === "string" && filePath.length > 0 && shouldIgnorePath(filePath);
}

function containsIgnoredTextSegment(text: unknown): boolean {
  if (typeof text !== "string" || !text) return false;
  return hasIgnoredDirSegment(text) || /(?:^|[\s`"'(])node_modules(?:[\\/]|$)/.test(text);
}

export function sanitizeDigestForAI<T extends Record<string, unknown>>(digest: T): T {
  const droppedNodeIds = new Set<string>();

  const cleanRankedFiles = Array.isArray(digest.rankedFiles)
    ? digest.rankedFiles.filter((entry) => {
        if (!entry || typeof entry !== "object") return false;
        const rec = entry as { file?: unknown; symbols?: Array<{ id?: unknown }> };
        if (isIgnoredPath(rec.file)) {
          if (Array.isArray(rec.symbols)) {
            for (const sym of rec.symbols) {
              if (typeof sym?.id === "string") droppedNodeIds.add(sym.id);
            }
          }
          return false;
        }
        return true;
      })
    : digest.rankedFiles;

  const cleanKeyEdges = Array.isArray(digest.keyEdges)
    ? digest.keyEdges.filter((edge) => {
        if (!edge || typeof edge !== "object") return false;
        const rec = edge as { from?: unknown; to?: unknown };
        const from = typeof rec.from === "string" ? rec.from : "";
        const to = typeof rec.to === "string" ? rec.to : "";
        if (droppedNodeIds.has(from) || droppedNodeIds.has(to)) return false;
        if (containsIgnoredTextSegment(from) || containsIgnoredTextSegment(to)) return false;
        return true;
      })
    : digest.keyEdges;

  const cleanSampleIndexedPaths = Array.isArray(digest.sampleIndexedPaths)
    ? digest.sampleIndexedPaths.filter((p) => typeof p === "string" && !shouldIgnorePath(p))
    : digest.sampleIndexedPaths;

  const cleanGodNodes = Array.isArray(digest.godNodes)
    ? digest.godNodes.filter((g) => {
        if (!g || typeof g !== "object") return false;
        return !containsIgnoredTextSegment((g as { label?: unknown }).label);
      })
    : digest.godNodes;

  const cleanSurprisingConnections = Array.isArray(digest.surprisingConnections)
    ? digest.surprisingConnections.filter((item) => !containsIgnoredTextSegment(item))
    : digest.surprisingConnections;

  const cleanCommunities = Array.isArray(digest.communities)
    ? digest.communities.map((comm) => {
        if (!comm || typeof comm !== "object") return comm;
        const rec = comm as { sampleNodes?: unknown[] };
        if (!Array.isArray(rec.sampleNodes)) return comm;
        return {
          ...rec,
          sampleNodes: rec.sampleNodes.filter((s) => !containsIgnoredTextSegment(s)),
        };
      })
    : digest.communities;

  return {
    ...digest,
    rankedFiles: cleanRankedFiles,
    keyEdges: cleanKeyEdges,
    sampleIndexedPaths: cleanSampleIndexedPaths,
    godNodes: cleanGodNodes,
    surprisingConnections: cleanSurprisingConnections,
    communities: cleanCommunities,
  };
}

export function sanitizeFeaturePayload(input: {
  feature: unknown;
  subgraphNodes: unknown[];
  subgraphEdges: unknown[];
  sourceFiles: unknown;
}) {
  const droppedNodeIds = new Set<string>();
  const validNodeIds = new Set<string>();

  const cleanSubgraphNodes = input.subgraphNodes.filter(
    (node): node is Record<string, unknown> => {
      if (!node || typeof node !== "object") return false;
      const rec = node as { id?: unknown; source_file?: unknown };
      if (isIgnoredPath(rec.source_file)) {
        if (typeof rec.id === "string") droppedNodeIds.add(rec.id);
        return false;
      }
      if (typeof rec.id === "string") validNodeIds.add(rec.id);
      return true;
    }
  );

  const cleanSubgraphEdges = (Array.isArray(input.subgraphEdges) ? input.subgraphEdges : []).filter(
    (edge): edge is Record<string, unknown> => {
      if (!edge || typeof edge !== "object") return false;
      const rec = edge as { from?: unknown; to?: unknown };
      const from = typeof rec.from === "string" ? rec.from : "";
      const to = typeof rec.to === "string" ? rec.to : "";
      if (droppedNodeIds.has(from) || droppedNodeIds.has(to)) return false;
      if (validNodeIds.size > 0 && (!validNodeIds.has(from) || !validNodeIds.has(to))) {
        return false;
      }
      return true;
    }
  );

  const cleanSourceFiles: Record<string, string> = {};
  if (input.sourceFiles && typeof input.sourceFiles === "object" && !Array.isArray(input.sourceFiles)) {
    for (const [filePath, content] of Object.entries(
      input.sourceFiles as Record<string, unknown>
    )) {
      if (!shouldIgnorePath(filePath) && typeof content === "string") {
        cleanSourceFiles[filePath] = content;
      }
    }
  }

  let cleanFeature = input.feature;
  if (cleanFeature && typeof cleanFeature === "object") {
    const f = cleanFeature as {
      entryFile?: unknown;
      entryNodeId?: unknown;
      involvedFiles?: unknown;
      involvedNodeIds?: unknown;
    };
    cleanFeature = {
      ...f,
      entryFile: isIgnoredPath(f.entryFile) ? "" : f.entryFile,
      entryNodeId:
        typeof f.entryNodeId === "string" && droppedNodeIds.has(f.entryNodeId)
          ? ""
          : f.entryNodeId,
      involvedFiles: Array.isArray(f.involvedFiles)
        ? f.involvedFiles.filter((file) => typeof file === "string" && !shouldIgnorePath(file))
        : f.involvedFiles,
      involvedNodeIds: Array.isArray(f.involvedNodeIds)
        ? f.involvedNodeIds.filter((id) => typeof id === "string" && !droppedNodeIds.has(id))
        : f.involvedNodeIds,
    };
  }

  return {
    feature: cleanFeature,
    subgraphNodes: cleanSubgraphNodes,
    subgraphEdges: cleanSubgraphEdges,
    sourceFiles: cleanSourceFiles,
  };
}

export function extractFriendlyGeminiError(
  err: unknown,
  apiKey: string | undefined
): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (!apiKey) {
    return {
      status: 500,
      message:
        "کلید GEMINI_API_KEY تنظیم نشده است. در اجرای لوکال آن را داخل فایل .env یا .env.local قرار دهید (نه .gitignore) و در AI Studio از بخش Settings > Secrets اضافه کنید.",
    };
  }
  if (lower.includes("location is not supported")) {
    return {
      status: 403,
      message: `موقعیت جغرافیایی (IP) فعلی برای استفاده از Gemini API پشتیبانی نمی‌شود. برای اجرای لوکال از VPN یا تغییر IP به کشور مجاز استفاده کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("api_key_invalid") || lower.includes("api key not valid")) {
    return {
      status: 403,
      message: `کلید GEMINI_API_KEY معتبر نیست. لطفاً کلید را در فایل .env (اجرای لوکال) یا در بخش Settings > Secrets بررسی کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("permission_denied") || lower.includes("403")) {
    return {
      status: 403,
      message: `دسترسی کلید جمینای تایید نشد. لطفاً کلید API را در بخش Settings > Secrets یا فایل .env و همچنین وضعیت IP/VPN خود را بررسی کنید. (${rawMessage})`,
    };
  }
  if (lower.includes("resource_exhausted") || lower.includes("429")) {
    return {
      status: 429,
      message:
        "سهمیه درخواست جمینای موقتاً تکمیل شده است. لطفاً چند لحظه بعد دوباره تلاش کنید یا در بخش Settings > Secrets کلید دارای صورت‌حساب انتخاب کنید.",
    };
  }
  if (
    lower.includes("503") ||
    lower.includes("high demand") ||
    lower.includes("unavailable")
  ) {
    return {
      status: 503,
      message: "سرویس مدل جمینای موقتاً شلوغ است. لطفاً چند لحظه بعد دوباره تلاش کنید.",
    };
  }
  return {
    status: 500,
    message: `خطا در ارتباط با سرویس جمینای: ${rawMessage}`,
  };
}

export type ServerAiProviderId = "gemini" | "openai" | "anthropic";

export interface NormalizedProviderModel {
  id: string;
  label: string;
}

function isDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "metadata.google.internal" ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost")
  ) {
    return true;
  }

  // IPv6 private / link-local ranges
  if (host.includes(":")) {
    if (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd")
    ) {
      return true;
    }
  }

  // IPv4 literal check
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }

  return false;
}

export function validateAndNormalizeProviderBaseUrl(
  rawUrl: unknown,
  provider: ServerAiProviderId
): string {
  if (provider === "gemini") {
    return "https://generativelanguage.googleapis.com";
  }

  const fallback =
    provider === "openai" ? "https://api.openai.com/v1" : "https://api.anthropic.com";
  const text = typeof rawUrl === "string" && rawUrl.trim() ? rawUrl.trim() : fallback;

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("آدرس Base URL نامعتبر است. یک آدرس معتبر مثل https://api.openai.com/v1 وارد کنید.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("آدرس Base URL باید امن بوده و با https:// شروع شود.");
  }

  if (parsed.username || parsed.password) {
    throw new Error("آدرس Base URL نباید شامل نام کاربری یا رمز عبور باشد.");
  }

  if (isDisallowedHost(parsed.hostname)) {
    throw new Error("آدرس Base URL مجاز نیست (شبکه‌های داخلی یا localhost مسدود هستند).");
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (provider === "openai") {
    return cleanPath === "" ? `${parsed.origin}/v1` : `${parsed.origin}${cleanPath}`;
  }

  // Anthropic endpoints always reside under /v1
  return cleanPath.endsWith("/v1")
    ? `${parsed.origin}${cleanPath}`
    : `${parsed.origin}${cleanPath}/v1`;
}

export function parseProviderModelsResponse(
  provider: ServerAiProviderId,
  payload: unknown
): NormalizedProviderModel[] {
  const seen = new Set<string>();
  const results: NormalizedProviderModel[] = [];

  if (provider === "gemini") {
    const models = (payload as { models?: unknown[] } | null)?.models;
    if (Array.isArray(models)) {
      for (const item of models) {
        if (!item || typeof item !== "object") continue;
        const rec = item as {
          name?: unknown;
          displayName?: unknown;
          supportedGenerationMethods?: unknown;
        };
        if (typeof rec.name !== "string") continue;
        const methods = Array.isArray(rec.supportedGenerationMethods)
          ? rec.supportedGenerationMethods
          : [];
        if (methods.length > 0 && !methods.includes("generateContent")) continue;

        const id = rec.name.replace(/^models\//, "").trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label =
          typeof rec.displayName === "string" && rec.displayName.trim()
            ? `${id} — ${rec.displayName.trim()}`
            : id;
        results.push({ id, label });
      }
    }
    return results.sort((a, b) => a.id.localeCompare(b.id));
  }

  const list = Array.isArray((payload as { data?: unknown[] } | null)?.data)
    ? (payload as { data: unknown[] }).data
    : Array.isArray((payload as { models?: unknown[] } | null)?.models)
      ? (payload as { models: unknown[] }).models
      : [];

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { id?: unknown; display_name?: unknown; name?: unknown };
    const rawId =
      typeof rec.id === "string"
        ? rec.id
        : typeof rec.name === "string"
          ? rec.name
          : "";
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof rec.display_name === "string" && rec.display_name.trim()
        ? `${id} — ${rec.display_name.trim()}`
        : id;
    results.push({ id, label: displayName });
  }

  if (provider === "openai") {
    const priorityRank = (id: string) => {
      if (/^(gpt-4|gpt-5|o1|o3|o4|chatgpt)/i.test(id)) return 0;
      if (/^(gpt-|claude-|deepseek-|gemini-)/i.test(id)) return 1;
      return 2;
    };
    return results.sort(
      (a, b) => priorityRank(a.id) - priorityRank(b.id) || a.id.localeCompare(b.id)
    );
  }

  return results.sort((a, b) => a.id.localeCompare(b.id));
}

export function stripMarkdownJsonFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

/**
 * Extracts the first complete JSON object `{ ... }` from model output,
 * handling markdown code fences and any prose before/after the JSON payload.
 */
export function extractJsonObjectText(raw: string): string {
  const stripped = stripMarkdownJsonFences(raw);
  if (stripped.startsWith("{") && stripped.endsWith("}")) {
    return stripped;
  }

  // Check if there is an inner fenced JSON block anywhere in the response
  const innerFence = stripped.match(/```(?:json)?\s*\n?(\{[\s\S]*\})\s*\n?```/i);
  const candidate = innerFence?.[1]?.trim() || stripped;

  const firstBrace = candidate.indexOf("{");
  if (firstBrace === -1) {
    return candidate;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = firstBrace; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return candidate.slice(firstBrace, i + 1).trim();
      }
    }
  }

  return candidate.slice(firstBrace).trim();
}

export interface ParsedSseDelta {
  textDelta?: string;
  thinkingDelta?: string;
  errorMessage?: string;
  done?: boolean;
}

function flattenContentParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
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

export function parseOpenAiSseDataLine(dataStr: string): ParsedSseDelta {
  const trimmed = dataStr.trim();
  if (!trimmed) return {};
  if (trimmed === "[DONE]") return { done: true };

  let parsed: {
    error?: { message?: string } | string;
    choices?: Array<{
      delta?: {
        content?: unknown;
        reasoning?: string | null;
        reasoning_content?: string | null;
      };
      message?: {
        content?: unknown;
      };
    }>;
  };

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {};
  }

  if (parsed?.error) {
    const errMsg =
      typeof parsed.error === "string"
        ? parsed.error
        : parsed.error?.message || "خطای نامشخص در استریم OpenAI";
    return { errorMessage: errMsg };
  }

  const choice = parsed?.choices?.[0];
  const delta = choice?.delta;
  const reasoning = delta?.reasoning_content || delta?.reasoning;
  const thinkingDelta =
    typeof reasoning === "string" && reasoning.trim()
      ? reasoning.trim().slice(0, 140)
      : undefined;

  const textDelta =
    flattenContentParts(delta?.content) || flattenContentParts(choice?.message?.content);

  return {
    ...(thinkingDelta ? { thinkingDelta } : {}),
    ...(textDelta ? { textDelta } : {}),
  };
}

export function parseAnthropicSseDataLine(dataStr: string): ParsedSseDelta {
  const trimmed = dataStr.trim();
  if (!trimmed) return {};
  if (trimmed === "[DONE]") return { done: true };

  let evt: {
    type?: string;
    delta?: { type?: string; text?: string; thinking?: string };
    content_block?: { type?: string; text?: string; thinking?: string };
    error?: { message?: string } | string;
  };

  try {
    evt = JSON.parse(trimmed);
  } catch {
    return {};
  }

  if (evt?.type === "error" || evt?.error) {
    const errMsg =
      typeof evt.error === "string"
        ? evt.error
        : evt.error?.message || "خطای نامشخص در استریم Anthropic";
    return { errorMessage: errMsg };
  }

  if (evt?.type === "message_stop") {
    return { done: true };
  }

  if (evt?.type === "content_block_start" && evt.content_block) {
    if (evt.content_block.type === "text" && typeof evt.content_block.text === "string" && evt.content_block.text) {
      return { textDelta: evt.content_block.text };
    }
    if (evt.content_block.type === "thinking" && typeof evt.content_block.thinking === "string" && evt.content_block.thinking) {
      return { thinkingDelta: evt.content_block.thinking.trim().slice(0, 140) || undefined };
    }
  }

  if (evt?.type === "content_block_delta" && evt.delta) {
    if (evt.delta.type === "thinking_delta" && typeof evt.delta.thinking === "string") {
      return { thinkingDelta: evt.delta.thinking.trim().slice(0, 140) || undefined };
    }
    if (evt.delta.type === "text_delta" && typeof evt.delta.text === "string") {
      return { textDelta: evt.delta.text };
    }
  }

  return {};
}

