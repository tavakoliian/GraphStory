export interface DigestSymbolEntry {
  id: string;
  label: string;
  degree?: number;
}

export interface DigestRankedFileEntry {
  file: string;
  score?: number;
  community?: number;
  domain?: string;
  entryKind?: string;
  symbols?: DigestSymbolEntry[];
}

export interface DigestFeatureSeedEntry {
  id: string;
  kind: string;
  domain: string;
  entryNodeId: string;
  entryFile: string;
  label: string;
  communityCid?: number;
  reason?: string;
}

export interface DigestCoverageStats {
  totalFilesInGraph: number;
  selectedFiles: number;
  totalCommunities: number;
  representedCommunities: number;
  totalDomains: number;
  representedDomains: number;
}

export interface DigestEdgeEntry {
  from: string;
  to: string;
  label: string;
}

export interface DigestCommunityEntry {
  cid?: number;
  title?: string;
  cohesion?: number;
  nodeCount?: number;
  sampleNodes?: string[];
}

export interface DigestLike extends Record<string, unknown> {
  projectName?: string;
  totalNodes?: number;
  totalEdges?: number;
  totalSourceFilesIndexed?: number;
  summaryLines?: string[];
  godNodes?: Array<{ label: string; edges: number }>;
  communities?: DigestCommunityEntry[];
  surprisingConnections?: string[];
  rankedFiles?: DigestRankedFileEntry[];
  keyEdges?: DigestEdgeEntry[];
  featureSeeds?: DigestFeatureSeedEntry[];
  coverageStats?: DigestCoverageStats;
  sampleIndexedPaths?: string[];
}

/**
 * Enforces a hard character budget on a project digest by progressively trimming
 * lower-priority tail entries while preserving top-ranked files, symbols, and edges.
 */
export function enforceDigestCharBudget<T extends DigestLike>(
  digest: T,
  maxChars: number
): T {
  const safeMax = Math.max(2_000, Math.floor(maxChars));
  const clone: DigestLike = {
    ...digest,
    summaryLines: Array.isArray(digest.summaryLines) ? [...digest.summaryLines] : [],
    godNodes: Array.isArray(digest.godNodes) ? [...digest.godNodes] : [],
    communities: Array.isArray(digest.communities)
      ? digest.communities.map((c) => ({
          ...c,
          sampleNodes: Array.isArray(c.sampleNodes) ? [...c.sampleNodes] : [],
        }))
      : [],
    surprisingConnections: Array.isArray(digest.surprisingConnections)
      ? [...digest.surprisingConnections]
      : [],
    rankedFiles: Array.isArray(digest.rankedFiles)
      ? digest.rankedFiles.map((f) => ({
          ...f,
          symbols: Array.isArray(f.symbols) ? [...f.symbols] : [],
        }))
      : [],
    keyEdges: Array.isArray(digest.keyEdges) ? [...digest.keyEdges] : [],
    ...(Array.isArray(digest.featureSeeds) ? { featureSeeds: [...digest.featureSeeds] } : {}),
    sampleIndexedPaths: Array.isArray(digest.sampleIndexedPaths)
      ? [...digest.sampleIndexedPaths]
      : [],
  };

  const sizeOf = () => JSON.stringify(clone).length;
  if (sizeOf() <= safeMax) {
    return clone as T;
  }

  // Step 1: Drop extra indexed path samples first (lowest semantic density)
  if (clone.sampleIndexedPaths && clone.sampleIndexedPaths.length > 16) {
    clone.sampleIndexedPaths = clone.sampleIndexedPaths.slice(0, 16);
    if (sizeOf() <= safeMax) return clone as T;
  }

  // Step 2: Trim community sampleNodes & surprisingConnections
  if (clone.communities) {
    for (const c of clone.communities) {
      if (Array.isArray(c.sampleNodes) && c.sampleNodes.length > 4) {
        c.sampleNodes = c.sampleNodes.slice(0, 4);
      }
    }
  }
  if (clone.surprisingConnections && clone.surprisingConnections.length > 4) {
    clone.surprisingConnections = clone.surprisingConnections.slice(0, 4);
  }
  if (clone.summaryLines && clone.summaryLines.length > 5) {
    clone.summaryLines = clone.summaryLines.slice(0, 5);
  }
  if (sizeOf() <= safeMax) return clone as T;

  // Step 3: Iteratively shrink keyEdges, rankedFiles, symbols, featureSeeds, and communities
  for (let round = 0; round < 10 && sizeOf() > safeMax; round++) {
    if (clone.keyEdges && clone.keyEdges.length > 12) {
      clone.keyEdges = clone.keyEdges.slice(0, Math.max(12, Math.floor(clone.keyEdges.length * 0.7)));
    }
    if (clone.rankedFiles && clone.rankedFiles.length > 12) {
      clone.rankedFiles = clone.rankedFiles.slice(
        0,
        Math.max(12, Math.floor(clone.rankedFiles.length * 0.75))
      );
    }
    if (clone.featureSeeds && clone.featureSeeds.length > 6 && round >= 1) {
      clone.featureSeeds = clone.featureSeeds.slice(
        0,
        Math.max(6, Math.floor(clone.featureSeeds.length * 0.75))
      );
    }
    if (clone.rankedFiles && round >= 2) {
      const nextSymCap = Math.max(2, 6 - round);
      for (const f of clone.rankedFiles) {
        if (Array.isArray(f.symbols) && f.symbols.length > nextSymCap) {
          f.symbols = f.symbols.slice(0, nextSymCap);
        }
      }
    }
    if (clone.communities && clone.communities.length > 6 && round >= 1) {
      clone.communities = clone.communities.slice(
        0,
        Math.max(6, Math.floor(clone.communities.length * 0.75))
      );
    }
    if (clone.sampleIndexedPaths && clone.sampleIndexedPaths.length > 6 && round >= 2) {
      clone.sampleIndexedPaths = clone.sampleIndexedPaths.slice(0, 6);
    }
    if (clone.godNodes && clone.godNodes.length > 6 && round >= 2) {
      clone.godNodes = clone.godNodes.slice(0, 6);
    }
  }

  return clone as T;
}

/**
 * Deterministically shrinks a digest for retry passes after timeouts, token-limit
 * truncation, or context-length errors so the retry sends a genuinely smaller prompt.
 */
export function shrinkProjectDigestForAI<T extends DigestLike>(
  digest: T,
  factor = 0.55
): T {
  const safeFactor = Math.max(0.25, Math.min(0.85, factor));
  const scaled = (arr: unknown[] | undefined, minLen: number) =>
    Array.isArray(arr)
      ? Math.max(Math.min(arr.length, minLen), Math.floor(arr.length * safeFactor))
      : 0;

  const shrunkRanked = Array.isArray(digest.rankedFiles)
    ? digest.rankedFiles
        .slice(0, scaled(digest.rankedFiles, 10))
        .map((f) => ({
          ...f,
          symbols: Array.isArray(f.symbols)
            ? f.symbols.slice(0, Math.max(2, Math.min(f.symbols.length, 4)))
            : [],
        }))
    : undefined;

  const activeNodeIds = new Set<string>();
  if (shrunkRanked) {
    for (const f of shrunkRanked) {
      for (const s of f.symbols ?? []) {
        if (s?.id) activeNodeIds.add(s.id);
      }
    }
  }

  const shrunkEdges = Array.isArray(digest.keyEdges)
    ? digest.keyEdges
        .filter((e) =>
          activeNodeIds.size === 0 ? true : activeNodeIds.has(e.from) || activeNodeIds.has(e.to)
        )
        .slice(0, scaled(digest.keyEdges, 14))
    : undefined;

  const shrunkCommunities = Array.isArray(digest.communities)
    ? digest.communities.slice(0, scaled(digest.communities, 6)).map((c) => ({
        ...c,
        sampleNodes: Array.isArray(c.sampleNodes) ? c.sampleNodes.slice(0, 4) : [],
      }))
    : undefined;

  const currentLen = JSON.stringify(digest).length;
  const targetMax = Math.max(4_000, Math.floor(currentLen * safeFactor));

  const shrunkSeeds = Array.isArray(digest.featureSeeds)
    ? digest.featureSeeds
        .filter((s) =>
          activeNodeIds.size === 0 || !s.entryNodeId ? true : activeNodeIds.has(s.entryNodeId)
        )
        .slice(0, scaled(digest.featureSeeds, 6))
    : undefined;

  const next: DigestLike = {
    ...digest,
    ...(Array.isArray(digest.summaryLines)
      ? { summaryLines: digest.summaryLines.slice(0, Math.max(3, Math.ceil(digest.summaryLines.length * safeFactor))) }
      : {}),
    ...(Array.isArray(digest.godNodes)
      ? { godNodes: digest.godNodes.slice(0, Math.max(4, Math.ceil(digest.godNodes.length * safeFactor))) }
      : {}),
    ...(Array.isArray(digest.surprisingConnections)
      ? {
          surprisingConnections: digest.surprisingConnections.slice(
            0,
            Math.max(2, Math.ceil(digest.surprisingConnections.length * safeFactor))
          ),
        }
      : {}),
    ...(shrunkCommunities ? { communities: shrunkCommunities } : {}),
    ...(shrunkRanked ? { rankedFiles: shrunkRanked } : {}),
    ...(shrunkEdges ? { keyEdges: shrunkEdges } : {}),
    ...(shrunkSeeds ? { featureSeeds: shrunkSeeds } : {}),
    ...(Array.isArray(digest.sampleIndexedPaths)
      ? {
          sampleIndexedPaths: digest.sampleIndexedPaths.slice(
            0,
            scaled(digest.sampleIndexedPaths, 12)
          ),
        }
      : {}),
  };

  return enforceDigestCharBudget(next as T, targetMax);
}

/**
 * Replaces long raw Graphify node IDs (which often embed entire file paths) with
 * compact aliases (`n1`, `n2`, ...) for AI prompts and returns a reversible lookup map.
 */
export function compactDigestNodeIds<T extends DigestLike>(digest: T): {
  compactedDigest: T;
  aliasToNodeId: Map<string, string>;
} {
  const idToAlias = new Map<string, string>();
  const aliasToNodeId = new Map<string, string>();
  let nextIdx = 1;

  const register = (rawId: string): string => {
    if (!rawId) return rawId;
    const existing = idToAlias.get(rawId);
    if (existing) return existing;
    const alias = `n${nextIdx++}`;
    idToAlias.set(rawId, alias);
    aliasToNodeId.set(alias, rawId);
    return alias;
  };

  const compactedRanked = Array.isArray(digest.rankedFiles)
    ? digest.rankedFiles.map((f) => ({
        file: f.file,
        ...(typeof f.score === 'number' ? { score: f.score } : {}),
        ...(typeof f.community === 'number' ? { community: f.community } : {}),
        ...(f.domain ? { domain: f.domain } : {}),
        ...(f.entryKind ? { entryKind: f.entryKind } : {}),
        symbols: Array.isArray(f.symbols)
          ? f.symbols.map((s) => ({
              id: register(s.id),
              label: s.label,
              ...(typeof s.degree === 'number' ? { degree: s.degree } : {}),
            }))
          : [],
      }))
    : digest.rankedFiles;

  const compactedEdges = Array.isArray(digest.keyEdges)
    ? digest.keyEdges.map((e) => ({
        from: register(e.from),
        to: register(e.to),
        label: e.label,
      }))
    : digest.keyEdges;

  const compactedSeeds = Array.isArray(digest.featureSeeds)
    ? digest.featureSeeds.map((seed) => ({
        ...seed,
        entryNodeId: seed.entryNodeId ? register(seed.entryNodeId) : '',
      }))
    : digest.featureSeeds;

  return {
    compactedDigest: {
      ...digest,
      rankedFiles: compactedRanked,
      keyEdges: compactedEdges,
      ...(compactedSeeds ? { featureSeeds: compactedSeeds } : {}),
    },
    aliasToNodeId,
  };
}

/**
 * Formats a compacted project digest as concise, low-token text blocks instead of
 * verbose repeated JSON keys so large repos use 2x-4x fewer prompt tokens.
 */
export function formatCompactDigestForPrompt(digest: DigestLike): string {
  const sections: string[] = [];

  sections.push(
    `PROJECT: ${digest.projectName || 'unknown'} | nodes=${digest.totalNodes ?? 0} | edges=${digest.totalEdges ?? 0} | indexedFiles=${digest.totalSourceFilesIndexed ?? 0}`
  );

  if (Array.isArray(digest.summaryLines) && digest.summaryLines.length > 0) {
    sections.push(`SUMMARY:\n${digest.summaryLines.map((l) => `- ${l}`).join('\n')}`);
  }

  if (Array.isArray(digest.godNodes) && digest.godNodes.length > 0) {
    sections.push(
      `HUBS:\n${digest.godNodes.map((g) => `- ${g.label} (${g.edges})`).join('\n')}`
    );
  }

  if (Array.isArray(digest.communities) && digest.communities.length > 0) {
    const lines = digest.communities.map((c) => {
      const samples = Array.isArray(c.sampleNodes) && c.sampleNodes.length > 0
        ? `: ${c.sampleNodes.join(', ')}`
        : '';
      return `- [${c.cid ?? 0}] ${c.title ?? ''} (${c.nodeCount ?? 0})${samples}`;
    });
    sections.push(`COMMUNITIES:\n${lines.join('\n')}`);
  }

  if (Array.isArray(digest.surprisingConnections) && digest.surprisingConnections.length > 0) {
    sections.push(
      `LINKS:\n${digest.surprisingConnections.map((s) => `- ${s}`).join('\n')}`
    );
  }

  if (Array.isArray(digest.rankedFiles) && digest.rankedFiles.length > 0) {
    const lines = digest.rankedFiles.map((f) => {
      const syms = Array.isArray(f.symbols)
        ? f.symbols.map((s) => `${s.id}:${s.label}(${s.degree ?? 1})`).join(', ')
        : '';
      const metaParts: string[] = [];
      if (typeof f.community === 'number') metaParts.push(`c${f.community}`);
      if (f.entryKind) metaParts.push(f.entryKind);
      if (f.domain && f.domain !== 'root') metaParts.push(f.domain);
      const meta = metaParts.length > 0 ? ` [${metaParts.join(',')}]` : '';
      return `${f.file}${meta} => ${syms}`;
    });
    sections.push(`RANKED_FILES (file [comm,kind,domain] => id:symbol(deg)):\n${lines.join('\n')}`);
  }

  if (Array.isArray(digest.featureSeeds) && digest.featureSeeds.length > 0) {
    const seedLines = digest.featureSeeds.map((seed) => {
      const idPart = seed.entryNodeId ? `${seed.entryNodeId}@` : '';
      return `- [${seed.kind}/${seed.domain}] ${idPart}${seed.entryFile} (${seed.label})`;
    });
    sections.push(`FEATURE_SEEDS (real detected entrypoints to cover):\n${seedLines.join('\n')}`);
  }

  if (Array.isArray(digest.keyEdges) && digest.keyEdges.length > 0) {
    const lines = digest.keyEdges.map((e) => `${e.from} -[${e.label}]-> ${e.to}`);
    sections.push(`KEY_EDGES:\n${lines.join('\n')}`);
  }

  if (Array.isArray(digest.sampleIndexedPaths) && digest.sampleIndexedPaths.length > 0) {
    sections.push(`FILES:\n${digest.sampleIndexedPaths.join('\n')}`);
  }

  return sections.join('\n\n');
}

/**
 * Restores original Graphify node IDs in the normalized project analysis result
 * after the AI responds using short alias IDs.
 */
export function expandAnalysisNodeIds<T extends Record<string, unknown>>(
  analysis: T,
  aliasToNodeId: Map<string, string>
): T {
  if (aliasToNodeId.size === 0 || !Array.isArray(analysis.features)) {
    return analysis;
  }

  const mapId = (id: unknown): unknown => {
    if (typeof id !== 'string') return id;
    return aliasToNodeId.get(id.trim()) ?? id;
  };

  const features = analysis.features.map((feat) => {
    if (!feat || typeof feat !== 'object') return feat;
    const rec = feat as Record<string, unknown>;
    return {
      ...rec,
      entryNodeId: mapId(rec.entryNodeId),
      involvedNodeIds: Array.isArray(rec.involvedNodeIds)
        ? rec.involvedNodeIds.map(mapId)
        : rec.involvedNodeIds,
    };
  });

  return {
    ...analysis,
    features,
  };
}
