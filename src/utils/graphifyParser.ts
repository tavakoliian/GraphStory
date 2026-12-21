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

const ENTRY_HINT_RE =
  /(?:^|[/._-])(?:routes?|pages?|api|controllers?|actions?|loaders?|handlers?|server|app|index|main|services?)(?:[/._-]|$)/i;

/**
 * Builds a concise architectural digest bounded by character/token budgets so even
 * very large graphs (thousands of nodes) stay fast and reliable across AI providers.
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
      !n.source_file.toLowerCase().endsWith('.json')
  );

  const fileGroups = new Map<string, GraphNode[]>();
  for (const node of codeNodes) {
    if (!node.source_file) continue;
    const list = fileGroups.get(node.source_file) ?? [];
    list.push(node);
    fileGroups.set(node.source_file, list);
  }

  // Prioritize core app entrypoints, routes, controllers, pages, APIs, services, and high-degree files;
  // push tests, mocks, migrations, fixtures, and generated files to the bottom.
  const rankedFiles = Array.from(fileGroups.entries())
    .map(([file, nodes]) => {
      const totalDegree = nodes.reduce((sum, n) => sum + (n.degree ?? 1), 0);
      const isNoise = isLowPriorityNoiseFile(file);
      const isEntryHint = !isNoise && ENTRY_HINT_RE.test(file);
      const score = totalDegree + (isEntryHint ? 35 : 0) - (isNoise ? 100 : 0);
      const sortedNodes = [...nodes].sort((a, b) => (b.degree ?? 1) - (a.degree ?? 1));
      return {
        file,
        score,
        isNoise,
        symbols: sortedNodes
          .slice(0, plan.maxSymbolsPerFile)
          .map((n) => ({ id: n.id, label: n.label, degree: n.degree ?? 1 })),
      };
    })
    .sort((a, b) => {
      if (a.isNoise !== b.isNoise) return a.isNoise ? 1 : -1;
      return b.score - a.score;
    })
    .slice(0, plan.maxRankedFiles)
    .map(({ file, score, symbols }) => ({ file, score, symbols }));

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
    sampleIndexedPaths: prioritizedIndexedPaths.slice(0, plan.maxIndexedSamples),
  };

  return enforceDigestCharBudget(rawDigest, plan.maxDigestChars);
}

/**
 * Extracts a focused subgraph (up to ~34 nodes) around a selected feature's
 * entry node and involved files so the animated graph & AI trace stay sharp.
 */
export function extractFeatureSubgraph(
  graph: ParsedGraph,
  feature: ProjectFeature
): { nodes: GraphNode[]; edges: GraphEdge[] } {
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
    }
  }

  if (feature.involvedFiles.length > 0 || feature.entryFile) {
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

    for (const node of graph.nodes) {
      if (node.source_file && !shouldIgnorePath(node.source_file)) {
        const nodeSource = normalizePathSlashes(node.source_file).replace(/^\.\//, '');
        if (targetFiles.has(nodeSource)) {
          seedIds.add(node.id);
        } else {
          const slashIdx = nodeSource.lastIndexOf('/');
          const base = slashIdx === -1 ? nodeSource : nodeSource.slice(slashIdx + 1);
          const candidates = targetByBasename.get(base);
          if (candidates) {
            for (const tf of candidates) {
              if (nodeSource.endsWith(`/${tf}`) || tf.endsWith(`/${nodeSource}`)) {
                seedIds.add(node.id);
                break;
              }
            }
          }
        }
      }
      if (seedIds.size >= 18) break;
    }
  }

  // Fallback: match by highest degree nodes if still empty
  if (seedIds.size === 0) {
    const highest = [...graph.nodes]
      .filter(
        (n) =>
          n.source_file &&
          !shouldIgnorePath(n.source_file) &&
          !n.source_file.toLowerCase().endsWith('.json')
      )
      .sort((a, b) => (b.degree ?? 0) - (a.degree ?? 0))
      .slice(0, 4);
    for (const n of highest) seedIds.add(n.id);
  }

  // Build adjacency list prioritizing semantic execution edges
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
    return 3;
  };

  const selectedIds = new Set<string>(seedIds);
  const queue: Array<{ id: string; depth: number }> = Array.from(seedIds).map((id) => ({
    id,
    depth: 0,
  }));
  let head = 0;

  while (head < queue.length && selectedIds.size < 34) {
    const current = queue[head++];
    if (current.depth >= 2) continue;

    const neighbors = [
      ...(outAdj.get(current.id) ?? []),
      ...(inAdj.get(current.id) ?? []),
    ].sort((a, b) => priorityOrder(a.label) - priorityOrder(b.label));

    for (const edge of neighbors) {
      const nextId = edge.from === current.id ? edge.to : edge.from;
      const nextNode = nodeMap.get(nextId);
      if (!nextNode) continue;
      if (
        nextNode.source_file &&
        (shouldIgnorePath(nextNode.source_file) || nextNode.source_file.endsWith('package.json'))
      ) {
        continue;
      }

      if (!selectedIds.has(nextId)) {
        selectedIds.add(nextId);
        queue.push({ id: nextId, depth: current.depth + 1 });
        if (selectedIds.size >= 34) break;
      }
    }
  }

  const nodes = Array.from(selectedIds)
    .map((id) => nodeMap.get(id))
    .filter((n): n is GraphNode => Boolean(n));

  // Collect induced edges directly from selected nodes' adjacency lists (avoids scanning full graph.edges)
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
