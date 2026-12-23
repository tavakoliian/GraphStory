import type { GraphNode, LoadedProjectBundle, ParsedGraph, ProjectFeature } from '../types/graphify';
import { cleanSymbolName } from './functionLookup';
import { parseGraphifyFiles } from './graphifyParser';
import {
  hasIgnoredDirSegment,
  isIgnoredDirName,
  isLowPriorityNoiseFile,
  normalizePathSlashes,
  shouldIgnorePath,
} from './pathFilter';
import {
  buildProjectFileTree,
  classifyDirName,
  classifyRelativePath,
  detectIgnoredFoldersPresent,
  filterGraphByExcludedPaths,
  getDefaultExcludedPaths,
  isPathExcludedBySelection,
  isRequiredGraphifyPath,
  type FileTreeNode,
  type StagedFileEntry,
} from './projectFileTree';
import { parseGraphifyInWorkerOrFallback } from './graphWorkerClient';
import {
  computeProjectFingerprint,
  getCachedParsedGraph,
  setCachedParsedGraph,
} from './projectCache';

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.rb',
  '.php',
  '.cs',
  '.vue',
  '.svelte',
  '.sql',
  '.prisma',
  '.graphql',
  '.gql',
  '.css',
  '.scss',
  '.html',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.md',
]);

// Storing lightweight File handles lets us safely index far larger repositories without
// reading every file into browser RAM up front; only the 5-6 files needed per feature are read.
export const MAX_FILE_SIZE_BYTES = 1_048_576; // 1 MiB
const MAX_TOTAL_INDEXED_FILES = 5_000;
const DROP_TRAVERSAL_CONCURRENCY = 24;

export function isReadableSourceFile(filePath: string, size: number): boolean {
  if (!Number.isFinite(size) || size > MAX_FILE_SIZE_BYTES || size <= 0) return false;
  if (shouldIgnorePath(filePath)) return false;
  if (filePath.includes('graphify-out/')) return false;

  const dotIdx = filePath.lastIndexOf('.');
  if (dotIdx === -1) return false;
  const ext = filePath.slice(dotIdx).toLowerCase();
  return CODE_EXTENSIONS.has(ext);
}

function normalizeRelativePath(rawPath: string): string {
  return normalizePathSlashes(rawPath);
}

/**
 * Scores candidate source files by Graphify degree and core-application relevance so
 * large projects never drop important controllers/services due to filesystem ordering.
 */
function prioritizeCandidatesByGraph<T extends { relPath: string }>(
  candidates: T[],
  graph: ParsedGraph
): T[] {
  const degreeByPath = new Map<string, number>();
  const degreeByBasename = new Map<string, number>();

  for (const node of graph.nodes) {
    if (!node.source_file) continue;
    const norm = normalizeRelativePath(node.source_file).replace(/^\.\//, '');
    const deg = node.degree ?? 1;
    degreeByPath.set(norm, (degreeByPath.get(norm) ?? 0) + deg);
    const slashIdx = norm.lastIndexOf('/');
    const base = slashIdx === -1 ? norm : norm.slice(slashIdx + 1);
    degreeByBasename.set(base, Math.max(degreeByBasename.get(base) ?? 0, deg));
  }

  return [...candidates]
    .map((entry) => {
      const norm = normalizeRelativePath(entry.relPath).replace(/^\.\//, '');
      const isNoise = isLowPriorityNoiseFile(norm);
      const exactDeg = degreeByPath.get(norm);
      const slashIdx = norm.lastIndexOf('/');
      const base = slashIdx === -1 ? norm : norm.slice(slashIdx + 1);
      const graphDeg = exactDeg ?? (degreeByBasename.has(base) ? 1 : 0);
      const score = (graphDeg > 0 ? 100 + graphDeg : 0) - (isNoise ? 200 : 0);
      return { entry, score, isNoise };
    })
    .sort((a, b) => {
      if (a.isNoise !== b.isNoise) return a.isNoise ? 1 : -1;
      return b.score - a.score;
    })
    .map((item) => item.entry);
}

async function readDirectoryAllEntries(dirEntry: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dirEntry.createReader();
  const all: FileSystemEntry[] = [];
  let batch: FileSystemEntry[] = [];
  do {
    batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject)
    );
    all.push(...batch);
  } while (batch.length > 0);
  return all;
}

async function mapWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let nextIdx = 0;
  const count = Math.min(concurrency, items.length);
  const runners = Array.from({ length: count }, async () => {
    while (nextIdx < items.length) {
      const current = items[nextIdx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Strips the root folder prefix returned by `<input webkitdirectory>`
 * e.g. "my-project/app/routes/index.tsx" -> "app/routes/index.tsx"
 */
function stripRootDirectory(paths: Array<{ path: string; file: File }>): {
  rootName: string;
  entries: Array<{ relPath: string; file: File }>;
} {
  if (paths.length === 0) {
    return { rootName: 'پروژه', entries: [] };
  }
  const firstNormalized = normalizeRelativePath(paths[0].path);
  const firstSlash = firstNormalized.indexOf('/');
  const rootName = firstSlash > 0 ? firstNormalized.slice(0, firstSlash) : 'پروژه';

  const allShareRoot =
    firstSlash > 0 &&
    paths.every((item) => normalizeRelativePath(item.path).startsWith(`${rootName}/`));

  const entries = paths.map((item) => {
    const norm = normalizeRelativePath(item.path);
    const relPath = allShareRoot ? norm.slice(rootName.length + 1) : norm;
    return { relPath, file: item.file };
  });

  return { rootName, entries };
}

export interface FolderReadProgress {
  processedFiles: number;
  totalFiles: number;
  processedBytes: number;
  totalBytes: number;
}

export async function loadProjectFromFileList(
  fileList: FileList | File[],
  onProgress?: (progress: FolderReadProgress) => void
): Promise<LoadedProjectBundle> {
  const rawList: Array<{ path: string; file: File }> = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const relPath = file.webkitRelativePath || file.name;
    if (hasIgnoredDirSegment(relPath)) continue;
    rawList.push({ path: relPath, file });
  }

  return buildBundleFromEntries(rawList, onProgress);
}

async function traverseDropEntry(
  entry: FileSystemEntry,
  prefix: string,
  out: Array<{ path: string; file: File }>
): Promise<void> {
  if (entry.isFile) {
    const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (hasIgnoredDirSegment(fullPath)) return;
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) =>
      fileEntry.file(resolve, reject)
    );
    out.push({ path: fullPath, file });
  } else if (entry.isDirectory) {
    if (isIgnoredDirName(entry.name)) return;
    const children = await readDirectoryAllEntries(entry as FileSystemDirectoryEntry);
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    await mapWithConcurrency(children, DROP_TRAVERSAL_CONCURRENCY, (child) =>
      traverseDropEntry(child, nextPrefix, out)
    );
  }
}

export async function loadProjectFromDataTransfer(
  dataTransfer: DataTransfer,
  onProgress?: (progress: FolderReadProgress) => void
): Promise<LoadedProjectBundle> {
  const items = Array.from(dataTransfer.items || []);
  const collected: Array<{ path: string; file: File }> = [];

  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      await traverseDropEntry(entry, '', collected);
    }
  }

  if (collected.length === 0 && dataTransfer.files.length > 0) {
    return loadProjectFromFileList(dataTransfer.files, onProgress);
  }

  return buildBundleFromEntries(collected, onProgress);
}

async function buildBundleFromEntries(
  rawEntries: Array<{ path: string; file: File }>,
  onProgress?: (progress: FolderReadProgress) => void
): Promise<LoadedProjectBundle> {
  const { rootName, entries } = stripRootDirectory(rawEntries);

  const graphHtmlEntry =
    entries.find((e) => e.relPath.toLowerCase() === 'graphify-out/graph.html') ??
    entries.find((e) => e.relPath.toLowerCase().endsWith('/graphify-out/graph.html'));

  const graphReportEntry =
    entries.find((e) => e.relPath.toLowerCase() === 'graphify-out/graph_report.md') ??
    entries.find((e) => e.relPath.toLowerCase().endsWith('/graphify-out/graph_report.md'));

  if (!graphHtmlEntry || !graphReportEntry) {
    const missingItems: string[] = [];
    if (!graphHtmlEntry) missingItems.push('graphify-out/graph.html');
    if (!graphReportEntry) missingItems.push('graphify-out/GRAPH_REPORT.md');

    throw new Error(
      `فایل‌های ضروری در پوشه graphify-out پیدا نشدند (${missingItems.join(' و ')}). لطفاً مطمئن شوید خروجی‌های Graphify داخل پوشه graphify-out در پروژه شما قرار دارند.`
    );
  }

  const [graphHtmlText, graphReportText] = await Promise.all([
    graphHtmlEntry.file.text(),
    graphReportEntry.file.text(),
  ]);

  const graph = parseGraphifyFiles(graphHtmlText, graphReportText);

  const filteredCandidates = entries.filter((e) => isReadableSourceFile(e.relPath, e.file.size));
  const codeCandidates = prioritizeCandidatesByGraph(filteredCandidates, graph).slice(
    0,
    MAX_TOTAL_INDEXED_FILES
  );

  const sourceFiles = new Map<string, string>();
  const sourceFileHandles = new Map<string, File>();
  const indexedFilePaths: string[] = [];
  const totalFiles = codeCandidates.length;
  const totalBytes = codeCandidates.reduce((sum, entry) => sum + entry.file.size, 0);

  for (const entry of codeCandidates) {
    sourceFileHandles.set(entry.relPath, entry.file);
    indexedFilePaths.push(entry.relPath);
  }

  onProgress?.({
    processedFiles: totalFiles,
    totalFiles,
    processedBytes: totalBytes,
    totalBytes,
  });

  return {
    projectFolderName: rootName,
    hasGraphHtml: true,
    hasGraphReport: true,
    hasSourceCode: sourceFileHandles.size > 0,
    graph,
    sourceFiles,
    sourceFileHandles,
    indexedFilePaths,
    totalIndexedFiles: sourceFileHandles.size,
  };
}

export interface StagedProjectFolder {
  projectFolderName: string;
  entries: StagedFileEntry[];
  fileTree: FileTreeNode[];
  defaultExcludedPaths: Set<string>;
  detectedIgnoredFolders: string[];
  graphHtmlFile: File;
  graphReportFile: File;
}

function collapseRawEntriesForStaging(
  rawEntries: Array<{ path: string; file?: File; size: number; isCollapsedIgnoredDir?: boolean }>
): {
  rootName: string;
  stagedEntries: StagedFileEntry[];
  graphHtmlFile: File;
  graphReportFile: File;
} {
  if (rawEntries.length === 0) {
    throw new Error('هیچ فایلی در پوشه انتخاب‌شده پیدا نشد.');
  }

  const firstNormalized = normalizeRelativePath(rawEntries[0].path);
  const firstSlash = firstNormalized.indexOf('/');
  const rootName = firstSlash > 0 ? firstNormalized.slice(0, firstSlash) : 'پروژه';

  const allShareRoot =
    firstSlash > 0 &&
    rawEntries.every((item) => normalizeRelativePath(item.path).startsWith(`${rootName}/`));

  const relEntries = rawEntries.map((item) => {
    const norm = normalizeRelativePath(item.path);
    const relPath = allShareRoot ? norm.slice(rootName.length + 1) : norm;
    return { ...item, relPath };
  });

  const graphHtmlEntry =
    relEntries.find((e) => e.file && e.relPath.toLowerCase() === 'graphify-out/graph.html') ??
    relEntries.find((e) => e.file && e.relPath.toLowerCase().endsWith('/graphify-out/graph.html'));

  const graphReportEntry =
    relEntries.find((e) => e.file && e.relPath.toLowerCase() === 'graphify-out/graph_report.md') ??
    relEntries.find(
      (e) => e.file && e.relPath.toLowerCase().endsWith('/graphify-out/graph_report.md')
    );

  if (!graphHtmlEntry?.file || !graphReportEntry?.file) {
    const missingItems: string[] = [];
    if (!graphHtmlEntry?.file) missingItems.push('graphify-out/graph.html');
    if (!graphReportEntry?.file) missingItems.push('graphify-out/GRAPH_REPORT.md');

    throw new Error(
      `فایل‌های ضروری در پوشه graphify-out پیدا نشدند (${missingItems.join(' و ')}). لطفاً مطمئن شوید خروجی‌های Graphify داخل پوشه graphify-out در پروژه شما قرار دارند.`
    );
  }

  const stagedEntries: StagedFileEntry[] = [];
  const collapsedAutoDirs = new Map<string, StagedFileEntry>();

  for (const item of relEntries) {
    if (!item.relPath) continue;

    if (item.isCollapsedIgnoredDir) {
      const segs = item.relPath.split('/').filter(Boolean);
      const lastSeg = segs[segs.length - 1] ?? item.relPath;
      const check = classifyDirName(lastSeg);
      if (!collapsedAutoDirs.has(item.relPath)) {
        const entry: StagedFileEntry = {
          relPath: item.relPath,
          size: item.size,
          isIgnoredByDefault: true,
          isAutoLockedIgnore: check.isAutoLockedIgnore,
          ignoreReason: check.reason,
          isCollapsedIgnoredDir: true,
          collapsedFileCount: 0,
        };
        collapsedAutoDirs.set(item.relPath, entry);
        stagedEntries.push(entry);
      }
      continue;
    }

    const isRequired = isRequiredGraphifyPath(item.relPath);
    if (isRequired) {
      stagedEntries.push({
        relPath: item.relPath,
        file: item.file,
        size: item.size,
        isIgnoredByDefault: false,
        isAutoLockedIgnore: false,
        isRequired: true,
      });
      continue;
    }

    const cls = classifyRelativePath(item.relPath);
    // Collapse files inside auto-locked IGNORED_DIRS (e.g. node_modules, vendor, .git)
    // so massive dependency folders render instantaneously as a single tree item.
    if (cls.isAutoLockedIgnore && cls.matchedIgnoredDirPath) {
      let existing = collapsedAutoDirs.get(cls.matchedIgnoredDirPath);
      if (!existing) {
        existing = {
          relPath: cls.matchedIgnoredDirPath,
          size: 0,
          isIgnoredByDefault: true,
          isAutoLockedIgnore: true,
          ignoreReason: cls.ignoreReason,
          isCollapsedIgnoredDir: true,
          collapsedFileCount: 0,
        };
        collapsedAutoDirs.set(cls.matchedIgnoredDirPath, existing);
        stagedEntries.push(existing);
      }
      existing.size += item.size;
      existing.collapsedFileCount = (existing.collapsedFileCount ?? 0) + 1;
      continue;
    }

    stagedEntries.push({
      relPath: item.relPath,
      file: item.file,
      size: item.size,
      isIgnoredByDefault: cls.isIgnoredByDefault,
      isAutoLockedIgnore: cls.isAutoLockedIgnore,
      ignoreReason: cls.ignoreReason,
      isRequired: false,
    });
  }

  return {
    rootName,
    stagedEntries,
    graphHtmlFile: graphHtmlEntry.file,
    graphReportFile: graphReportEntry.file,
  };
}

export function stageProjectFromFileList(fileList: FileList | File[]): StagedProjectFolder {
  const rawList: Array<{ path: string; file: File; size: number }> = [];
  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const relPath = file.webkitRelativePath || file.name;
    rawList.push({ path: relPath, file, size: file.size });
  }

  const { rootName, stagedEntries, graphHtmlFile, graphReportFile } =
    collapseRawEntriesForStaging(rawList);
  const fileTree = buildProjectFileTree(stagedEntries);

  return {
    projectFolderName: rootName,
    entries: stagedEntries,
    fileTree,
    defaultExcludedPaths: getDefaultExcludedPaths(fileTree),
    detectedIgnoredFolders: detectIgnoredFoldersPresent(fileTree),
    graphHtmlFile,
    graphReportFile,
  };
}

async function traverseDropEntryForStaging(
  entry: FileSystemEntry,
  prefix: string,
  out: Array<{ path: string; file?: File; size: number; isCollapsedIgnoredDir?: boolean }>
): Promise<void> {
  if (entry.isFile) {
    const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
    out.push({ path: fullPath, file, size: file.size });
  } else if (entry.isDirectory) {
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (isIgnoredDirName(entry.name)) {
      out.push({ path: nextPrefix, size: 0, isCollapsedIgnoredDir: true });
      return;
    }
    const children = await readDirectoryAllEntries(entry as FileSystemDirectoryEntry);
    await mapWithConcurrency(children, DROP_TRAVERSAL_CONCURRENCY, (child) =>
      traverseDropEntryForStaging(child, nextPrefix, out)
    );
  }
}

export async function stageProjectFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<StagedProjectFolder> {
  const items = Array.from(dataTransfer.items || []);
  const collected: Array<{
    path: string;
    file?: File;
    size: number;
    isCollapsedIgnoredDir?: boolean;
  }> = [];

  for (const item of items) {
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      await traverseDropEntryForStaging(entry, '', collected);
    }
  }

  if (collected.length === 0 && dataTransfer.files.length > 0) {
    return stageProjectFromFileList(dataTransfer.files);
  }

  const { rootName, stagedEntries, graphHtmlFile, graphReportFile } =
    collapseRawEntriesForStaging(collected);
  const fileTree = buildProjectFileTree(stagedEntries);

  return {
    projectFolderName: rootName,
    entries: stagedEntries,
    fileTree,
    defaultExcludedPaths: getDefaultExcludedPaths(fileTree),
    detectedIgnoredFolders: detectIgnoredFoldersPresent(fileTree),
    graphHtmlFile,
    graphReportFile,
  };
}

export async function buildBundleFromStagedProject(
  staged: StagedProjectFolder,
  excludedPaths: Set<string>,
  onProgress?: (progress: FolderReadProgress) => void
): Promise<LoadedProjectBundle> {
  const cacheFingerprint = computeProjectFingerprint({
    projectFolderName: staged.projectFolderName,
    graphHtmlSize: staged.graphHtmlFile.size,
    graphHtmlLastModified: staged.graphHtmlFile.lastModified,
    graphReportSize: staged.graphReportFile.size,
    graphReportLastModified: staged.graphReportFile.lastModified,
    excludedPaths,
  });

  let graph = await getCachedParsedGraph(cacheFingerprint);
  if (!graph) {
    graph = await parseGraphifyInWorkerOrFallback({
      graphHtmlFile: staged.graphHtmlFile,
      graphReportFile: staged.graphReportFile,
      excludedPaths,
    });
    void setCachedParsedGraph(cacheFingerprint, graph);
  }

  const filteredCandidates = staged.entries.filter(
    (e): e is StagedFileEntry & { file: File } =>
      Boolean(e.file) &&
      !e.isCollapsedIgnoredDir &&
      !e.isRequired &&
      !isPathExcludedBySelection(e.relPath, excludedPaths) &&
      isReadableSourceFile(e.relPath, e.size)
  );
  const codeCandidates = prioritizeCandidatesByGraph(filteredCandidates, graph).slice(
    0,
    MAX_TOTAL_INDEXED_FILES
  );

  // Lazy-index lightweight File handles instead of eagerly loading thousands of files into RAM
  const sourceFiles = new Map<string, string>();
  const sourceFileHandles = new Map<string, File>();
  const indexedFilePaths: string[] = [];
  const totalFiles = codeCandidates.length;
  const totalBytes = codeCandidates.reduce((sum, entry) => sum + entry.size, 0);

  for (const entry of codeCandidates) {
    sourceFileHandles.set(entry.relPath, entry.file);
    indexedFilePaths.push(entry.relPath);
  }

  onProgress?.({
    processedFiles: totalFiles,
    totalFiles,
    processedBytes: totalBytes,
    totalBytes,
  });

  return {
    projectFolderName: staged.projectFolderName,
    hasGraphHtml: true,
    hasGraphReport: true,
    hasSourceCode: sourceFileHandles.size > 0,
    graph,
    sourceFiles,
    sourceFileHandles,
    indexedFilePaths,
    cacheFingerprint,
    totalIndexedFiles: sourceFileHandles.size,
  };
}

function buildBasenameIndex<T>(map: Map<string, T>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const key of map.keys()) {
    const slashIdx = key.lastIndexOf('/');
    const base = slashIdx === -1 ? key : key.slice(slashIdx + 1);
    const list = index.get(base) ?? [];
    list.push(key);
    index.set(base, list);
  }
  return index;
}

function resolveKeyInMap<T>(
  targetPath: string,
  map: Map<string, T>,
  basenameIndex?: Map<string, string[]>
): string | null {
  if (!targetPath || map.size === 0) return null;
  const normalized = normalizeRelativePath(targetPath).replace(/^\.\//, '');
  if (map.has(normalized)) return normalized;

  if (basenameIndex) {
    const slashIdx = normalized.lastIndexOf('/');
    const base = slashIdx === -1 ? normalized : normalized.slice(slashIdx + 1);
    const candidates = basenameIndex.get(base);
    if (candidates) {
      for (const key of candidates) {
        if (key.endsWith(`/${normalized}`) || normalized.endsWith(`/${key}`)) {
          return key;
        }
      }
    }
    return null;
  }

  for (const key of map.keys()) {
    if (key.endsWith(`/${normalized}`) || normalized.endsWith(`/${key}`)) {
      return key;
    }
  }
  return null;
}

/**
 * Resolves a Graphify `source_file` path against the browser-indexed project files.
 */
export function resolveSourceFileContent(
  targetPath: string,
  sourceFiles: Map<string, string>,
  basenameIndex?: Map<string, string[]>
): { path: string; content: string } | null {
  const key = resolveKeyInMap(targetPath, sourceFiles, basenameIndex);
  if (!key) return null;
  const content = sourceFiles.get(key);
  if (content === undefined) return null;
  return { path: key, content };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Extracts a compact, line-numbered slice from a source file. For large files (> maxLines),
 * anchors around the actual symbol declaration/usage lines found in the graph instead of
 * blindly cutting off at the imports at the top of the file.
 */
export function extractSymbolAnchoredLines(
  content: string,
  symbolNames: string[],
  maxLines: number
): string {
  const allLines = content.split(/\r?\n/);
  if (allLines.length <= maxLines) {
    return allLines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');
  }

  const cleanSymbols = Array.from(
    new Set(
      symbolNames
        .flatMap((s) => {
          const trimmed = s.trim();
          const cleaned = cleanSymbolName(trimmed);
          return cleaned && cleaned !== trimmed ? [cleaned, trimmed] : [cleaned || trimmed];
        })
        .filter((s) => s.length >= 3 && !/^[./]/.test(s) && !s.includes('/'))
    )
  ).slice(0, 12);

  if (cleanSymbols.length > 0) {
    const matchedLineIndices: number[] = [];
    const declPatterns = cleanSymbols.map((sym) => {
      const esc = escapeRegExp(sym);
      return {
        decl: new RegExp(
          `(?:^|\\b)(?:export\\s+)?(?:async\\s+)?(?:function|class|const|let|var|def|func|fn|interface|type|public|private|protected)\\s+${esc}\\b|\\b${esc}\\s*\\(`,
          'i'
        ),
        any: new RegExp(`\\b${esc}\\b`),
      };
    });

    for (let i = 0; i < allLines.length; i++) {
      const line = allLines[i];
      if (declPatterns.some((p) => p.decl.test(line))) {
        matchedLineIndices.push(i);
        if (matchedLineIndices.length >= 3) break;
      }
    }

    if (matchedLineIndices.length === 0) {
      for (let i = 0; i < allLines.length; i++) {
        const line = allLines[i];
        if (declPatterns.some((p) => p.any.test(line))) {
          matchedLineIndices.push(i);
          if (matchedLineIndices.length >= 2) break;
        }
      }
    }

    // Only apply anchored windowing if the match lies past the normal top slice
    const firstMatch = matchedLineIndices[0];
    if (firstMatch !== undefined && firstMatch > Math.floor(maxLines * 0.55)) {
      const headerCount = Math.min(12, Math.max(6, Math.floor(maxLines * 0.12)));
      const windowBudget = Math.max(20, maxLines - headerCount - 2);
      const halfBefore = Math.floor(windowBudget * 0.25);
      const startIdx = Math.max(headerCount, firstMatch - halfBefore);
      const endIdx = Math.min(allLines.length, startIdx + windowBudget);

      const parts: string[] = [];
      for (let i = 0; i < headerCount; i++) {
        parts.push(`${i + 1}: ${allLines[i]}`);
      }
      parts.push(`... (lines ${headerCount + 1}-${startIdx} omitted) ...`);
      for (let i = startIdx; i < endIdx; i++) {
        parts.push(`${i + 1}: ${allLines[i]}`);
      }
      return parts.join('\n');
    }
  }

  return allLines
    .slice(0, maxLines)
    .map((line, idx) => `${idx + 1}: ${line}`)
    .join('\n');
}

function collectFeatureCandidatesAndSymbols(
  subgraphNodes: GraphNode[],
  feature: ProjectFeature
): {
  candidates: Array<{ filePath: string; maxLines: number }>;
  symbolsByFile: Map<string, string[]>;
} {
  const candidates: Array<{ filePath: string; maxLines: number }> = [];
  const seenCandidates = new Set<string>();
  const symbolsByFile = new Map<string, string[]>();

  const pushCandidate = (filePath: string | undefined, maxLines: number) => {
    if (!filePath || shouldIgnorePath(filePath)) return;
    const norm = normalizeRelativePath(filePath).replace(/^\.\//, '');
    if (!norm || seenCandidates.has(norm)) return;
    seenCandidates.add(norm);
    candidates.push({ filePath: norm, maxLines });
  };

  pushCandidate(feature.entryFile, 160);
  for (const f of feature.involvedFiles) {
    pushCandidate(f, 110);
  }
  for (const node of subgraphNodes) {
    if (node.source_file && !node.source_file.endsWith('package.json')) {
      const norm = normalizeRelativePath(node.source_file).replace(/^\.\//, '');
      pushCandidate(norm, 85);
      if (node.label) {
        const list = symbolsByFile.get(norm) ?? [];
        list.push(node.label);
        symbolsByFile.set(norm, list);
      }
    }
  }

  return { candidates, symbolsByFile };
}

function gatherSymbolsForResolvedFile(
  requestedPath: string,
  resolvedPath: string,
  symbolsByFile: Map<string, string[]>
): string[] {
  const exact = symbolsByFile.get(requestedPath);
  const resolved = symbolsByFile.get(resolvedPath);
  if (exact && resolved && requestedPath !== resolvedPath) {
    return [...exact, ...resolved];
  }
  return exact ?? resolved ?? [];
}

/**
 * Collects relevant source code files for a selected feature subgraph (sync, preloaded maps),
 * formatting lines with 1-based line numbers and symbol-anchored windows on large files.
 */
export function collectFeatureSourceContext(
  subgraphNodes: GraphNode[],
  feature: ProjectFeature,
  sourceFiles: Map<string, string>,
  limits?: { maxFiles?: number; maxTotalChars?: number }
): Record<string, string> {
  const { candidates, symbolsByFile } = collectFeatureCandidatesAndSymbols(subgraphNodes, feature);
  const basenameIndex = buildBasenameIndex(sourceFiles);
  const result: Record<string, string> = {};
  let totalChars = 0;
  const MAX_FILES = limits?.maxFiles ?? 6;
  const MAX_TOTAL_CHARS = limits?.maxTotalChars ?? 24_000;

  for (const { filePath, maxLines } of candidates) {
    if (Object.keys(result).length >= MAX_FILES || totalChars >= MAX_TOTAL_CHARS) break;
    const resolved = resolveSourceFileContent(filePath, sourceFiles, basenameIndex);
    if (!resolved || result[resolved.path] !== undefined) continue;

    const syms = gatherSymbolsForResolvedFile(filePath, resolved.path, symbolsByFile);
    const numbered = extractSymbolAnchoredLines(resolved.content, syms, maxLines);

    const remaining = MAX_TOTAL_CHARS - totalChars;
    if (numbered.length <= remaining) {
      result[resolved.path] = numbered;
      totalChars += numbered.length;
    } else if (Object.keys(result).length === 0 || remaining >= 1_200) {
      result[resolved.path] = numbered.slice(0, remaining);
      totalChars += remaining;
      break;
    }
  }

  return result;
}

/**
 * Lazily reads ONLY the 5-6 needed source files from `sourceFileHandles` (caching them
 * into `sourceFiles`) so massive repositories never consume hundreds of MB of RAM up front.
 */
export async function collectFeatureSourceContextAsync(
  subgraphNodes: GraphNode[],
  feature: ProjectFeature,
  sourceFiles: Map<string, string>,
  sourceFileHandles?: Map<string, File>,
  limits?: { maxFiles?: number; maxTotalChars?: number }
): Promise<Record<string, string>> {
  if (!sourceFileHandles || sourceFileHandles.size === 0) {
    return collectFeatureSourceContext(subgraphNodes, feature, sourceFiles, limits);
  }

  const { candidates, symbolsByFile } = collectFeatureCandidatesAndSymbols(subgraphNodes, feature);
  const handleBasenameIndex = buildBasenameIndex(sourceFileHandles);
  const textBasenameIndex = buildBasenameIndex(sourceFiles);
  const result: Record<string, string> = {};
  let totalChars = 0;
  const MAX_FILES = limits?.maxFiles ?? 6;
  const MAX_TOTAL_CHARS = limits?.maxTotalChars ?? 24_000;

  for (const { filePath, maxLines } of candidates) {
    if (Object.keys(result).length >= MAX_FILES || totalChars >= MAX_TOTAL_CHARS) break;

    let resolved = resolveSourceFileContent(filePath, sourceFiles, textBasenameIndex);
    if (!resolved) {
      const handleKey = resolveKeyInMap(filePath, sourceFileHandles, handleBasenameIndex);
      if (handleKey) {
        const handle = sourceFileHandles.get(handleKey);
        if (handle) {
          if (
            typeof handle.size === 'number' &&
            (handle.size <= 0 || handle.size > MAX_FILE_SIZE_BYTES)
          ) {
            continue;
          }
          try {
            const text = await handle.text();
            sourceFiles.set(handleKey, text);
            resolved = { path: handleKey, content: text };
          } catch {
            continue;
          }
        }
      }
    }

    if (!resolved || result[resolved.path] !== undefined) continue;

    const syms = gatherSymbolsForResolvedFile(filePath, resolved.path, symbolsByFile);
    const numbered = extractSymbolAnchoredLines(resolved.content, syms, maxLines);

    const remaining = MAX_TOTAL_CHARS - totalChars;
    if (numbered.length <= remaining) {
      result[resolved.path] = numbered;
      totalChars += numbered.length;
    } else if (Object.keys(result).length === 0 || remaining >= 1_200) {
      result[resolved.path] = numbered.slice(0, remaining);
      totalChars += remaining;
      break;
    }
  }

  return result;
}
