import type {
  FeatureWalkthrough,
  ParsedGraph,
  ProjectAnalysisResponse,
} from '../types/graphify';
import type { ReasoningLevel } from './reasoningPlans';

const CACHE_DB_NAME = 'graph-story-cache';
const CACHE_DB_VERSION = 1;
const CACHE_STORE_NAME = 'entries';
const CACHE_SCHEMA_VERSION = 1;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const CACHE_MAX_ENTRIES = 45;

export interface FingerprintInput {
  projectFolderName: string;
  graphHtmlSize: number;
  graphHtmlLastModified: number;
  graphReportSize: number;
  graphReportLastModified: number;
  excludedPaths: Iterable<string>;
}

/**
 * Computes a fast, deterministic 64-bit dual-lane FNV-1a fingerprint string for a
 * project selection so repeated opens/retries reuse cached parses and AI outputs.
 */
export function stableHashString(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((h1 >>> 0) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
}

export function computeProjectFingerprint(input: FingerprintInput): string {
  const sortedExcluded = Array.from(input.excludedPaths)
    .map((p) => p.trim())
    .filter(Boolean)
    .sort();
  const excludedSig = sortedExcluded.join('|');
  const raw = [
    CACHE_SCHEMA_VERSION,
    input.projectFolderName.trim(),
    input.graphHtmlSize,
    input.graphHtmlLastModified,
    input.graphReportSize,
    input.graphReportLastModified,
    sortedExcluded.length,
    stableHashString(excludedSig),
  ].join('::');
  return `p_${stableHashString(raw)}_${input.graphHtmlSize}`;
}

export function buildGraphCacheKey(fingerprint: string): string {
  return `v${CACHE_SCHEMA_VERSION}:graph:${fingerprint}`;
}

export function buildAnalysisCacheKey(params: {
  fingerprint: string;
  provider: string;
  baseUrl: string;
  model: string;
  reasoningLevel: ReasoningLevel;
  hasSourceCode: boolean;
}): string {
  const configSig = stableHashString(
    `${params.provider}|${params.baseUrl.trim()}|${params.model.trim()}|${params.reasoningLevel}|${params.hasSourceCode ? 1 : 0}`
  );
  return `v${CACHE_SCHEMA_VERSION}:analysis:${params.fingerprint}:${configSig}`;
}

const WALKTHROUGH_SCHEMA_VERSION = 2;

export function buildWalkthroughCacheKey(params: {
  fingerprint: string;
  provider: string;
  baseUrl: string;
  model: string;
  reasoningLevel: ReasoningLevel;
  featureId: string;
}): string {
  const configSig = stableHashString(
    `${params.provider}|${params.baseUrl.trim()}|${params.model.trim()}|${params.reasoningLevel}|${params.featureId}`
  );
  return `v${CACHE_SCHEMA_VERSION}-w${WALKTHROUGH_SCHEMA_VERSION}:walkthrough:${params.fingerprint}:${configSig}`;
}

interface CacheRecord<T> {
  key: string;
  kind: 'graph' | 'analysis' | 'walkthrough';
  value: T;
  createdAt: number;
  lastAccessedAt: number;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(CACHE_DB_NAME, CACHE_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE_NAME)) {
          const store = db.createObjectStore(CACHE_STORE_NAME, { keyPath: 'key' });
          store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });

  return dbPromise;
}

async function readEntry<T>(key: string): Promise<T | null> {
  const db = await openCacheDb();
  if (!db) return null;

  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      const getReq = store.get(key);

      getReq.onsuccess = () => {
        const record = getReq.result as CacheRecord<T> | undefined;
        if (!record) {
          resolve(null);
          return;
        }
        const now = Date.now();
        if (now - record.createdAt > CACHE_TTL_MS) {
          store.delete(key);
          resolve(null);
          return;
        }
        record.lastAccessedAt = now;
        store.put(record);
        resolve(record.value);
      };
      getReq.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function pruneIfNeeded(store: IDBObjectStore): Promise<void> {
  try {
    const countReq = store.count();
    countReq.onsuccess = () => {
      const total = countReq.result;
      if (total <= CACHE_MAX_ENTRIES) return;
      let toDelete = total - CACHE_MAX_ENTRIES;
      const idx = store.index('lastAccessedAt');
      const cursorReq = idx.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || toDelete <= 0) return;
        store.delete(cursor.primaryKey);
        toDelete -= 1;
        cursor.continue();
      };
    };
  } catch {
    // Ignore pruning errors silently
  }
}

async function writeEntry<T>(
  key: string,
  kind: CacheRecord<T>['kind'],
  value: T
): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const now = Date.now();
      const tx = db.transaction(CACHE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(CACHE_STORE_NAME);
      const record: CacheRecord<T> = {
        key,
        kind,
        value,
        createdAt: now,
        lastAccessedAt: now,
      };
      store.put(record);
      pruneIfNeeded(store);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function getCachedParsedGraph(fingerprint: string): Promise<ParsedGraph | null> {
  return readEntry<ParsedGraph>(buildGraphCacheKey(fingerprint));
}

export function setCachedParsedGraph(fingerprint: string, graph: ParsedGraph): Promise<void> {
  return writeEntry(buildGraphCacheKey(fingerprint), 'graph', graph);
}

export function getCachedProjectAnalysis(key: string): Promise<ProjectAnalysisResponse | null> {
  return readEntry<ProjectAnalysisResponse>(key);
}

export function setCachedProjectAnalysis(
  key: string,
  analysis: ProjectAnalysisResponse
): Promise<void> {
  return writeEntry(key, 'analysis', analysis);
}

export function getCachedFeatureWalkthrough(key: string): Promise<FeatureWalkthrough | null> {
  return readEntry<FeatureWalkthrough>(key);
}

export function setCachedFeatureWalkthrough(
  key: string,
  walkthrough: FeatureWalkthrough
): Promise<void> {
  return writeEntry(key, 'walkthrough', walkthrough);
}
