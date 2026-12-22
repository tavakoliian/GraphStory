import type {
  CommunitySummary,
  GodNodeSummary,
  GraphEdge,
  GraphLegendItem,
  GraphNode,
  ParsedGraph,
  ParsedGraphReport,
  ProjectFeature,
} from '../types/graphify';
import { hasIgnoredDirSegment, isLowPriorityNoiseFile, normalizePathSlashes, shouldIgnorePath } from './pathFilter';
import { enforceDigestCharBudget } from './digestCompact';
import { getReasoningPlan, type ReasoningLevel } from './reasoningPlans';
import {
  ENTRY_HINT_RE,
  classifyEntryKind,
  discoverFeatureSeeds,
  extractDomainKey,
  isMeaningfulStructuralJson,
} from './featureDiscovery';

/**
 * Extracts a JSON array literal assigned to a JS variable in Graphify's graph.html
 * (e.g., `const RAW_NODES = [...];`), respecting quotes and escape characters.
 */
function extractJsArrayLiteral<T>(html: string, varName: string): T[] {
  const regex = new RegExp(`(?:const|let|var)\\s+${varName}\\s*=\\s*\\[`);
  const match = regex.exec(html);
  if (!match) {
    throw new Error(`ساختار ${varName} در فایل graph.html پیدا نشد.`);
  }

  const startIndex = match.index + match[0].length - 1;
  let depth = 0;
  let inString = false;
  let quoteChar = '';
  let escaped = false;

  for (let i = startIndex; i < html.length; i++) {
    const ch = html[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quoteChar) {
        inString = false;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      inString = true;
      quoteChar = ch;
      continue;
    }

    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        const rawJson = html.slice(startIndex, i + 1);
        return JSON.parse(rawJson) as T[];
      }
    }
  }

  throw new Error(`پایان آرایه ${varName} در فایل graph.html نامعتبر است.`);
}

export function parseGraphReportMarkdown(md: string): ParsedGraphReport {
  const lines = md.split(/\r?\n/);

  let projectName = 'پروژه ناشناس';
  let date = '';
  const summaryLines: string[] = [];
  const godNodes: GodNodeSummary[] = [];
  const communities: CommunitySummary[] = [];
  const surprisingConnections: string[] = [];

  const titleMatch = md.match(/^#\s+Graph Report\s*-\s*([^\n(]+?)(?:\s*\(([^)]+)\))?\s*$/m);
  if (titleMatch) {
    projectName = titleMatch[1].trim();
    if (titleMatch[2]) date = titleMatch[2].trim();
  }

  let section = '';
  let currentCommunity: CommunitySummary | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('## ')) {
      if (currentCommunity) {
        communities.push(currentCommunity);
        currentCommunity = null;
      }
      section = line.replace(/^##\s+/, '').toLowerCase();
      continue;
    }

    if (section.startsWith('summary') && line.startsWith('- ')) {
      summaryLines.push(line.slice(2).trim());
    } else if (section.startsWith('god nodes')) {
      const godMatch = line.match(/^\d+\.\s+`([^`]+)`\s*-\s*(\d+)\s+edges/i);
      if (godMatch) {
        godNodes.push({
          label: godMatch[1],
          edges: Number(godMatch[2]),
        });
      }
    } else if (section.startsWith('surprising connections') && line.startsWith('- ')) {
      surprisingConnections.push(line.slice(2).trim());
    } else if (section.startsWith('communities')) {
      const commMatch = line.match(/^###\s+Community\s+(\d+)\s*-\s*"?([^"\n]+)"?/i);
      if (commMatch) {
        if (currentCommunity) communities.push(currentCommunity);
        currentCommunity = {
          cid: Number(commMatch[1]),
          title: commMatch[2].trim(),
          nodeCount: 0,
          sampleNodes: [],
        };
      } else if (currentCommunity) {
        const cohMatch = line.match(/^Cohesion:\s*([\d.]+)/i);
        if (cohMatch) {
          currentCommunity.cohesion = Number(cohMatch[1]);
        }
        const nodesMatch = line.match(/^Nodes\s*\((\d+)\):\s*(.+)$/i);
        if (nodesMatch) {
          currentCommunity.nodeCount = Number(nodesMatch[1]);
          currentCommunity.sampleNodes = nodesMatch[2]
            .replace(/\(\+\d+\s+more\)/i, '')
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
        }
      }
    }
  }

  if (currentCommunity) {
    communities.push(currentCommunity);
  }

  return {
    projectName,
    date,
    summaryLines,
    godNodes,
    communities,
    surprisingConnections,
    rawMarkdown: md,
  };
}

export function parseGraphifyFiles(graphHtml: string, reportMd: string): ParsedGraph {
  const rawNodes = extractJsArrayLiteral<GraphNode>(graphHtml, 'RAW_NODES').filter(
    (n) => !(n.source_file && hasIgnoredDirSegment(n.source_file))
  );
  const validNodeIds = new Set(rawNodes.map((n) => n.id));
  const rawEdges = extractJsArrayLiteral<GraphEdge>(graphHtml, 'RAW_EDGES').filter(
    (e) => validNodeIds.has(e.from) && validNodeIds.has(e.to)
  );
  let legend: GraphLegendItem[] = [];
  try {
    legend = extractJsArrayLiteral<GraphLegendItem>(graphHtml, 'LEGEND');
  } catch {
    legend = [];
  }

  const report = parseGraphReportMarkdown(reportMd);

  return {
    nodes: rawNodes,
    edges: rawEdges,
    legend,
    report,
  };
}

/**
 * Builds an architectural digest bounded by character/token budgets using:
 * 1) Multi-language entrypoint scoring + meaningful structural JSON retention
 * 2) Stratified per-community / per-domain sampling so peripheral modules are never starved
 * 3) Deterministic featureSeeds so the AI covers real entrypoints across the project
 */
export function buildProjectDigestForAI(
  graph: ParsedGraph,
  indexedFilePaths: string[],
  reasoningLevel: ReasoningLevel = 'medium'
) {
  const plan = getReasoningPlan(reasoningLevel);
  const cleanIndexedPaths = indexedFilePaths.filter((p) => !shouldIgnorePath(p));

  const codeNodes = graph.nodes.filter(
    (n) =>
      n.source_file &&
      !shouldIgnorePath(n.source_file) &&
      (!n.source_file.toLowerCase().endsWith('.json') || isMeaningfulStructuralJson(n.source_file))
  );

  const fileGroups = new Map<string, GraphNode[]>();
  for (const node of codeNodes) {
    if (!node.source_file) continue;
    const list = fileGroups.get(node.source_file) ?? [];
    list.push(node);
    fileGroups.set(node.source_file, list);
  }

  // Score every eligible file using degree, multi-language entrypoint hints, and noise penalty
  const allCandidates = Array.from(fileGroups.entries())
    .map(([file, nodes]) => {
      const totalDegree = nodes.reduce((sum, n) => sum + (n.degree ?? 1), 0);
      const isNoise = isLowPriorityNoiseFile(file);
      const entryKind = isNoise ? null : classifyEntryKind(file);
      const isEntryHint = !isNoise && (Boolean(entryKind) || ENTRY_HINT_RE.test(file));
      const score = totalDegree + (isEntryHint ? 35 : 0) + (entryKind && entryKind !== 'ui' ? 10 : 0) - (isNoise ? 100 : 0);
      const sortedNodes = [...nodes].sort((a, b) => (b.degree ?? 1) - (a.degree ?? 1));
      const topNode = sortedNodes[0];
      const community = typeof topNode?.community === 'number' ? topNode.community : undefined;
      const domain = extractDomainKey(file);
      return {
        file,
        score,
        isNoise,
        community,
        domain,
        entryKind: entryKind ?? undefined,
        symbols: sortedNodes
          .slice(0, plan.maxSymbolsPerFile)
          .map((n) => ({ id: n.id, label: n.label, degree: n.degree ?? 1 })),
      };
    })
    .sort((a, b) => {
      if (a.isNoise !== b.isNoise) return a.isNoise ? 1 : -1;
      return b.score - a.score;
    });

  // Stratified sampling: guarantee at least 1 top non-noise file per community & per domain
  // before filling the remaining budget by global score so god files never starve small modules.
  const nonNoiseCandidates = allCandidates.filter((c) => !c.isNoise);
  const noiseCandidates = allCandidates.filter((c) => c.isNoise);

  const totalCommunitiesSet = new Set<number>();
  const totalDomainsSet = new Set<string>();
  const byStratum = new Map<string, typeof nonNoiseCandidates>();

  for (const c of nonNoiseCandidates) {
    if (c.community !== undefined) totalCommunitiesSet.add(c.community);
    totalDomainsSet.add(c.domain);
    const stratumKey = c.community !== undefined ? `c:${c.community}` : `d:${c.domain}`;
    const list = byStratum.get(stratumKey) ?? [];
    list.push(c);
    byStratum.set(stratumKey, list);
  }

  // Sort strata by their highest-scoring file
  const orderedStrata = Array.from(byStratum.values()).sort(
    (a, b) => (b[0]?.score ?? 0) - (a[0]?.score ?? 0)
  );

  const selectedFilesList: typeof allCandidates = [];
  const selectedPaths = new Set<string>();

  // Pass 1: One representative from every domain (ensures peripheral domains always survive)
  const seenDomains = new Set<string>();
  for (const c of nonNoiseCandidates) {
    if (selectedFilesList.length >= plan.maxRankedFiles) break;
    if (!seenDomains.has(c.domain)) {
      seenDomains.add(c.domain);
      selectedFilesList.push(c);
      selectedPaths.add(c.file);
    }
  }

  // Pass 2: One representative from every community not yet represented
  for (const group of orderedStrata) {
    if (selectedFilesList.length >= plan.maxRankedFiles) break;
    const first = group.find((c) => !selectedPaths.has(c.file));
    if (first && first.community !== undefined) {
      const commAlreadyCovered = selectedFilesList.some((s) => s.community === first.community);
      if (!commAlreadyCovered) {
        selectedFilesList.push(first);
        selectedPaths.add(first.file);
      }
    }
  }

  // Pass 3: Round-robin second/third picks per stratum, then global score fill
  const remainingNonNoise = nonNoiseCandidates.filter((c) => !selectedPaths.has(c.file));
  for (const c of remainingNonNoise) {
    if (selectedFilesList.length >= plan.maxRankedFiles) break;
    selectedFilesList.push(c);
    selectedPaths.add(c.file);
  }

  // Only include noise files if there is still unused ranked-file budget
  for (const c of noiseCandidates) {
    if (selectedFilesList.length >= plan.maxRankedFiles) break;
    selectedFilesList.push(c);
    selectedPaths.add(c.file);
  }

  // Re-sort final list cleanly: non-noise first, highest score first
  selectedFilesList.sort((a, b) => {
    if (a.isNoise !== b.isNoise) return a.isNoise ? 1 : -1;
    return b.score - a.score;
  });

  const rankedFiles = selectedFilesList.map(({ file, score, community, domain, entryKind, symbols }) => ({
    file,
    score,
    ...(community !== undefined ? { community } : {}),
    domain,
    ...(entryKind ? { entryKind } : {}),
    symbols,
  }));

  const representedCommunities = new Set(
    selectedFilesList.filter((c) => !c.isNoise && c.community !== undefined).map((c) => c.community!)
  );
  const representedDomains = new Set(
    selectedFilesList.filter((c) => !c.isNoise).map((c) => c.domain)
  );

  const topNodeIds = new Set(
    rankedFiles.flatMap((f) => f.symbols.map((s) => s.id))
  );

  // Prefer semantic execution edges connecting top nodes on BOTH ends before single-ended edges
  const bothEndsEdges: GraphEdge[] = [];
  const oneEndEdges: GraphEdge[] = [];
  for (const e of graph.edges) {
    if (e.label === 'contains') continue;
    const hasFrom = topNodeIds.has(e.from);
    const hasTo = topNodeIds.has(e.to);
    if (hasFrom && hasTo) {
      bothEndsEdges.push(e);
    } else if (hasFrom || hasTo) {
      oneEndEdges.push(e);
    }
  }
  const keyEdges = [...bothEndsEdges, ...oneEndEdges]
    .slice(0, plan.maxKeyEdges)
    .map((e) => ({
      from: e.from,
      to: e.to,
      label: e.label,
    }));

  const featureSeeds = discoverFeatureSeeds(graph, cleanIndexedPaths, {
    maxSeeds: plan.maxFeatureSeeds,
  }).map((seed) => ({
    id: seed.id,
    kind: seed.kind,
    domain: seed.domain,
    entryNodeId: seed.entryNodeId,
    entryFile: seed.entryFile,
    label: seed.label,
    ...(seed.communityCid !== undefined ? { communityCid: seed.communityCid } : {}),
    reason: seed.reason,
  }));

  const isIgnoredReportText = (text: string) =>
    hasIgnoredDirSegment(text) || /(?:^|[\s`"'(])node_modules(?:[\\/]|$)/i.test(text);

  // Prioritize core files in sampleIndexedPaths before noise files
  const prioritizedIndexedPaths = [
    ...cleanIndexedPaths.filter((p) => !isLowPriorityNoiseFile(p)),
    ...cleanIndexedPaths.filter((p) => isLowPriorityNoiseFile(p)),
  ];

  const rawDigest = {
    projectName: graph.report.projectName,
    totalNodes: graph.nodes.length,
    totalEdges: graph.edges.length,
    totalSourceFilesIndexed: cleanIndexedPaths.length,
    summaryLines: graph.report.summaryLines
      .filter((line) => !isIgnoredReportText(line))
      .slice(0, plan.maxSummaryLines),
    godNodes: graph.report.godNodes
      .filter((g) => !isIgnoredReportText(g.label))
      .slice(0, 12),
    communities: graph.report.communities
      .slice(0, plan.maxCommunities)
      .map((c) => ({
        ...c,
        sampleNodes: c.sampleNodes
          .filter((sample) => !isIgnoredReportText(sample))
          .slice(0, plan.maxCommunitySamples),
      })),
    surprisingConnections: graph.report.surprisingConnections
      .filter((conn) => !isIgnoredReportText(conn))
      .slice(0, 8),
    rankedFiles,
    keyEdges,
    featureSeeds,
    coverageStats: {
      totalFilesInGraph: nonNoiseCandidates.length,
      selectedFiles: selectedFilesList.filter((c) => !c.isNoise).length,
      totalCommunities: totalCommunitiesSet.size,
      representedCommunities: representedCommunities.size,
      totalDomains: totalDomainsSet.size,
      representedDomains: representedDomains.size,
    },
    sampleIndexedPaths: prioritizedIndexedPaths.slice(0, plan.maxIndexedSamples),
  };

  return enforceDigestCharBudget(rawDigest, plan.maxDigestChars);
}

/**
 * Extracts a focused execution subgraph (up to 42 nodes) around a selected feature's
 * entry node and involved files. Filters structural `contains` edges out of BFS hops
 * and prioritizes downstream execution (`outAdj`) before upstream callers (`inAdj`)
 * so DB/service/response chains stay intact.
 */
export function extractFeatureSubgraph(
  graph: ParsedGraph,
  feature: ProjectFeature
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const MAX_SEEDS = 24;
  const MAX_NODES = 42;
  const MAX_DEPTH = 3;

  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const seedIds = new Set<string>();

  const entryNode = feature.entryNodeId ? nodeMap.get(feature.entryNodeId) : undefined;
  if (entryNode && !(entryNode.source_file && shouldIgnorePath(entryNode.source_file))) {
    seedIds.add(entryNode.id);
  }
  for (const id of feature.involvedNodeIds) {
    const node = nodeMap.get(id);
    if (node && !(node.source_file && shouldIgnorePath(node.source_file))) {
      seedIds.add(id);
      if (seedIds.size >= MAX_SEEDS) break;
    }
  }

  if ((feature.involvedFiles.length > 0 || feature.entryFile) && seedIds.size < MAX_SEEDS) {
    const targetFiles = new Set(
      [...(feature.entryFile ? [feature.entryFile] : []), ...feature.involvedFiles]
        .map((tf) => normalizePathSlashes(tf).replace(/^\.\//, ''))
        .filter(Boolean)
    );
    const targetByBasename = new Map<string, string[]>();
    for (const tf of targetFiles) {
      const slashIdx = tf.lastIndexOf('/');
      const base = slashIdx === -1 ? tf : tf.slice(slashIdx + 1);
      const list = targetByBasename.get(base) ?? [];
      list.push(tf);
      targetByBasename.set(base, list);
    }

    const matchedFileNodes: GraphNode[] = [];
    for (const node of graph.nodes) {
      if (!node.source_file || shouldIgnorePath(node.source_file)) continue;
      const nodeSource = normalizePathSlashes(node.source_file).replace(/^\.\//, '');
      let matched = targetFiles.has(nodeSource);
      if (!matched) {
        const slashIdx = nodeSource.lastIndexOf('/');
        const base = slashIdx === -1 ? nodeSource : nodeSource.slice(slashIdx + 1);
        const candidates = targetByBasename.get(base);
        if (candidates) {
          for (const tf of candidates) {
            if (nodeSource.endsWith(`/${tf}`) || tf.endsWith(`/${nodeSource}`)) {
              matched = true;
              break;
            }
          }
        }
      }
      if (matched) matchedFileNodes.push(node);
    }

    // Prioritize highest-degree symbols in matching files instead of array order
    matchedFileNodes.sort((a, b) => (b.degree ?? 0) - (a.degree ?? 0));
    for (const node of matchedFileNodes) {
      seedIds.add(node.id);
      if (seedIds.size >= MAX_SEEDS) break;
    }
  }

  // Fallback: match by highest degree non-noise nodes if still empty
  if (seedIds.size === 0) {
    const highest = [...graph.nodes]
      .filter(
        (n) =>
          n.source_file &&
          !shouldIgnorePath(n.source_file) &&
          !isLowPriorityNoiseFile(n.source_file) &&
          (!n.source_file.toLowerCase().endsWith('.json') || isMeaningfulStructuralJson(n.source_file))
      )
      .sort((a, b) => (b.degree ?? 0) - (a.degree ?? 0))
      .slice(0, 4);
    for (const n of highest) seedIds.add(n.id);
  }

  // Build adjacency list separating outgoing (downstream execution) and incoming (callers)
  const outAdj = new Map<string, GraphEdge[]>();
  const inAdj = new Map<string, GraphEdge[]>();

  for (const e of graph.edges) {
    const outList = outAdj.get(e.from) ?? [];
    outList.push(e);
    outAdj.set(e.from, outList);

    const inList = inAdj.get(e.to) ?? [];
    inList.push(e);
    inAdj.set(e.to, inList);
  }

  const priorityOrder = (label: string) => {
    if (label === 'calls') return 0;
    if (label === 'imports_from' || label === 'imports') return 1;
    if (label === 'references' || label === 'declares') return 2;
    if (label === 'contains') return 9;
    return 3;
  };

  const selectedIds = new Set<string>(seedIds);
  const queue: Array<{ id: string; depth: number }> = Array.from(seedIds).map((id) => ({
    id,
    depth: 0,
  }));
  let head = 0;

  while (head < queue.length && selectedIds.size < MAX_NODES) {
    const current = queue[head++];
    if (current.depth >= MAX_DEPTH) continue;

    // Exclude structural `contains` edges from BFS hops so semantic execution chains keep the budget
    const outSemantic = (outAdj.get(current.id) ?? [])
      .filter((e) => e.label !== 'contains')
      .sort((a, b) => priorityOrder(a.label) - priorityOrder(b.label));

    // Only pull a bounded number of upstream callers so callers never crowd out downstream services/DB
    const inSemantic = (inAdj.get(current.id) ?? [])
      .filter((e) => e.label !== 'contains')
      .sort((a, b) => priorityOrder(a.label) - priorityOrder(b.label))
      .slice(0, current.depth === 0 ? 4 : 2);

    const orderedCandidates: Array<{ nextId: string; isDownstream: boolean }> = [
      ...outSemantic.map((e) => ({ nextId: e.to, isDownstream: true })),
      ...inSemantic.map((e) => ({ nextId: e.from, isDownstream: false })),
    ];

    for (const candidate of orderedCandidates) {
      const nextNode = nodeMap.get(candidate.nextId);
      if (!nextNode) continue;
      if (
        nextNode.source_file &&
        (shouldIgnorePath(nextNode.source_file) || nextNode.source_file.endsWith('package.json'))
      ) {
        continue;
      }

      if (!selectedIds.has(candidate.nextId)) {
        selectedIds.add(candidate.nextId);
        // Keep upstream callers at depth >= 2 so downstream hops remain prioritized
        const nextDepth = candidate.isDownstream ? current.depth + 1 : Math.max(2, current.depth + 1);
        queue.push({ id: candidate.nextId, depth: nextDepth });
        if (selectedIds.size >= MAX_NODES) break;
      }
    }
  }

  const nodes = Array.from(selectedIds)
    .map((id) => nodeMap.get(id))
    .filter((n): n is GraphNode => Boolean(n));

  // Collect induced semantic edges first; keep `contains` only when no semantic edge connects the pair
  const edges: GraphEdge[] = [];
  for (const id of selectedIds) {
    const outgoing = outAdj.get(id);
    if (!outgoing) continue;
    for (const e of outgoing) {
      if (selectedIds.has(e.to)) {
        edges.push(e);
      }
    }
  }

  return { nodes, edges };
}
