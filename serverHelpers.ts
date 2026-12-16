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
