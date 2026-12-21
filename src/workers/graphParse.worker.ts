/// <reference lib="webworker" />
import { parseGraphifyFiles } from '../utils/graphifyParser';
import { filterGraphByExcludedPaths } from '../utils/projectFileTree';
import type { ParsedGraph } from '../types/graphify';

export interface GraphParseWorkerRequest {
  requestId: number;
  graphHtmlFile?: File;
  graphReportFile?: File;
  graphHtmlText?: string;
  graphReportText?: string;
  excludedPaths: string[];
}

export type GraphParseWorkerResponse =
  | {
      requestId: number;
      ok: true;
      graph: ParsedGraph;
      rawNodeCount: number;
      rawEdgeCount: number;
    }
  | {
      requestId: number;
      ok: false;
      error: string;
    };

const workerScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (event: MessageEvent<GraphParseWorkerRequest>) => {
  const { requestId, graphHtmlFile, graphReportFile, graphHtmlText, graphReportText, excludedPaths } =
    event.data;

  try {
    const [html, report] = await Promise.all([
      graphHtmlText !== undefined
        ? Promise.resolve(graphHtmlText)
        : graphHtmlFile
          ? graphHtmlFile.text()
          : Promise.reject(new Error('فایل graph.html به پردازشگر ارسال نشده است.')),
      graphReportText !== undefined
        ? Promise.resolve(graphReportText)
        : graphReportFile
          ? graphReportFile.text()
          : Promise.reject(new Error('فایل GRAPH_REPORT.md به پردازشگر ارسال نشده است.')),
    ]);

    const rawGraph = parseGraphifyFiles(html, report);
    const filteredGraph =
      excludedPaths.length > 0
        ? filterGraphByExcludedPaths(rawGraph, new Set(excludedPaths))
        : rawGraph;

    const response: GraphParseWorkerResponse = {
      requestId,
      ok: true,
      graph: filteredGraph,
      rawNodeCount: rawGraph.nodes.length,
      rawEdgeCount: rawGraph.edges.length,
    };
    workerScope.postMessage(response);
  } catch (err) {
    const response: GraphParseWorkerResponse = {
      requestId,
      ok: false,
      error: err instanceof Error ? err.message : 'خطا در پردازش فایل‌های گراف داخل Web Worker',
    };
    workerScope.postMessage(response);
  }
};
