import type { GraphNode, ParsedGraph, ProjectFeature } from '../types/graphify';
import { isLowPriorityNoiseFile, normalizePathSlashes, shouldIgnorePath } from './pathFilter';

export type EntryKind =
  | 'route'
  | 'api'
  | 'controller'
  | 'job'
  | 'webhook'
  | 'command'
  | 'resolver'
  | 'service'
  | 'ui'
  | 'config';

export interface FeatureSeedCandidate {
  id: string;
  kind: EntryKind;
  domain: string;
  entryNodeId: string;
  entryFile: string;
  label: string;
  communityCid?: number;
  communityTitle?: string;
  score: number;
  involvedFiles: string[];
  reason: string;
}

/**
 * Multi-language architectural entrypoint heuristic covering JS/TS/Next/Remix/Vue/Nuxt,
 * Python/Django/FastAPI, PHP/Laravel, Go, Rust, Java, and C#.
 * Uses segment/token boundaries to avoid false positives like `pagination.ts` matching `page`.
 */
export const ENTRY_HINT_RE =
  /(?:^|[/._-])(?:routes?|routers?|pages?|views?|urls?|api|endpoints?|controllers?|actions?|loaders?|handlers?|resolvers?|webhooks?|jobs?|workers?|cron|tasks?|queues?|commands?|cmd|cli|use[-_]?cases?|workflows?|features?|modules?|screens?|modals?|middleware|hooks?|stores?|signals?|listeners?|policies?|graphql|grpc|server|app|index|main|services?)(?:[/._-]|$)/i;

/**
 * Matches meaningful structural JSON configs (OpenAPI, Swagger, route/app manifests, menus)
 * while excluding huge translation/data/tooling JSON files.
 */
const STRUCTURAL_JSON_RE =
  /(?:^|[/._-])(?:openapi|swagger|routes?|routing|endpoints?|manifest|navigation|menu|permissions?|sitemap|graphql|schema)(?:[/._-]|$)/i;

const EXCLUDED_JSON_RE =
  /(?:^|\/)(?:locales?|i18n|translations?|__fixtures__|fixtures?|mocks?|coverage|dist|build)\//i;

const IGNORED_CONFIG_JSON_NAMES = new Set([
  'package.json',
  'package-lock.json',
  'composer.json',
  'composer.lock',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'tsconfig.base.json',
  'jsconfig.json',
  'metadata.json',
  'renovate.json',
  'prettierrc.json',
  'eslintrc.json',
  'biome.json',
  'nx.json',
  'lerna.json',
  'turbo.json',
]);

export function isMeaningfulStructuralJson(rawPath: string): boolean {
  if (!rawPath) return false;
  const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '');
  const lower = norm.toLowerCase();
  if (!lower.endsWith('.json')) return false;
  if (shouldIgnorePath(norm) || EXCLUDED_JSON_RE.test(lower)) return false;
  const slashIdx = lower.lastIndexOf('/');
  const baseName = slashIdx === -1 ? lower : lower.slice(slashIdx + 1);
  if (IGNORED_CONFIG_JSON_NAMES.has(baseName)) return false;
  if (baseName.startsWith('tsconfig.') || baseName.endsWith('.lock.json')) return false;
  return STRUCTURAL_JSON_RE.test(lower);
}

export function classifyEntryKind(rawPath: string): EntryKind | null {
  if (!rawPath) return null;
  const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '').toLowerCase();
  if (norm.endsWith('.json')) {
    return isMeaningfulStructuralJson(norm) ? 'config' : null;
  }
  if (/(?:^|[/._-])(?:webhooks?)(?:[/._-]|$)/i.test(norm)) return 'webhook';
  if (/(?:^|[/._-])(?:jobs?|workers?|cron|tasks?|queues?|listeners?)(?:[/._-]|$)/i.test(norm)) {
    return 'job';
  }
  if (/(?:^|[/._-])(?:commands?|cmd|cli)(?:[/._-]|$)/i.test(norm)) return 'command';
  if (/(?:^|[/._-])(?:resolvers?|graphql|grpc)(?:[/._-]|$)/i.test(norm)) return 'resolver';
  if (/(?:^|[/._-])(?:controllers?|handlers?|actions?|loaders?|signals?)(?:[/._-]|$)/i.test(norm)) {
    return 'controller';
  }
  if (/(?:^|[/._-])(?:api|endpoints?)(?:[/._-]|$)/i.test(norm)) return 'api';
  if (/(?:^|[/._-])(?:routes?|routers?|urls?)(?:[/._-]|$)/i.test(norm)) return 'route';
  if (/(?:^|[/._-])(?:pages?|views?|screens?|modals?|components?)(?:[/._-]|$)/i.test(norm)) {
    return 'ui';
  }
  if (/(?:^|[/._-])(?:services?|use[-_]?cases?|workflows?|policies?)(?:[/._-]|$)/i.test(norm)) {
    return 'service';
  }
  return null;
}

const GENERIC_ROOT_SEGMENTS = new Set([
  'src',
  'app',
  'lib',
  'source',
  'internal',
  'pkg',
  'cmd',
  'apps',
  'packages',
  'services',
  'modules',
  'features',
  'server',
  'client',
  'web',
  'backend',
  'frontend',
  'http',
]);

/**
 * Extracts a compact, meaningful domain folder key so stratified sampling and
 * feature grouping never collapse an entire monorepo into "src".
 */
export function extractDomainKey(rawPath: string): string {
  const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '');
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  const dirParts = parts.slice(0, -1);

  if (dirParts.length >= 2 && (dirParts[0] === 'apps' || dirParts[0] === 'packages')) {
    const pkg = `${dirParts[0]}/${dirParts[1]}`;
    const rest = dirParts.slice(2).filter((seg) => seg !== 'src' && seg !== 'app');
    if (rest.length > 0) {
      return `${pkg}/${rest[0]}`;
    }
    return pkg;
  }

  for (let i = 0; i < dirParts.length; i++) {
    const seg = dirParts[i];
    if (!GENERIC_ROOT_SEGMENTS.has(seg.toLowerCase())) {
      if (i > 0) {
        const parent = dirParts[i - 1];
        if (parent === 'features' || parent === 'modules' || parent === 'services' || parent === 'pages' || parent === 'routes') {
          return `${parent}/${seg}`;
        }
      }
      return seg;
    }
  }

  return dirParts.slice(0, 2).join('/');
}

function getKindScoreBonus(kind: EntryKind | null): number {
  switch (kind) {
    case 'route':
    case 'api':
    case 'controller':
    case 'webhook':
      return 42;
    case 'resolver':
    case 'job':
    case 'command':
      return 38;
    case 'service':
      return 28;
    case 'ui':
      return 24;
    case 'config':
      return 22;
    default:
      return 0;
  }
}

function getKindReason(kind: EntryKind): string {
  switch (kind) {
    case 'route':
      return 'مسیر ورودی (Route)';
    case 'api':
      return 'نقطه پایانی API';
    case 'controller':
      return 'کنترلر / هندلر درخواست';
    case 'webhook':
      return 'وب‌هوک / رویداد بیرونی';
    case 'job':
      return 'کار پس‌زمینه / صف / Cron';
    case 'command':
      return 'دستور CLI / اجرایی';
    case 'resolver':
      return 'Resolver / GraphQL-gRPC';
    case 'service':
      return 'سرویس منطق تجاری';
    case 'ui':
      return 'صفحه / نمای کاربری';
    case 'config':
      return 'پیکربندی ساختاری مسیر یا API';
  }
}

/**
 * Deterministically scans the project graph and indexed paths to discover real,
 * diverse feature seed candidates across all domains and communities BEFORE calling an LLM.
 */
export function discoverFeatureSeeds(
  graph: ParsedGraph,
  indexedFilePaths: string[],
  options?: { maxSeeds?: number }
): FeatureSeedCandidate[] {
  const maxSeeds = Math.max(4, options?.maxSeeds ?? 24);
  const communityTitles = new Map<number, string>();
  for (const comm of graph.report.communities) {
    if (typeof comm.cid === 'number' && comm.title) {
      communityTitles.set(comm.cid, comm.title);
    }
  }

  // Group eligible nodes by normalized source file
  const fileNodes = new Map<string, GraphNode[]>();
  const nodeMap = new Map<string, GraphNode>();
  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    if (!node.source_file) continue;
    const norm = normalizePathSlashes(node.source_file).replace(/^\.\//, '');
    if (shouldIgnorePath(norm)) continue;
    if (norm.toLowerCase().endsWith('.json') && !isMeaningfulStructuralJson(norm)) continue;
    const list = fileNodes.get(norm) ?? [];
    list.push(node);
    fileNodes.set(norm, list);
  }

  // Also capture structural JSON/route files present only in indexedFilePaths
  for (const rawPath of indexedFilePaths) {
    const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '');
    if (shouldIgnorePath(norm)) continue;
    if (fileNodes.has(norm)) continue;
    if (isMeaningfulStructuralJson(norm)) {
      fileNodes.set(norm, []);
    }
  }

  // Build quick outgoing semantic neighbor map to list related involvedFiles per seed
  const outFilesByNode = new Map<string, Set<string>>();
  for (const e of graph.edges) {
    if (e.label === 'contains') continue;
    const toNode = nodeMap.get(e.to);
    if (!toNode?.source_file) continue;
    const toFile = normalizePathSlashes(toNode.source_file).replace(/^\.\//, '');
    if (shouldIgnorePath(toFile)) continue;
    if (toFile.toLowerCase().endsWith('.json') && !isMeaningfulStructuralJson(toFile)) continue;
    const set = outFilesByNode.get(e.from) ?? new Set<string>();
    set.add(toFile);
    outFilesByNode.set(e.from, set);
  }

  const rawCandidates: FeatureSeedCandidate[] = [];
  for (const [filePath, nodes] of fileNodes.entries()) {
    if (isLowPriorityNoiseFile(filePath)) continue;
    const kind = classifyEntryKind(filePath);
    const hasEntryHint = ENTRY_HINT_RE.test(filePath);
    const totalDegree = nodes.reduce((sum, n) => sum + (n.degree ?? 1), 0);
    if (!kind && !hasEntryHint && totalDegree < 4) continue;

    const sortedNodes = [...nodes].sort((a, b) => (b.degree ?? 1) - (a.degree ?? 1));
    const topNode = sortedNodes[0];
    const domain = extractDomainKey(filePath);
    const communityCid =
      topNode && typeof topNode.community === 'number' ? topNode.community : undefined;
    const communityTitle =
      communityCid !== undefined
        ? communityTitles.get(communityCid) ?? topNode?.community_name
        : undefined;

    const effectiveKind: EntryKind = kind ?? 'service';
    const relatedFiles = new Set<string>([filePath]);
    for (const n of sortedNodes.slice(0, 3)) {
      const out = outFilesByNode.get(n.id);
      if (!out) continue;
      for (const f of out) {
        relatedFiles.add(f);
        if (relatedFiles.size >= 4) break;
      }
      if (relatedFiles.size >= 4) break;
    }

    const score =
      Math.min(60, totalDegree * 2) +
      getKindScoreBonus(kind) +
      (hasEntryHint && !kind ? 20 : 0) +
      Math.max(0, relatedFiles.size - 1) * 4;

    rawCandidates.push({
      id: `seed-${rawCandidates.length + 1}`,
      kind: effectiveKind,
      domain,
      entryNodeId: topNode?.id ?? '',
      entryFile: filePath,
      label: topNode?.label ?? filePath.split('/').pop() ?? filePath,
      ...(communityCid !== undefined ? { communityCid } : {}),
      ...(communityTitle ? { communityTitle } : {}),
      score,
      involvedFiles: Array.from(relatedFiles),
      reason: getKindReason(effectiveKind),
    });
  }

  rawCandidates.sort((a, b) => b.score - a.score);

  // Round-robin across domains first so small peripheral modules always get representation
  const byDomain = new Map<string, FeatureSeedCandidate[]>();
  for (const c of rawCandidates) {
    const list = byDomain.get(c.domain) ?? [];
    list.push(c);
    byDomain.set(c.domain, list);
  }

  const orderedDomains = Array.from(byDomain.entries())
    .sort((a, b) => (b[1][0]?.score ?? 0) - (a[1][0]?.score ?? 0))
    .map(([domain]) => domain);

  const selected: FeatureSeedCandidate[] = [];
  const cursors = new Map<string, number>();
  while (selected.length < maxSeeds) {
    let addedAny = false;
    for (const domain of orderedDomains) {
      const list = byDomain.get(domain) ?? [];
      const cursor = cursors.get(domain) ?? 0;
      if (cursor < list.length) {
        selected.push(list[cursor]);
        cursors.set(domain, cursor + 1);
        addedAny = true;
        if (selected.length >= maxSeeds) break;
      }
    }
    if (!addedAny) break;
  }

  return selected.map((s, idx) => ({ ...s, id: `seed-${idx + 1}` }));
}

export interface NormalizedFeatureCandidate {
  id: string;
  title: string;
  summary: string;
  category: string;
  entryNodeId: string;
  entryFile: string;
  involvedNodeIds: string[];
  involvedFiles: string[];
  outcomeSummary: string;
  domain?: string;
}

export function normalizeFeatureTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[.,:;!?()[\]{}"'`«»\-_/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePathKey(p: string): string {
  return normalizePathSlashes(p).replace(/^\.\//, '').toLowerCase().trim();
}

function jaccardOverlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function areFeaturesDuplicate(
  existing: NormalizedFeatureCandidate,
  candidate: NormalizedFeatureCandidate
): boolean {
  const titleA = normalizeFeatureTitleKey(existing.title);
  const titleB = normalizeFeatureTitleKey(candidate.title);
  if (titleA && titleB && titleA === titleB) return true;

  const entryNodeA = existing.entryNodeId.trim();
  const entryNodeB = candidate.entryNodeId.trim();
  if (entryNodeA && entryNodeB && entryNodeA === entryNodeB) {
    const fileA = normalizePathKey(existing.entryFile);
    const fileB = normalizePathKey(candidate.entryFile);
    if (!fileA || !fileB || fileA === fileB) return true;
  }

  const filesA = new Set(
    [existing.entryFile, ...existing.involvedFiles].map(normalizePathKey).filter(Boolean)
  );
  const filesB = new Set(
    [candidate.entryFile, ...candidate.involvedFiles].map(normalizePathKey).filter(Boolean)
  );
  const overlap = jaccardOverlap(filesA, filesB);
  if (overlap >= 0.72) {
    const wordsA = new Set(titleA.split(' ').filter((w) => w.length >= 2));
    const wordsB = new Set(titleB.split(' ').filter((w) => w.length >= 2));
    const titleSim = jaccardOverlap(wordsA, wordsB);
    if (titleSim >= 0.4 || overlap >= 0.85) return true;
  }

  return false;
}

function mergeTwoFeatures(
  primary: NormalizedFeatureCandidate,
  secondary: NormalizedFeatureCandidate
): NormalizedFeatureCandidate {
  const unionNodes = Array.from(new Set([...primary.involvedNodeIds, ...secondary.involvedNodeIds]));
  const unionFiles = Array.from(new Set([...primary.involvedFiles, ...secondary.involvedFiles]));
  return {
    ...primary,
    summary:
      secondary.summary.length > primary.summary.length ? secondary.summary : primary.summary,
    outcomeSummary:
      secondary.outcomeSummary.length > primary.outcomeSummary.length
        ? secondary.outcomeSummary
        : primary.outcomeSummary,
    entryNodeId: primary.entryNodeId || secondary.entryNodeId,
    entryFile: primary.entryFile || secondary.entryFile,
    involvedNodeIds: unionNodes,
    involvedFiles: unionFiles,
    domain: primary.domain || secondary.domain,
  };
}

/**
 * Validates feature node/file references against known graph sets and merges
 * duplicate/overlapping features emitted by direct analysis or Map-Reduce chunks.
 */
export function deduplicateAndValidateFeatures(
  features: NormalizedFeatureCandidate[],
  options?: {
    validNodeIds?: Set<string>;
    nodeIdToFile?: Map<string, string>;
    validFiles?: Set<string>;
  }
): NormalizedFeatureCandidate[] {
  const validNodeIds = options?.validNodeIds;
  const nodeIdToFile = options?.nodeIdToFile;
  const validFiles = options?.validFiles;
  const hasNodeValidation = Boolean(validNodeIds && validNodeIds.size > 0);
  const hasFileValidation = Boolean(validFiles && validFiles.size > 0);

  const sanitized: NormalizedFeatureCandidate[] = features.map((f) => {
    const cleanEntryNodeId =
      hasNodeValidation && f.entryNodeId && !validNodeIds!.has(f.entryNodeId)
        ? ''
        : f.entryNodeId;

    const cleanInvolvedNodeIds = Array.from(
      new Set(
        f.involvedNodeIds.filter((id) => !hasNodeValidation || validNodeIds!.has(id))
      )
    );

    const normalizedEntryFile = normalizePathSlashes(f.entryFile).replace(/^\.\//, '');
    let cleanEntryFile = normalizedEntryFile;
    if (hasFileValidation && cleanEntryFile && !validFiles!.has(cleanEntryFile.toLowerCase())) {
      const recovered = cleanEntryNodeId ? nodeIdToFile?.get(cleanEntryNodeId) : undefined;
      cleanEntryFile = recovered ? normalizePathSlashes(recovered).replace(/^\.\//, '') : '';
    }
    if (!cleanEntryFile && cleanEntryNodeId && nodeIdToFile?.has(cleanEntryNodeId)) {
      cleanEntryFile = normalizePathSlashes(nodeIdToFile.get(cleanEntryNodeId)!).replace(/^\.\//, '');
    }

    const cleanInvolvedFiles = Array.from(
      new Set(
        f.involvedFiles
          .map((file) => normalizePathSlashes(file).replace(/^\.\//, ''))
          .filter(Boolean)
          .filter((file) => !hasFileValidation || validFiles!.has(file.toLowerCase()))
      )
    );
    if (cleanEntryFile && !cleanInvolvedFiles.includes(cleanEntryFile)) {
      cleanInvolvedFiles.unshift(cleanEntryFile);
    }

    return {
      ...f,
      entryNodeId: cleanEntryNodeId || cleanInvolvedNodeIds[0] || '',
      entryFile: cleanEntryFile || cleanInvolvedFiles[0] || '',
      involvedNodeIds: cleanInvolvedNodeIds,
      involvedFiles: cleanInvolvedFiles,
      domain:
        f.domain ||
        (cleanEntryFile || cleanInvolvedFiles[0]
          ? extractDomainKey(cleanEntryFile || cleanInvolvedFiles[0])
          : undefined),
    };
  });

  const merged: NormalizedFeatureCandidate[] = [];
  for (const candidate of sanitized) {
    const matchIdx = merged.findIndex((existing) => areFeaturesDuplicate(existing, candidate));
    if (matchIdx === -1) {
      merged.push(candidate);
    } else {
      merged[matchIdx] = mergeTwoFeatures(merged[matchIdx], candidate);
    }
  }

  return merged;
}

/**
 * Appends newly discovered unique features onto an existing feature list
 * while guaranteeing globally unique IDs and zero duplicates.
 */
export function mergeDiscoveredFeatures(
  existing: ProjectFeature[],
  incoming: ProjectFeature[]
): { merged: ProjectFeature[]; addedCount: number } {
  const result: ProjectFeature[] = [...existing];
  const usedIds = new Set(existing.map((f) => f.id));
  let addedCount = 0;

  for (const raw of incoming) {
    const asExisting = result.find((e) => areFeaturesDuplicate(e, raw));
    if (asExisting) continue;

    let nextId = raw.id || `discovered-${result.length + 1}`;
    let suffix = 2;
    while (usedIds.has(nextId)) {
      nextId = `${raw.id || 'discovered'}-${suffix++}`;
    }
    usedIds.add(nextId);
    result.push({ ...raw, id: nextId });
    addedCount += 1;
  }

  return { merged: result, addedCount };
}
