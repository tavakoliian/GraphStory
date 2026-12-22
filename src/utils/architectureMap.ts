import type { FlowLayerKind, ParsedGraph } from '../types/graphify';
import { inferStepLayerKind } from './flowGraphLayout';
import { normalizePathSlashes, shouldIgnorePath } from './pathFilter';

export interface ArchitectureLayerSummary {
  kind: FlowLayerKind;
  title: string;
  description: string;
  fileCount: number;
  symbolCount: number;
  sampleFiles: string[];
  outgoingEdges: Array<{ to: FlowLayerKind; toTitle: string; count: number }>;
}

export interface ArchitectureLayerFlow {
  from: FlowLayerKind;
  to: FlowLayerKind;
  count: number;
}

export interface ArchitectureMapData {
  layers: ArchitectureLayerSummary[];
  flows: ArchitectureLayerFlow[];
  totalFiles: number;
  totalCrossLayerEdges: number;
}

const LAYER_ORDER: FlowLayerKind[] = [
  'ui',
  'api',
  'validation',
  'logic',
  'cache',
  'db',
  'external',
];

const LAYER_META: Record<FlowLayerKind, { title: string; description: string }> = {
  ui: {
    title: 'رابط کاربری',
    description: 'صفحه‌ها، فرم‌ها و کامپوننت‌هایی که کاربر با آن‌ها تعامل دارد.',
  },
  api: {
    title: 'ورودی و API',
    description: 'مسیرها، کنترلرها و نقاط دریافت درخواست‌های برنامه.',
  },
  validation: {
    title: 'اعتبارسنجی و امنیت',
    description: 'بررسی ورودی‌ها، احراز هویت و کنترل سطح دسترسی.',
  },
  logic: {
    title: 'منطق اصلی',
    description: 'سرویس‌ها، محاسبات و هماهنگ‌سازی جریان کاری برنامه.',
  },
  cache: {
    title: 'حافظه کش',
    description: 'ذخیره‌سازی موقت برای افزایش سرعت پاسخ‌دهی.',
  },
  db: {
    title: 'پایگاه داده',
    description: 'مدل‌ها، مخازن داده و عملیات خواندن و ذخیره اطلاعات.',
  },
  external: {
    title: 'سرویس‌های بیرونی',
    description: 'ارتباط با APIهای خارجی، پرداخت، ایمیل یا هوش مصنوعی.',
  },
};

function classifyGraphNodeLayer(label: string, sourceFile?: string): FlowLayerKind {
  const norm = sourceFile ? normalizePathSlashes(sourceFile) : '';
  const hay = `${norm} ${label}`.toLowerCase();

  // File-path heuristics first for higher precision across repositories
  if (/(?:^|\/)(?:components?|pages?|screens?|views?|modals?|layouts?|ui)\//i.test(norm)) {
    return 'ui';
  }
  if (/(?:^|\/)(?:routes?|routers?|controllers?|endpoints?|handlers?|api)\//i.test(norm)) {
    return 'api';
  }
  if (/(?:^|\/)(?:validators?|validation|schemas?|guards?|middlewares?|auth|security|permissions?)\//i.test(norm)) {
    return 'validation';
  }
  if (/(?:^|\/)(?:db|database|prisma|models?|entities|repositories|repos?|stores?|migrations?)\//i.test(norm)) {
    return 'db';
  }
  if (/(?:^|\/)(?:cache|redis)\//i.test(norm)) {
    return 'cache';
  }
  if (/(?:^|\/)(?:integrations?|clients?|providers?|webhooks?|external|mailers?|sdk)\//i.test(norm)) {
    return 'external';
  }
  if (/(?:^|\/)(?:services?|domain|core|use[-_]?cases?|utils?|helpers?|lib)\//i.test(norm) && !/(?:db|redis|auth|validat|openai|gemini|stripe)/i.test(hay)) {
    return 'logic';
  }

  return inferStepLayerKind({ filePath: norm, symbolName: label });
}

/**
 * Builds a beginner-friendly big-picture architectural layer map directly from real graph nodes and edges.
 */
export function buildArchitectureLayers(graph: ParsedGraph): ArchitectureMapData {
  const nodeLayerMap = new Map<string, FlowLayerKind>();
  const layerFiles = new Map<FlowLayerKind, Map<string, number>>();
  const layerSymbols = new Map<FlowLayerKind, number>();
  const allValidFiles = new Set<string>();

  for (const kind of LAYER_ORDER) {
    layerFiles.set(kind, new Map());
    layerSymbols.set(kind, 0);
  }

  for (const node of graph.nodes) {
    const rawFile = node.source_file ? normalizePathSlashes(node.source_file) : '';
    if (rawFile && shouldIgnorePath(rawFile)) {
      continue;
    }

    const kind = classifyGraphNodeLayer(node.label || '', rawFile);
    nodeLayerMap.set(node.id, kind);
    layerSymbols.set(kind, (layerSymbols.get(kind) ?? 0) + 1);

    if (rawFile) {
      allValidFiles.add(rawFile);
      const filesMap = layerFiles.get(kind)!;
      filesMap.set(rawFile, (filesMap.get(rawFile) ?? 0) + 1);
    }
  }

  const pairCounts = new Map<string, ArchitectureLayerFlow>();
  let totalCrossLayerEdges = 0;

  for (const edge of graph.edges) {
    if (edge.label === 'contains') continue;
    const fromLayer = nodeLayerMap.get(edge.from);
    const toLayer = nodeLayerMap.get(edge.to);
    if (!fromLayer || !toLayer || fromLayer === toLayer) continue;

    const key = `${fromLayer}->${toLayer}`;
    const existing = pairCounts.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      pairCounts.set(key, { from: fromLayer, to: toLayer, count: 1 });
    }
    totalCrossLayerEdges += 1;
  }

  const flows = Array.from(pairCounts.values()).sort((a, b) => b.count - a.count);

  const layers: ArchitectureLayerSummary[] = [];
  for (const kind of LAYER_ORDER) {
    const symbolCount = layerSymbols.get(kind) ?? 0;
    if (symbolCount === 0) continue;
    const filesMap = layerFiles.get(kind)!;
    const sampleFiles = Array.from(filesMap.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([filePath]) => filePath);

    const outgoingEdges = flows
      .filter((f) => f.from === kind)
      .slice(0, 4)
      .map((f) => ({
        to: f.to,
        toTitle: LAYER_META[f.to].title,
        count: f.count,
      }));

    layers.push({
      kind,
      title: LAYER_META[kind].title,
      description: LAYER_META[kind].description,
      fileCount: filesMap.size,
      symbolCount,
      sampleFiles,
      outgoingEdges,
    });
  }

  return {
    layers,
    flows,
    totalFiles: allValidFiles.size,
    totalCrossLayerEdges,
  };
}
