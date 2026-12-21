import type { GraphNode, LoadedProjectBundle, ProjectFeature } from '../types/graphify';
import { parseGraphifyFiles } from './graphifyParser';
import {
  IGNORED_DIRS,
  hasIgnoredDirSegment,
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

const MAX_FILE_SIZE_BYTES = 180_000;
const MAX_TOTAL_INDEXED_FILES = 1500;

function isReadableSourceFile(filePath: string, size: number): boolean {
  if (size > MAX_FILE_SIZE_BYTES || size === 0) return false;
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
    if (IGNORED_DIRS.has(entry.name)) return;
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();

    const readAllBatch = async (): Promise<FileSystemEntry[]> => {
      const all: FileSystemEntry[] = [];
      let batch: FileSystemEntry[] = [];
      do {
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject)
        );
        all.push(...batch);
      } while (batch.length > 0);
      return all;
    };

    const children = await readAllBatch();
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    for (const child of children) {
      await traverseDropEntry(child, nextPrefix, out);
    }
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

  const sourceFiles = new Map<string, string>();
  const codeCandidates = entries
    .filter((e) => isReadableSourceFile(e.relPath, e.file.size))
    .slice(0, MAX_TOTAL_INDEXED_FILES);

  const totalFiles = codeCandidates.length;
  const totalBytes = codeCandidates.reduce((sum, entry) => sum + entry.file.size, 0);
  let processedFiles = 0;
  let processedBytes = 0;

  onProgress?.({
    processedFiles,
    totalFiles,
    processedBytes,
    totalBytes,
  });

  const CHUNK_SIZE = 30;
  for (let i = 0; i < codeCandidates.length; i += CHUNK_SIZE) {
    const chunk = codeCandidates.slice(i, i + CHUNK_SIZE);
    await Promise.all(
      chunk.map(async (entry) => {
        try {
          const text = await entry.file.text();
          sourceFiles.set(entry.relPath, text);
        } catch {
          // Skip unreadable files quietly
        } finally {
          processedFiles += 1;
          processedBytes += entry.file.size;
        }
      })
    );
    onProgress?.({
      processedFiles,
      totalFiles,
      processedBytes,
      totalBytes,
    });
  }

  return {
    projectFolderName: rootName,
    hasGraphHtml: true,
    hasGraphReport: true,
    hasSourceCode: sourceFiles.size > 0,
    graph,
    sourceFiles,
    totalIndexedFiles: sourceFiles.size,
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
    if (IGNORED_DIRS.has(entry.name)) {
      out.push({ path: nextPrefix, size: 0, isCollapsedIgnoredDir: true });
      return;
    }
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();

    const readAllBatch = async (): Promise<FileSystemEntry[]> => {
      const all: FileSystemEntry[] = [];
      let batch: FileSystemEntry[] = [];
      do {
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject)
        );
        all.push(...batch);
      } while (batch.length > 0);
      return all;
    };

    const children = await readAllBatch();
    for (const child of children) {
      await traverseDropEntryForStaging(child, nextPrefix, out);
    }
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
  const [graphHtmlText, graphReportText] = await Promise.all([
    staged.graphHtmlFile.text(),
    staged.graphReportFile.text(),
  ]);

  const rawGraph = parseGraphifyFiles(graphHtmlText, graphReportText);
  const graph = filterGraphByExcludedPaths(rawGraph, excludedPaths);

  const sourceFiles = new Map<string, string>();
  const codeCandidates = staged.entries
    .filter(
      (e): e is StagedFileEntry & { file: File } =>
        Boolean(e.file) &&
        !e.isCollapsedIgnoredDir &&
        !e.isRequired &&
        !isPathExcludedBySelection(e.relPath, excludedPaths) &&
        isReadableSourceFile(e.relPath, e.size)
    )
    .slice(0, MAX_TOTAL_INDEXED_FILES);

  const totalFiles = codeCandidates.length;
  const totalBytes = codeCandidates.reduce((sum, entry) => sum + entry.size, 0);
  let processedFiles = 0;
  let processedBytes = 0;

  onProgress?.({
    processedFiles,
    totalFiles,
    processedBytes,
    totalBytes,
  });

  const CHUNK_SIZE = 30;
  for (let i = 0; i < codeCandidates.length; i += CHUNK_SIZE) {
    const chunk = codeCandidates.slice(i, i + CHUNK_SIZE);
    await Promise.all(
      chunk.map(async (entry) => {
        try {
          const text = await entry.file.text();
          sourceFiles.set(entry.relPath, text);
        } catch {
          // Skip unreadable files quietly
        } finally {
          processedFiles += 1;
          processedBytes += entry.size;
        }
      })
    );
    onProgress?.({
      processedFiles,
      totalFiles,
      processedBytes,
      totalBytes,
    });
  }

  return {
    projectFolderName: staged.projectFolderName,
    hasGraphHtml: true,
    hasGraphReport: true,
    hasSourceCode: sourceFiles.size > 0,
    graph,
    sourceFiles,
    totalIndexedFiles: sourceFiles.size,
  };
}

/**
 * Resolves a Graphify `source_file` path against the browser-indexed project files.
 */
export function resolveSourceFileContent(
  targetPath: string,
  sourceFiles: Map<string, string>
): { path: string; content: string } | null {
  if (!targetPath || sourceFiles.size === 0) return null;
  const normalized = normalizeRelativePath(targetPath).replace(/^\.\//, '');

  const exact = sourceFiles.get(normalized);
  if (exact !== undefined) {
    return { path: normalized, content: exact };
  }

  for (const [key, value] of sourceFiles.entries()) {
    if (key.endsWith(`/${normalized}`) || normalized.endsWith(`/${key}`)) {
      return { path: key, content: value };
    }
  }

  return null;
}

/**
 * Collects relevant source code files for a selected feature subgraph,
 * formatting lines with 1-based line numbers so Gemini cites accurate line numbers.
 */
export function collectFeatureSourceContext(
  subgraphNodes: GraphNode[],
  feature: ProjectFeature,
  sourceFiles: Map<string, string>,
  limits?: { maxFiles?: number; maxTotalChars?: number }
): Record<string, string> {
  const candidates: Array<{ filePath: string; maxLines: number }> = [];
  const seenCandidates = new Set<string>();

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
      pushCandidate(node.source_file, 85);
    }
  }

  const result: Record<string, string> = {};
  let totalChars = 0;
  const MAX_FILES = limits?.maxFiles ?? 6;
  const MAX_TOTAL_CHARS = limits?.maxTotalChars ?? 24_000;

  for (const { filePath, maxLines } of candidates) {
    if (Object.keys(result).length >= MAX_FILES || totalChars >= MAX_TOTAL_CHARS) break;
    const resolved = resolveSourceFileContent(filePath, sourceFiles);
    if (!resolved || result[resolved.path] !== undefined) continue;

    const lines = resolved.content.split(/\r?\n/).slice(0, maxLines);
    const numbered = lines.map((line, idx) => `${idx + 1}: ${line}`).join('\n');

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
