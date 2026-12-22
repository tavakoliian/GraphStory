import type { ParsedGraph } from '../types/graphify';
import { parseGraphifyFiles } from './graphifyParser';
import { filterGraphByExcludedPaths } from './projectFileTree';
import type {
  GraphParseWorkerRequest,
  GraphParseWorkerResponse,
} from '../workers/graphParse.worker';

export interface ParseGraphInput {
  graphHtmlFile: File;
  graphReportFile: File;
  excludedPaths: Set<string>;
}

let sharedWorker: Worker | null = null;
let workerDisabled = false;
let nextRequestId = 1;

const pendingRequests = new Map<
  number,
  {
    resolve: (graph: ParsedGraph) => void;
    reject: (err: Error) => void;
  }
>();

function rejectAllPending(err: Error): void {
  for (const [, entry] of pendingRequests) {
    entry.reject(err);
  }
  pendingRequests.clear();
}

const WORKER_PARSE_TIMEOUT_MS = 30_000;

function getOrCreateWorker(): Worker | null {
  if (workerDisabled || typeof Worker === 'undefined') {
    return null;
  }
  if (sharedWorker) {
    return sharedWorker;
  }
  try {
    const worker = new Worker(new URL('../workers/graphParse.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (event: MessageEvent<GraphParseWorkerResponse>) => {
      const msg = event.data;
      const pending = pendingRequests.get(msg.requestId);
      if (!pending) return;
      pendingRequests.delete(msg.requestId);
      if (msg.ok) {
        pending.resolve(msg.graph);
      } else {
        pending.reject(new Error(msg.error));
      }
    };
    const disableWorker = () => {
      workerDisabled = true;
      sharedWorker = null;
      worker.terminate();
      rejectAllPending(new Error('WORKER_UNAVAILABLE'));
    };
    worker.onerror = disableWorker;
    worker.onmessageerror = disableWorker;
    sharedWorker = worker;
    return worker;
  } catch {
    workerDisabled = true;
    return null;
  }
}

async function parseGraphOnMainThread(input: ParseGraphInput): Promise<ParsedGraph> {
  const [graphHtmlText, graphReportText] = await Promise.all([
    input.graphHtmlFile.text(),
    input.graphReportFile.text(),
  ]);
  const rawGraph = parseGraphifyFiles(graphHtmlText, graphReportText);
  return input.excludedPaths.size > 0
    ? filterGraphByExcludedPaths(rawGraph, input.excludedPaths)
    : rawGraph;
}

/**
 * Parses Graphify output files inside a dedicated Web Worker so huge multi-MB
 * `graph.html` files never freeze the browser UI. Transparently falls back to
 * main-thread parsing if Workers are unavailable in the host environment.
 */
export async function parseGraphifyInWorkerOrFallback(
  input: ParseGraphInput
): Promise<ParsedGraph> {
  const worker = getOrCreateWorker();
  if (!worker) {
    return parseGraphOnMainThread(input);
  }

  const requestId = nextRequestId++;
  const payload: GraphParseWorkerRequest = {
    requestId,
    graphHtmlFile: input.graphHtmlFile,
    graphReportFile: input.graphReportFile,
    excludedPaths: Array.from(input.excludedPaths),
  };

  try {
    return await new Promise<ParsedGraph>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!pendingRequests.has(requestId)) return;
        pendingRequests.delete(requestId);
        reject(new Error('WORKER_UNAVAILABLE'));
      }, WORKER_PARSE_TIMEOUT_MS);

      pendingRequests.set(requestId, {
        resolve: (graph) => {
          clearTimeout(timer);
          resolve(graph);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        worker.postMessage(payload);
      } catch (postErr) {
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        reject(postErr instanceof Error ? postErr : new Error(String(postErr)));
      }
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'WORKER_UNAVAILABLE') {
      return parseGraphOnMainThread(input);
    }
    throw err;
  }
}
