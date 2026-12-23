import zlib from "node:zlib";
import { hasIgnoredDirSegment, shouldIgnorePath } from "./src/utils/pathFilter.ts";
import { deduplicateAndValidateFeatures } from "./src/utils/featureDiscovery.ts";

export type AiStreamPhase = "connecting" | "thinking" | "generating";

export interface AiStreamProgressSnapshot {
  phase: AiStreamPhase;
  percent: number;
  streamedChars: number;
  elapsedSeconds?: number;
  thinkingCount?: number;
  statusHint?: string;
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

export function getExpectedAnalysisDurationSeconds(
  reasoningLevel: string | undefined,
  isFeatureWalkthrough = false
): number {
  const level = (reasoningLevel || "medium").toLowerCase();
  if (isFeatureWalkthrough) {
    if (level === "low") return 42;
    if (level === "high") return 120;
    return 75;
  }
  if (level === "low") return 40;
  if (level === "high") return 130;
  return 75;
}

export function computeSmoothWaitingPercent(params: {
  startPercent: number;
  maxPercent: number;
  elapsedSeconds: number;
  thinkingEventsCount?: number;
  expectedDurationSeconds?: number;
}): number {
  const { startPercent, maxPercent, elapsedSeconds, thinkingEventsCount = 0 } = params;
  const span = Math.max(0, maxPercent - startPercent);
  const safeElapsed = Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0);
  const safeEvents = Math.max(0, Number.isFinite(thinkingEventsCount) ? thinkingEventsCount : 0);
  // Drive smoothly from wall-clock elapsed seconds, falling back to heartbeat ticks
  // so progress never stalls artificially at 40-42% while waiting for non-streaming models.
  const effectiveSeconds = Math.max(safeElapsed, safeEvents * 1.2);
  const expected = Math.max(20, params.expectedDurationSeconds ?? 65);
  const tau = expected * 0.55;
  const ratio = 1 - Math.exp(-effectiveSeconds / tau);
  return Math.min(maxPercent, Math.round(startPercent + span * ratio));
}

export function extractStreamedAnalysisProgress(
  partialJson: string,
  phase: AiStreamPhase,
  thinkingEventsCount = 0,
  thoughtHint?: string,
  elapsedSeconds = 0,
  statusHint?: string,
  expectedDurationSeconds?: number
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

  let percent = Math.min(13, 6 + Math.floor(Math.max(0, elapsedSeconds) / 2));
  if (phase === "thinking") {
    percent = computeSmoothWaitingPercent({
      startPercent: 14,
      maxPercent: 92,
      elapsedSeconds,
      thinkingEventsCount,
      expectedDurationSeconds: expectedDurationSeconds ?? 75,
    });
  } else if (phase === "generating") {
    let score = 34;
    if (hasTitle) score += 6;
    if (hasSummary) score += 8;
    if (hasStory) score += 16;
    if (hasChapters) score += 10;
    if (hasFeatures) score += 6;
    score += Math.min(16, discoveredFeatureTitles.length * 3);
    // Smooth bonus for streamed characters if JSON keys appear in unusual order
    const charBonus = Math.min(8, Math.floor(partialJson.length / 600));
    percent = Math.min(97, Math.max(34, score + charBonus));
  }

  return {
    phase,
    percent,
    streamedChars: partialJson.length,
    elapsedSeconds: Math.max(0, Math.floor(elapsedSeconds)),
    thinkingCount: Math.max(0, Math.floor(thinkingEventsCount)),
    ...(statusHint ? { statusHint } : {}),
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

export interface FeatureStreamProgressSnapshot {
  phase: AiStreamPhase;
  percent: number;
  streamedChars: number;
  elapsedSeconds: number;
  thinkingCount: number;
  receiveSpeedBps: number;
  providerLabel?: string;
  model?: string;
  statusHint?: string;
  thoughtHint?: string;
  hasSummary: boolean;
  hasAudioScript: boolean;
  hasSteps: boolean;
  discoveredStepsCount: number;
  discoveredStepTitles: string[];
}

export function extractStreamedFeatureProgress(params: {
  partialJson: string;
  phase: AiStreamPhase;
  thinkingCount?: number;
  thoughtHint?: string;
  elapsedSeconds?: number;
  receiveSpeedBps?: number;
  providerLabel?: string;
  model?: string;
  statusHint?: string;
  expectedDurationSeconds?: number;
}): FeatureStreamProgressSnapshot {
  const {
    partialJson,
    phase,
    thinkingCount = 0,
    thoughtHint,
    elapsedSeconds = 0,
    receiveSpeedBps = 0,
    providerLabel,
    model,
    statusHint,
    expectedDurationSeconds,
  } = params;

  const hasSummary = /"(?:featureTitle|entryPointSummary)"\s*:/.test(partialJson);
  const hasAudioScript = /"fullAudioScript"\s*:/.test(partialJson);
  const hasSteps = /"steps"\s*:/.test(partialJson);

  const stepsSlice = sliceJsonArrayContentAfterKey(partialJson, "steps");
  const discoveredStepTitles: string[] = [];
  if (stepsSlice) {
    const titleRegex = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m: RegExpExecArray | null;
    while ((m = titleRegex.exec(stepsSlice)) !== null) {
      const cleaned = unescapeJsonString(m[1]).trim();
      if (cleaned) discoveredStepTitles.push(cleaned);
    }
  }

  let discoveredStepsCount = discoveredStepTitles.length;
  if (stepsSlice) {
    const stepIdxMatches = stepsSlice.match(/"stepIndex"\s*:/g);
    if (stepIdxMatches && stepIdxMatches.length > discoveredStepsCount) {
      discoveredStepsCount = stepIdxMatches.length;
    }
  }

  const safeElapsed = Math.max(0, Math.floor(elapsedSeconds));
  let percent = Math.min(14, 5 + Math.floor(safeElapsed / 2));
  if (phase === "thinking") {
    percent = computeSmoothWaitingPercent({
      startPercent: 15,
      maxPercent: 92,
      elapsedSeconds: safeElapsed,
      thinkingEventsCount: thinkingCount,
      expectedDurationSeconds: expectedDurationSeconds ?? 55,
    });
  } else if (phase === "generating") {
    let score = 36;
    if (hasSummary) score += 8;
    if (hasAudioScript) score += 10;
    if (hasSteps) score += 6;
    score += Math.min(26, discoveredStepsCount * 4);
    score += Math.min(10, Math.floor(partialJson.length / 450));
    percent = Math.min(97, Math.max(36, score));
  }

  return {
    phase,
    percent,
    streamedChars: partialJson.length,
    elapsedSeconds: safeElapsed,
    thinkingCount,
    receiveSpeedBps: Math.max(0, Math.round(receiveSpeedBps)),
    ...(providerLabel ? { providerLabel } : {}),
    ...(model ? { model } : {}),
    ...(statusHint ? { statusHint } : {}),
    ...(thoughtHint ? { thoughtHint } : {}),
    hasSummary,
    hasAudioScript,
    hasSteps,
    discoveredStepsCount,
    discoveredStepTitles,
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
  return hasIgnoredDirSegment(text) || /(?:^|[\s`"'(])node_modules(?:[\\/]|$)/i.test(text);
}

/**
 * Formats line-numbered source files with plain section headers instead of
 * JSON.stringify, avoiding double-escaped newlines/quotes (~20-30% fewer tokens).
 */
export function formatSourceFilesForPrompt(sourceFiles: Record<string, string>): string {
  return Object.entries(sourceFiles)
    .map(([filePath, content]) => `=== FILE: ${filePath} ===\n${content}`)
    .join("\n\n");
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
    lower.includes("unavailable") ||
    lower.includes("overloaded")
  ) {
    return {
      status: 503,
      message: "سرویس مدل جمینای موقتاً شلوغ است. لطفاً چند لحظه بعد دوباره تلاش کنید.",
    };
  }
  if (
    lower.includes("بیش از حد طول کشید") ||
    lower.includes("timed out") ||
    lower.includes("timeout") ||
    lower.includes("deadline_exceeded") ||
    lower.includes("504")
  ) {
    return {
      status: 504,
      message: rawMessage.startsWith("دریافت") || rawMessage.startsWith("اتصال")
        ? rawMessage
        : `پاسخ‌گویی سرویس جمینای بیش از حد طول کشید. (${rawMessage})`,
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

function isDisallowedIpv4Octets(a: number, b: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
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

  // IPv6 private / link-local / special ranges
  if (host.includes(":")) {
    if (
      host === "::" ||
      host === "::1" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("fec") ||
      host.startsWith("fed") ||
      host.startsWith("fee") ||
      host.startsWith("fef") ||
      host.startsWith("ff")
    ) {
      return true;
    }

    // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> ::ffff:7f00:1)
    const mappedMatch =
      host.match(/^::ffff:(.+)$/) || host.match(/^0:0:0:0:0:ffff:(.+)$/);
    if (mappedMatch) {
      const tail = mappedMatch[1];
      const dotted = tail.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
      let octets: number[] | null = null;
      if (dotted) {
        octets = [1, 2, 3, 4].map((idx) => Number(dotted[idx]));
      } else {
        const hexParts = tail.split(":");
        if (hexParts.length === 2 && hexParts.every((p) => /^[0-9a-f]{1,4}$/.test(p))) {
          const hi = parseInt(hexParts[0], 16);
          const lo = parseInt(hexParts[1], 16);
          octets = [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
        }
      }
      if (octets && isDisallowedIpv4Octets(octets[0], octets[1])) {
        return true;
      }
    }
  }

  // IPv4 literal check
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (isDisallowedIpv4Octets(a, b)) {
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

  const invalidBaseUrlError = (message: string): Error => {
    const err = new Error(message) as Error & { statusCode?: number };
    err.statusCode = 400;
    return err;
  };

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw invalidBaseUrlError("آدرس Base URL نامعتبر است. یک آدرس معتبر مثل https://api.openai.com/v1 وارد کنید.");
  }

  if (parsed.protocol !== "https:") {
    throw invalidBaseUrlError("آدرس Base URL باید امن بوده و با https:// شروع شود.");
  }

  if (parsed.username || parsed.password) {
    throw invalidBaseUrlError("آدرس Base URL نباید شامل نام کاربری یا رمز عبور باشد.");
  }

  if (isDisallowedHost(parsed.hostname)) {
    throw invalidBaseUrlError("آدرس Base URL مجاز نیست (شبکه‌های داخلی یا localhost مسدود هستند).");
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  if (provider === "openai") {
    const strippedEndpointPath = cleanPath.replace(
      /\/(?:chat\/completions|responses|audio\/speech|models)$/i,
      ""
    );
    return strippedEndpointPath === ""
      ? `${parsed.origin}/v1`
      : `${parsed.origin}${strippedEndpointPath}`;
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
    const isNonTextChatModel = (id: string) =>
      /(?:^|\/)(?:text-embedding|embedding-|tts-|whisper-|dall-e|gpt-image|omni-moderation|text-moderation|moderation-|babbage-|davinci-|ada-|curie-|sora-|audio-|realtime-)/i.test(
        id
      ) ||
      /(?:^|[-_/])(?:tts|transcribe|realtime|audio|moderation|embed|embedding|whisper|dall-e|image|speech|search-preview)(?:[-_/]|$)/i.test(
        id
      );

    const chatModels = results.filter((m) => !isNonTextChatModel(m.id));
    const finalList = chatModels.length > 0 ? chatModels : results;

    const priorityRank = (id: string) => {
      if (/^(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|o1|o3|o4|chatgpt)/i.test(id)) return 0;
      if (/^(?:gpt-4|gpt-3\.5)/i.test(id)) return 1;
      if (/^(?:gpt-|claude-|deepseek-|gemini-)/i.test(id)) return 2;
      return 3;
    };
    return finalList.sort(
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

function stripThinkingTags(raw: string): string {
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const orphanClose = cleaned.toLowerCase().indexOf("</think>");
  if (orphanClose !== -1) {
    cleaned = cleaned.slice(orphanClose + "</think>".length).trim();
  }
  return cleaned;
}

/**
 * Extracts the first complete JSON object `{ ... }` from model output,
 * handling `<think>` blocks, markdown code fences, and prose before/after JSON.
 */
export function extractJsonObjectText(raw: string): string {
  const noThink = stripThinkingTags(raw);
  const stripped = stripMarkdownJsonFences(noThink);

  // Check if there is a fenced JSON block anywhere in the response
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

/**
 * Fixes common LLM JSON syntax issues: unescaped control characters inside strings
 * (literal newlines/tabs) and trailing commas before `}` or `]`.
 */
export function sanitizeMalformedJson(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        if (ch === "\n" || ch === "\r" || ch === "\t" || ch.charCodeAt(0) < 0x20) {
          if (out.endsWith("\\")) out = out.slice(0, -1);
          if (ch === "\n") {
            out += "\\n";
          } else if (ch === "\r") {
            out += "\\r";
          } else if (ch === "\t") {
            out += "\\t";
          }
          escaped = false;
          continue;
        }
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === "\n") {
        out += "\\n";
        continue;
      }
      if (ch === "\r") {
        out += "\\r";
        continue;
      }
      if (ch === "\t") {
        out += "\\t";
        continue;
      }
      if (ch.charCodeAt(0) < 0x20) {
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      // Look ahead past whitespace to see if next significant char closes an array or object
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j++;
      if (j < raw.length && (raw[j] === "}" || raw[j] === "]")) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

/**
 * Attempts to close a truncated JSON object (e.g. cut off mid-stream due to token limits)
 * by trimming any dangling partial key/property and closing open strings/brackets.
 */
export function repairTruncatedJsonObject(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start === -1) return null;
  const src = raw.slice(start);

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastValidElementBoundary = -1;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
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
    } else if (ch === "{" || ch === "[") {
      stack.push(ch);
    } else if (ch === "}" || ch === "]") {
      const expected = ch === "}" ? "{" : "[";
      if (stack[stack.length - 1] === expected) {
        stack.pop();
        if (stack.length >= 1) {
          lastValidElementBoundary = i + 1;
        }
        if (stack.length === 0) {
          return src.slice(0, i + 1);
        }
      }
    }
  }

  // Try Strategy A: close open string (if inside value) and close remaining brackets
  let attemptA = src.replace(/\\+$/, "");
  if (inString) {
    attemptA += '"';
  }
  attemptA = attemptA.replace(/[,:\s]+$/, "");
  // If ending right after a bare `"key"` (missing `: value`), strip back to last `,` or `{`/`[`
  const testClose = (candidate: string): string | null => {
    const tempStack: string[] = [];
    let sInStr = false;
    let sEsc = false;
    for (let i = 0; i < candidate.length; i++) {
      const c = candidate[i];
      if (sInStr) {
        if (sEsc) sEsc = false;
        else if (c === "\\") sEsc = true;
        else if (c === '"') sInStr = false;
        continue;
      }
      if (c === '"') sInStr = true;
      else if (c === "{" || c === "[") tempStack.push(c);
      else if (c === "}" || c === "]") {
        const exp = c === "}" ? "{" : "[";
        if (tempStack[tempStack.length - 1] === exp) tempStack.pop();
      }
    }
    if (sInStr) candidate += '"';
    candidate = sanitizeMalformedJson(candidate).replace(/,\s*$/, "");
    let suffix = "";
    for (let k = tempStack.length - 1; k >= 0; k--) {
      suffix += tempStack[k] === "{" ? "}" : "]";
    }
    const closed = candidate + suffix;
    try {
      const parsed = JSON.parse(closed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return closed;
      }
    } catch {
      return null;
    }
    return null;
  };

  const directClosed = testClose(attemptA);
  if (directClosed) return directClosed;

  // Strategy B: roll back to last completed nested object/array boundary (drops truncated tail element)
  if (lastValidElementBoundary > 0) {
    const rolledBack = testClose(src.slice(0, lastValidElementBoundary));
    if (rolledBack) return rolledBack;
  }

  // Strategy C: iteratively drop back to earlier commas
  let cutPos = src.length;
  for (let tries = 0; tries < 8 && cutPos > 10; tries++) {
    const commaIdx = src.lastIndexOf(",", cutPos - 1);
    if (commaIdx <= 0) break;
    const candidate = testClose(src.slice(0, commaIdx));
    if (candidate) return candidate;
    cutPos = commaIdx;
  }

  return null;
}

export function isEchoedJsonSchemaObject(obj: Record<string, unknown>): boolean {
  return (
    obj.type === "object" &&
    Boolean(obj.properties && typeof obj.properties === "object") &&
    !("projectTitle" in obj) &&
    !("features" in obj) &&
    !("steps" in obj)
  );
}

/**
 * Unwraps `{ data: ... }` or `{ result: ... }` wrappers if a model wrapped the response,
 * and ensures valid JSON objects are extracted and repaired if slightly malformed or truncated.
 */
export function repairAndParseJsonObject(raw: string): Record<string, unknown> | null {
  const extracted = extractJsonObjectText(raw).trim();
  if (!extracted) return null;

  const tryParseObj = (text: string): Record<string, unknown> | null => {
    try {
      const val = JSON.parse(text);
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const rec = val as Record<string, unknown>;
        // Unwrap common accidental single-key envelopes like { "output": { ... } }
        for (const wrapperKey of ["data", "result", "output", "response", "analysis"]) {
          const inner = rec[wrapperKey];
          if (
            inner &&
            typeof inner === "object" &&
            !Array.isArray(inner) &&
            ("projectTitle" in inner || "features" in inner || "steps" in inner)
          ) {
            return inner as Record<string, unknown>;
          }
        }
        return rec;
      }
    } catch {
      return null;
    }
    return null;
  };

  const direct = tryParseObj(extracted);
  if (direct && !isEchoedJsonSchemaObject(direct)) return direct;

  const sanitized = sanitizeMalformedJson(extracted);
  const afterSanitize = tryParseObj(sanitized);
  if (afterSanitize && !isEchoedJsonSchemaObject(afterSanitize)) return afterSanitize;

  const repaired = repairTruncatedJsonObject(sanitized);
  if (repaired) {
    const afterRepair = tryParseObj(repaired);
    if (afterRepair && !isEchoedJsonSchemaObject(afterRepair)) return afterRepair;
  }

  return null;
}

export function normalizeProjectAnalysisResult(
  rawObj: Record<string, unknown>,
  fallbackProjectName?: string,
  validation?: {
    validNodeIds?: Set<string>;
    nodeIdToFile?: Map<string, string>;
    validFiles?: Set<string>;
  }
): Record<string, unknown> | null {
  const projectTitle =
    typeof rawObj.projectTitle === "string" && rawObj.projectTitle.trim()
      ? rawObj.projectTitle.trim()
      : typeof fallbackProjectName === "string" && fallbackProjectName.trim()
        ? fallbackProjectName.trim()
        : "";
  const appSummary = typeof rawObj.appSummary === "string" ? rawObj.appSummary.trim() : "";
  const architectureHighlight =
    typeof rawObj.architectureHighlight === "string" ? rawObj.architectureHighlight.trim() : "";
  const overviewStoryScript =
    typeof rawObj.overviewStoryScript === "string" ? rawObj.overviewStoryScript.trim() : "";

  const rawChapters = Array.isArray(rawObj.overviewChapters) ? rawObj.overviewChapters : [];
  const overviewChapters = rawChapters
    .filter((ch): ch is Record<string, unknown> => Boolean(ch && typeof ch === "object"))
    .map((ch) => ({
      title: typeof ch.title === "string" ? ch.title.trim() : "",
      summary: typeof ch.summary === "string" ? ch.summary.trim() : "",
    }))
    .filter((ch) => ch.title.length > 0);

  const rawFeatures = Array.isArray(rawObj.features) ? rawObj.features : [];
  const validRawFeatures = rawFeatures.filter((f): f is Record<string, unknown> =>
    Boolean(f && typeof f === "object")
  );
  const explicitFeatureIds = new Set<string>();
  for (const f of validRawFeatures) {
    if (typeof f.id === "string" && f.id.trim()) {
      explicitFeatureIds.add(f.id.trim());
    }
  }
  const seenFeatureIds = new Set<string>();
  const rawNormalizedFeatures = validRawFeatures
    .map((f, idx) => {
      const title = typeof f.title === "string" ? f.title.trim() : "";
      const summary = typeof f.summary === "string" ? f.summary.trim() : "";
      if (!title) return null;
      const explicitId = typeof f.id === "string" && f.id.trim() ? f.id.trim() : "";
      const baseId = explicitId || `feature-${idx + 1}`;
      let id = baseId;
      let suffix = 2;
      while (seenFeatureIds.has(id) || (!explicitId && explicitFeatureIds.has(id))) {
        id = `${baseId}-${suffix}`;
        suffix++;
      }
      seenFeatureIds.add(id);
      return {
        id,
        title,
        summary: summary || title,
        category:
          typeof f.category === "string" && f.category.trim() ? f.category.trim() : "قابلیت کلیدی",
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
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const features = deduplicateAndValidateFeatures(rawNormalizedFeatures, validation);

  if (!overviewStoryScript && !appSummary && features.length === 0) {
    return null;
  }

  return {
    projectTitle: projectTitle || "تحلیل معماری پروژه",
    appSummary: appSummary || overviewStoryScript.slice(0, 220),
    architectureHighlight: architectureHighlight || appSummary || projectTitle,
    overviewStoryScript: overviewStoryScript || appSummary,
    overviewChapters,
    features,
  };
}

export function normalizeFeatureWalkthroughResult(
  rawObj: Record<string, unknown>,
  subgraphNodes: Array<Record<string, unknown>>
): Record<string, unknown> {
  const validNodeIds = new Set<string>(
    subgraphNodes
      .map((n) => (typeof n?.id === "string" ? n.id.trim() : ""))
      .filter(Boolean)
  );
  const firstFallbackNodeId = validNodeIds.values().next().value ?? "step-node-1";

  const phaseRank = (phase: unknown): number => {
    if (phase === "entry") return 0;
    if (phase === "completion") return 2;
    return 1;
  };

  const toFiniteNumber = (val: unknown): number | null => {
    if (typeof val === "number" && Number.isFinite(val)) return val;
    if (typeof val === "string" && val.trim() !== "") {
      const parsed = Number(val.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
    return null;
  };

  const validEdgeKinds = new Set(["sequential", "branch", "error", "parallel", "return"]);
  const validLayerKinds = new Set(["ui", "api", "validation", "logic", "db", "cache", "external"]);
  const validLineRoles = new Set([
    "guard",
    "validation",
    "transform",
    "call",
    "state",
    "io",
    "error",
    "return",
  ]);
  const cleanOptStr = (val: unknown, maxLen: number): string | undefined => {
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim().slice(0, maxLen);
    return trimmed || undefined;
  };

  const rawSteps = Array.isArray(rawObj.steps) ? rawObj.steps : [];
  const parsedSteps = rawSteps
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
    .map((s, originalIdx) => {
      const rawPhase =
        s.phase === "entry" || s.phase === "completion" || s.phase === "execution"
          ? s.phase
          : "execution";
      const parsedOrder = toFiniteNumber(s.stepIndex);
      const rawOrder = parsedOrder !== null ? parsedOrder : originalIdx + 1;

      const rawNodeId = typeof s.nodeId === "string" ? s.nodeId.trim() : "";
      const nodeId =
        rawNodeId && (validNodeIds.size === 0 || validNodeIds.has(rawNodeId))
          ? rawNodeId
          : firstFallbackNodeId;
      const rawFromNodeId = typeof s.fromNodeId === "string" ? s.fromNodeId.trim() : "";

      const rawEdgeKind = typeof s.edgeKind === "string" ? s.edgeKind.trim() : "";
      const edgeKind = validEdgeKinds.has(rawEdgeKind) ? rawEdgeKind : undefined;

      const rawLayerKind = typeof s.layerKind === "string" ? s.layerKind.trim() : "";
      const layerKind = validLayerKinds.has(rawLayerKind) ? rawLayerKind : undefined;

      const ioHint = cleanOptStr(s.ioHint, 160);
      const inputsDetail = cleanOptStr(s.inputsDetail, 1200);
      const whatItDoes = cleanOptStr(s.whatItDoes, 1800);
      const challengeSolved = cleanOptStr(s.challengeSolved, 1200);
      const outputsDetail = cleanOptStr(s.outputsDetail, 1200);
      const whyItExists = cleanOptStr(s.whyItExists, 1400);
      const ifRemovedOrFails = cleanOptStr(s.ifRemovedOrFails, 1200);
      const concreteExample = cleanOptStr(s.concreteExample, 1200);

      const seenTerms = new Set<string>();
      const glossary = Array.isArray(s.glossary)
        ? s.glossary
            .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === "object"))
            .map((g) => ({
              term: typeof g.term === "string" ? g.term.trim().slice(0, 80) : "",
              meaning: typeof g.meaning === "string" ? g.meaning.trim().slice(0, 500) : "",
            }))
            .filter((g) => g.term.length > 0 && g.meaning.length > 0)
            .filter((g) => {
              const key = g.term.toLowerCase();
              if (seenTerms.has(key)) return false;
              seenTerms.add(key);
              return true;
            })
            .slice(0, 5)
        : [];

      const parsedStepStart = toFiniteNumber(s.startLine);
      const rawExps = Array.isArray(s.lineExplanations) ? s.lineExplanations : [];
      const seenLineNumbers = new Set<number>();
      const lineExplanations = rawExps
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === "object"))
        .map((e, expIdx) => {
          const parsedLine = toFiniteNumber(e.lineNumber);
          const why = cleanOptStr(e.why, 900);
          const rawRole = typeof e.role === "string" ? e.role.trim() : "";
          const role = validLineRoles.has(rawRole) ? rawRole : undefined;
          return {
            lineNumber:
              parsedLine !== null
                ? Math.max(1, Math.round(parsedLine))
                : (parsedStepStart !== null ? Math.max(1, Math.round(parsedStepStart)) : 1) + expIdx,
            codeLine: typeof e.codeLine === "string" ? e.codeLine : "",
            explanation: typeof e.explanation === "string" ? e.explanation.trim() : "",
            ...(why ? { why } : {}),
            ...(role ? { role } : {}),
          };
        })
        .filter((e) => e.explanation.length > 0)
        .filter((e) => {
          if (seenLineNumbers.has(e.lineNumber)) return false;
          seenLineNumbers.add(e.lineNumber);
          return true;
        })
        .sort((a, b) => a.lineNumber - b.lineNumber);

      const startLine =
        parsedStepStart !== null
          ? Math.max(1, Math.round(parsedStepStart))
          : lineExplanations[0]?.lineNumber ?? 1;
      const highestExplanationLine = lineExplanations[lineExplanations.length - 1]?.lineNumber ?? 1;
      const parsedStepEnd = toFiniteNumber(s.endLine);
      const rawEndLine =
        parsedStepEnd !== null
          ? Math.max(1, Math.round(parsedStepEnd))
          : lineExplanations[lineExplanations.length - 1]?.lineNumber ?? 1;
      const endLine = Math.max(rawEndLine, startLine, highestExplanationLine);

      return {
        _phaseRank: phaseRank(rawPhase),
        _rawOrder: rawOrder,
        _originalIdx: originalIdx,
        _rawFromNodeId: rawFromNodeId,
        phase: rawPhase,
        title: typeof s.title === "string" ? s.title.trim() : `گام ${originalIdx + 1}`,
        nodeId,
        edgeLabel: typeof s.edgeLabel === "string" ? s.edgeLabel.trim() : undefined,
        ...(edgeKind ? { edgeKind } : {}),
        ...(layerKind ? { layerKind } : {}),
        ...(ioHint ? { ioHint } : {}),
        ...(inputsDetail ? { inputsDetail } : {}),
        ...(whatItDoes ? { whatItDoes } : {}),
        ...(challengeSolved ? { challengeSolved } : {}),
        ...(outputsDetail ? { outputsDetail } : {}),
        ...(whyItExists ? { whyItExists } : {}),
        ...(ifRemovedOrFails ? { ifRemovedOrFails } : {}),
        ...(concreteExample ? { concreteExample } : {}),
        ...(glossary.length > 0 ? { glossary } : {}),
        filePath: typeof s.filePath === "string" ? s.filePath.trim() : "",
        symbolName: typeof s.symbolName === "string" ? s.symbolName.trim() : "",
        startLine,
        endLine,
        codeSnippet: typeof s.codeSnippet === "string" ? s.codeSnippet : "",
        lineExplanations,
        narration: typeof s.narration === "string" ? s.narration.trim() : "",
      };
    });

  // Sort strictly by causal lifecycle: entry -> execution (by stepIndex) -> completion
  parsedSteps.sort((a, b) => {
    if (a._phaseRank !== b._phaseRank) return a._phaseRank - b._phaseRank;
    if (a._rawOrder !== b._rawOrder) return a._rawOrder - b._rawOrder;
    return a._originalIdx - b._originalIdx;
  });

  const earlierNodeIds = new Set<string>();
  const normalizedSteps = parsedSteps.map((s, idx) => {
    const { _phaseRank: _pr, _rawOrder: _ro, _originalIdx: _oi, _rawFromNodeId, ...rest } = s;
    let resolvedFromNodeId: string | undefined;
    if (idx > 0) {
      if (_rawFromNodeId && _rawFromNodeId !== s.nodeId && earlierNodeIds.has(_rawFromNodeId)) {
        resolvedFromNodeId = _rawFromNodeId;
      } else {
        resolvedFromNodeId = parsedSteps[idx - 1].nodeId;
      }
    }
    earlierNodeIds.add(s.nodeId);

    return {
      ...rest,
      stepIndex: idx + 1,
      phase:
        idx === 0
          ? "entry"
          : idx === parsedSteps.length - 1 && parsedSteps.length > 1
            ? "completion"
            : s.phase === "entry" || s.phase === "completion"
              ? "execution"
              : s.phase,
      ...(resolvedFromNodeId ? { fromNodeId: resolvedFromNodeId } : {}),
    };
  });

  const featureGoal = cleanOptStr(rawObj.featureGoal, 1000);
  const analogy = cleanOptStr(rawObj.analogy, 600);

  return {
    featureId: typeof rawObj.featureId === "string" ? rawObj.featureId.trim() : "feature",
    featureTitle:
      typeof rawObj.featureTitle === "string" ? rawObj.featureTitle.trim() : "تحلیل قابلیت",
    ...(featureGoal ? { featureGoal } : {}),
    ...(analogy ? { analogy } : {}),
    entryPointSummary:
      typeof rawObj.entryPointSummary === "string" ? rawObj.entryPointSummary.trim() : "",
    completionSummary:
      typeof rawObj.completionSummary === "string" ? rawObj.completionSummary.trim() : "",
    fullAudioScript:
      typeof rawObj.fullAudioScript === "string" ? rawObj.fullAudioScript.trim() : "",
    steps: normalizedSteps,
  };
}

export interface ParsedSseDelta {
  textDelta?: string;
  thinkingDelta?: string;
  errorMessage?: string;
  refusalMessage?: string;
  finishReason?: string;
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
    type?: string;
    delta?: unknown;
    text?: unknown;
    error?: { message?: string } | string;
    response?: { error?: { message?: string }; output_text?: string };
    choices?: Array<{
      finish_reason?: string | null;
      delta?: {
        content?: unknown;
        refusal?: string | null;
        reasoning?: string | null;
        reasoning_content?: string | null;
        tool_calls?: Array<{ function?: { arguments?: string } }>;
      };
      message?: {
        content?: unknown;
        refusal?: string | null;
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

  if (parsed?.type === "response.failed" && parsed.response?.error?.message) {
    return { errorMessage: parsed.response.error.message };
  }

  // OpenAI Responses API SSE compatibility
  if (parsed?.type === "response.output_text.delta" && typeof parsed.delta === "string") {
    return { textDelta: parsed.delta };
  }
  if (parsed?.type === "response.output_text.done" && typeof parsed.text === "string" && parsed.text) {
    return { textDelta: parsed.text };
  }
  if (parsed?.type === "response.reasoning_summary_text.delta" && typeof parsed.delta === "string") {
    return { thinkingDelta: parsed.delta.trim().slice(0, 140) || undefined };
  }
  if (parsed?.type === "response.completed") {
    const outText =
      typeof parsed.response?.output_text === "string" ? parsed.response.output_text : undefined;
    return { done: true, ...(outText ? { textDelta: outText } : {}) };
  }

  const choice = parsed?.choices?.[0];
  const delta = choice?.delta;
  const finishReason = typeof choice?.finish_reason === "string" ? choice.finish_reason : undefined;
  const refusalRaw = delta?.refusal || choice?.message?.refusal;
  const refusalMessage =
    typeof refusalRaw === "string" && refusalRaw.trim() ? refusalRaw.trim() : undefined;

  const reasoning = delta?.reasoning_content || delta?.reasoning;
  const thinkingDelta =
    typeof reasoning === "string" && reasoning.trim()
      ? reasoning.trim().slice(0, 140)
      : undefined;

  const toolArgs = delta?.tool_calls?.[0]?.function?.arguments;
  const textDelta =
    flattenContentParts(delta?.content) ||
    flattenContentParts(choice?.message?.content) ||
    (typeof toolArgs === "string" ? toolArgs : "");

  return {
    ...(thinkingDelta ? { thinkingDelta } : {}),
    ...(textDelta ? { textDelta } : {}),
    ...(refusalMessage ? { refusalMessage } : {}),
    ...(finishReason ? { finishReason } : {}),
  };
}

export function parseAnthropicSseDataLine(dataStr: string): ParsedSseDelta {
  const trimmed = dataStr.trim();
  if (!trimmed) return {};
  if (trimmed === "[DONE]") return { done: true };

  let evt: {
    type?: string;
    delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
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

  if (evt?.type === "message_delta" && evt.delta?.stop_reason) {
    return { finishReason: evt.delta.stop_reason };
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

export function inflateGzipBufferSafe(
  compressed: Buffer,
  maxBytes = 25 * 1024 * 1024
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const gunzip = zlib.createGunzip();
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      gunzip.destroy();
      reject(err);
    };

    gunzip.on("data", (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        const err = new Error("حجم داده فشرده‌شده پس از باز شدن بیش از حد مجاز (۲۵ مگابایت) است.") as Error & {
          statusCode?: number;
        };
        err.statusCode = 413;
        fail(err);
        return;
      }
      chunks.push(chunk);
    });

    gunzip.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks, totalBytes));
    });

    gunzip.on("error", () => {
      const err = new Error("بسته فشرده gzip ارسال‌شده نامعتبر است.") as Error & {
        statusCode?: number;
      };
      err.statusCode = 400;
      fail(err);
    });

    gunzip.end(compressed);
  });
}
