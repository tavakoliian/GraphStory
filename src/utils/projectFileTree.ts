import type { ParsedGraph } from '../types/graphify';
import { IGNORED_DIRS, normalizePathSlashes, shouldIgnorePath } from './pathFilter';

export type IgnoreReason = 'dependency-dir' | 'build-dir' | 'vcs-dir' | 'cache-dir' | 'lockfile';

export interface StagedFileEntry {
  relPath: string;
  file?: File;
  size: number;
  isIgnoredByDefault: boolean;
  isAutoLockedIgnore?: boolean;
  ignoreReason?: IgnoreReason;
  isCollapsedIgnoredDir?: boolean;
  collapsedFileCount?: number;
  isRequired?: boolean;
}

export interface FileTreeNode {
  id: string;
  name: string;
  path: string;
  kind: 'folder' | 'file';
  size: number;
  fileCount: number;
  isIgnoredByDefault: boolean;
  isAutoLockedIgnore: boolean;
  ignoreReason?: IgnoreReason;
  isRequired: boolean;
  isCollapsedIgnoredDir: boolean;
  children: FileTreeNode[];
}

export type NodeCheckState = 'checked' | 'unchecked' | 'indeterminate';

/**
 * Extra heavy folders across ecosystems that are unchecked by default in the tree
 * but can still be re-enabled by the user if needed.
 */
export const EXTRA_RECOMMENDED_EXCLUDE_DIRS = new Set([
  'bower_components',
  'Pods',
  '.gradle',
  'bin',
  'obj',
  'tmp',
  'temp',
  'logs',
  '.terraform',
  '.dart_tool',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  'storybook-static',
  '__snapshots__',
]);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'composer.lock',
  'poetry.lock',
  'Pipfile.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'go.sum',
]);

export const HEAVY_FOLDER_WARNING_EXAMPLES: Array<{ ecosystem: string; folders: string }> = [
  { ecosystem: 'JavaScript / TypeScript', folders: 'node_modules, dist, build, .next' },
  { ecosystem: 'PHP / Go / Ruby', folders: 'vendor' },
  { ecosystem: 'Python', folders: '__pycache__, venv, .venv' },
  { ecosystem: 'Java / Rust / .NET', folders: 'target, .gradle, bin, obj' },
  { ecosystem: 'Mobile / iOS / Flutter', folders: 'Pods, .dart_tool, build' },
  { ecosystem: 'عمومی و فایل‌های قفل', folders: '.git, .cache, coverage, lockfiles' },
];

export function isRequiredGraphifyPath(relPath: string): boolean {
  const norm = normalizePathSlashes(relPath).toLowerCase();
  return (
    norm === 'graphify-out/graph.html' ||
    norm.endsWith('/graphify-out/graph.html') ||
    norm === 'graphify-out/graph_report.md' ||
    norm.endsWith('/graphify-out/graph_report.md')
  );
}

export function classifyDirName(dirName: string): {
  isAutoLockedIgnore: boolean;
  isRecommendedExclude: boolean;
  reason?: IgnoreReason;
} {
  if (IGNORED_DIRS.has(dirName)) {
    let reason: IgnoreReason = 'dependency-dir';
    if (dirName === '.git' || dirName === '.idea' || dirName === '.vscode') {
      reason = 'vcs-dir';
    } else if (
      dirName === 'dist' ||
      dirName === 'build' ||
      dirName === 'out' ||
      dirName === '.next' ||
      dirName === '.nuxt' ||
      dirName === '.svelte-kit' ||
      dirName === 'target'
    ) {
      reason = 'build-dir';
    } else if (
      dirName === '.turbo' ||
      dirName === '.cache' ||
      dirName === 'coverage' ||
      dirName === '__pycache__' ||
      dirName === '.pnpm-store' ||
      dirName === '.yarn'
    ) {
      reason = 'cache-dir';
    }
    return { isAutoLockedIgnore: true, isRecommendedExclude: true, reason };
  }

  if (EXTRA_RECOMMENDED_EXCLUDE_DIRS.has(dirName)) {
    const isBuild = dirName === 'bin' || dirName === 'obj' || dirName === 'storybook-static';
    const isCache =
      dirName === 'tmp' ||
      dirName === 'temp' ||
      dirName === 'logs' ||
      dirName === '.mypy_cache' ||
      dirName === '.pytest_cache' ||
      dirName === '.ruff_cache' ||
      dirName === '.gradle';
    return {
      isAutoLockedIgnore: false,
      isRecommendedExclude: true,
      reason: isBuild ? 'build-dir' : isCache ? 'cache-dir' : 'dependency-dir',
    };
  }

  return { isAutoLockedIgnore: false, isRecommendedExclude: false };
}

export function classifyRelativePath(relPath: string): {
  isIgnoredByDefault: boolean;
  isAutoLockedIgnore: boolean;
  ignoreReason?: IgnoreReason;
  matchedIgnoredDir?: string;
  matchedIgnoredDirPath?: string;
} {
  const norm = normalizePathSlashes(relPath);
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) {
    return { isIgnoredByDefault: true, isAutoLockedIgnore: true };
  }

  // Check directory segments from root downwards
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    const check = classifyDirName(seg);
    if (check.isAutoLockedIgnore) {
      return {
        isIgnoredByDefault: true,
        isAutoLockedIgnore: true,
        ignoreReason: check.reason,
        matchedIgnoredDir: seg,
        matchedIgnoredDirPath: parts.slice(0, i + 1).join('/'),
      };
    }
  }

  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    const check = classifyDirName(seg);
    if (check.isRecommendedExclude) {
      return {
        isIgnoredByDefault: true,
        isAutoLockedIgnore: false,
        ignoreReason: check.reason,
        matchedIgnoredDir: seg,
        matchedIgnoredDirPath: parts.slice(0, i + 1).join('/'),
      };
    }
  }

  const fileName = parts[parts.length - 1];
  if (LOCKFILE_NAMES.has(fileName) || shouldIgnorePath(norm)) {
    return {
      isIgnoredByDefault: true,
      isAutoLockedIgnore: shouldIgnorePath(norm),
      ignoreReason: 'lockfile',
    };
  }

  return {
    isIgnoredByDefault: false,
    isAutoLockedIgnore: false,
  };
}

function sortTreeNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  nodes.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'folder' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });
  for (const node of nodes) {
    if (node.children.length > 0) {
      sortTreeNodes(node.children);
    }
  }
  return nodes;
}

/**
 * Builds a sorted hierarchical tree from staged project entries.
 * Auto-locked ignored directories (like node_modules, vendor, .git) are collapsed
 * to a single folder node with aggregated file count and byte size for instant rendering.
 */
export function buildProjectFileTree(entries: StagedFileEntry[]): FileTreeNode[] {
  const rootChildren = new Map<string, FileTreeNode>();

  const ensureFolder = (
    map: Map<string, FileTreeNode>,
    name: string,
    fullPath: string
  ): FileTreeNode => {
    const existing = map.get(name);
    if (existing && existing.kind === 'folder') return existing;
    const dirCheck = classifyDirName(name);
    const created: FileTreeNode = {
      id: fullPath,
      name,
      path: fullPath,
      kind: 'folder',
      size: 0,
      fileCount: 0,
      isIgnoredByDefault: dirCheck.isRecommendedExclude,
      isAutoLockedIgnore: dirCheck.isAutoLockedIgnore,
      ignoreReason: dirCheck.reason,
      isRequired: false,
      isCollapsedIgnoredDir: false,
      children: [],
    };
    map.set(name, created);
    return created;
  };

  // Track child maps per folder node path for O(1) insertion
  const childMaps = new Map<string, Map<string, FileTreeNode>>();
  childMaps.set('', rootChildren);

  const getChildMap = (parentPath: string, folderNode?: FileTreeNode): Map<string, FileTreeNode> => {
    let map = childMaps.get(parentPath);
    if (!map) {
      map = new Map<string, FileTreeNode>();
      childMaps.set(parentPath, map);
      if (folderNode) {
        // Store later during materialization
      }
    }
    return map;
  };

  const folderRefs = new Map<string, FileTreeNode>();

  for (const entry of entries) {
    const norm = normalizePathSlashes(entry.relPath);
    const parts = norm.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    if (entry.isCollapsedIgnoredDir) {
      let currentMap = rootChildren;
      let prefix = '';
      for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        prefix = prefix ? `${prefix}/${seg}` : seg;
        const folder = ensureFolder(currentMap, seg, prefix);
        folderRefs.set(prefix, folder);
        if (i === parts.length - 1) {
          const check = classifyDirName(seg);
          folder.isCollapsedIgnoredDir = true;
          folder.isIgnoredByDefault = true;
          folder.isAutoLockedIgnore = entry.isAutoLockedIgnore ?? check.isAutoLockedIgnore;
          folder.ignoreReason = entry.ignoreReason ?? check.reason;
          folder.size += entry.size;
          folder.fileCount += entry.collapsedFileCount ?? 0;
        } else {
          currentMap = getChildMap(prefix, folder);
        }
      }
      continue;
    }

    let currentMap = rootChildren;
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      prefix = prefix ? `${prefix}/${seg}` : seg;
      const folder = ensureFolder(currentMap, seg, prefix);
      folderRefs.set(prefix, folder);
      currentMap = getChildMap(prefix, folder);
    }

    const fileName = parts[parts.length - 1];
    const isRequired = entry.isRequired ?? isRequiredGraphifyPath(norm);
    currentMap.set(fileName, {
      id: norm,
      name: fileName,
      path: norm,
      kind: 'file',
      size: entry.size,
      fileCount: 1,
      isIgnoredByDefault: !isRequired && entry.isIgnoredByDefault,
      isAutoLockedIgnore: !isRequired && Boolean(entry.isAutoLockedIgnore),
      ignoreReason: entry.ignoreReason,
      isRequired,
      isCollapsedIgnoredDir: false,
      children: [],
    });
  }

  // Materialize children arrays & roll up size / fileCount bottom-up
  const materialize = (node: FileTreeNode): void => {
    if (node.kind === 'file' || node.isCollapsedIgnoredDir) return;
    const map = childMaps.get(node.path);
    if (!map) return;
    node.children = Array.from(map.values());
    let totalSize = 0;
    let totalFiles = 0;
    for (const child of node.children) {
      materialize(child);
      totalSize += child.size;
      totalFiles += child.fileCount;
    }
    node.size = totalSize;
    node.fileCount = totalFiles;
  };

  const roots = Array.from(rootChildren.values());
  for (const r of roots) {
    materialize(r);
  }

  return sortTreeNodes(roots);
}

/**
 * Returns default excluded leaf paths (non-required recommended excludes such as
 * lockfiles and extra heavy dirs like Pods / .gradle / bin / obj / tmp).
 * Auto-locked IGNORED_DIRS are always treated as excluded.
 */
export function getDefaultExcludedPaths(tree: FileTreeNode[]): Set<string> {
  const excluded = new Set<string>();
  const walk = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.isRequired) continue;
      if (node.kind === 'file' || node.isCollapsedIgnoredDir) {
        if (node.isIgnoredByDefault) {
          excluded.add(node.path);
        }
        continue;
      }
      if (node.isIgnoredByDefault && node.isAutoLockedIgnore) {
        excluded.add(node.path);
        continue;
      }
      walk(node.children);
    }
  };
  walk(tree);
  return excluded;
}

/**
 * Collects all user-toggleable leaf paths under a tree node.
 * Skips required Graphify files and auto-locked IGNORED_DIRS.
 */
export function collectToggleableLeafPaths(node: FileTreeNode): string[] {
  if (node.isRequired || node.isAutoLockedIgnore) return [];
  if (node.kind === 'file' || node.isCollapsedIgnoredDir) {
    return [node.path];
  }
  const out: string[] = [];
  for (const child of node.children) {
    out.push(...collectToggleableLeafPaths(child));
  }
  return out;
}

export function getNodeCheckState(
  node: FileTreeNode,
  excludedPaths: Set<string>
): NodeCheckState {
  if (node.isRequired) return 'checked';
  if (node.isAutoLockedIgnore) return 'unchecked';
  const leaves = collectToggleableLeafPaths(node);
  if (leaves.length === 0) {
    // Folder containing only required files or only auto-locked ignored dirs
    const hasRequiredDescendant = hasDescendantMatching(node, (n) => n.isRequired);
    return hasRequiredDescendant ? 'checked' : 'unchecked';
  }
  let excludedCount = 0;
  for (const p of leaves) {
    if (excludedPaths.has(p)) excludedCount += 1;
  }
  if (excludedCount === 0) return 'checked';
  if (excludedCount === leaves.length) return 'unchecked';
  return 'indeterminate';
}

function hasDescendantMatching(
  node: FileTreeNode,
  predicate: (n: FileTreeNode) => boolean
): boolean {
  if (predicate(node)) return true;
  for (const child of node.children) {
    if (hasDescendantMatching(child, predicate)) return true;
  }
  return false;
}

export function toggleTreeNodeSelection(
  node: FileTreeNode,
  currentExcluded: Set<string>
): Set<string> {
  const next = new Set(currentExcluded);
  const leaves = collectToggleableLeafPaths(node);
  if (leaves.length === 0) return next;

  const state = getNodeCheckState(node, currentExcluded);
  // If fully checked -> uncheck all; if unchecked or indeterminate -> check all
  if (state === 'checked') {
    for (const p of leaves) next.add(p);
  } else {
    for (const p of leaves) next.delete(p);
  }
  return next;
}

export function setAllToggleableSelection(
  tree: FileTreeNode[],
  includeAll: boolean
): Set<string> {
  const next = new Set<string>();
  const walk = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.isAutoLockedIgnore) {
        if (node.kind === 'file' || node.isCollapsedIgnoredDir) {
          next.add(node.path);
        }
        continue;
      }
      if (!includeAll) {
        const leaves = collectToggleableLeafPaths(node);
        for (const p of leaves) next.add(p);
      }
    }
  };
  walk(tree);
  return next;
}

export function detectIgnoredFoldersPresent(tree: FileTreeNode[]): string[] {
  const found = new Set<string>();
  const walk = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'folder' && node.isIgnoredByDefault) {
        found.add(node.name);
        continue;
      }
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(tree);
  return Array.from(found).sort((a, b) => a.localeCompare(b, 'en'));
}

export function filterTreeByQuery(nodes: FileTreeNode[], query: string): FileTreeNode[] {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;

  const result: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) {
      result.push(node);
      continue;
    }
    if (node.children.length > 0) {
      const filteredChildren = filterTreeByQuery(node.children, q);
      if (filteredChildren.length > 0) {
        result.push({
          ...node,
          children: filteredChildren,
        });
      }
    }
  }
  return result;
}

export interface TreeSelectionStats {
  totalSelectableFiles: number;
  includedFiles: number;
  excludedSelectableFiles: number;
  includedBytes: number;
  excludedBytes: number;
  autoIgnoredDirs: number;
  autoIgnoredFiles: number;
}

export function computeTreeSelectionStats(
  tree: FileTreeNode[],
  excludedPaths: Set<string>
): TreeSelectionStats {
  let totalSelectableFiles = 0;
  let includedFiles = 0;
  let excludedSelectableFiles = 0;
  let includedBytes = 0;
  let excludedBytes = 0;
  let autoIgnoredDirs = 0;
  let autoIgnoredFiles = 0;

  const walk = (nodes: FileTreeNode[]) => {
    for (const node of nodes) {
      if (node.isAutoLockedIgnore) {
        if (node.kind === 'folder') {
          autoIgnoredDirs += 1;
          autoIgnoredFiles += node.fileCount;
        } else {
          autoIgnoredFiles += 1;
        }
        excludedBytes += node.size;
        continue;
      }
      if (node.kind === 'file') {
        if (node.isRequired) {
          includedFiles += 1;
          includedBytes += node.size;
          continue;
        }
        totalSelectableFiles += 1;
        if (excludedPaths.has(node.path)) {
          excludedSelectableFiles += 1;
          excludedBytes += node.size;
        } else {
          includedFiles += 1;
          includedBytes += node.size;
        }
        continue;
      }
      if (node.children.length > 0) {
        walk(node.children);
      }
    }
  };

  walk(tree);

  return {
    totalSelectableFiles,
    includedFiles,
    excludedSelectableFiles,
    includedBytes,
    excludedBytes,
    autoIgnoredDirs,
    autoIgnoredFiles,
  };
}

export function isPathExcludedBySelection(
  rawPath: string,
  excludedPaths: Set<string>
): boolean {
  if (!rawPath) return true;
  if (shouldIgnorePath(rawPath)) return true;
  const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '');
  if (excludedPaths.has(norm)) return true;

  // Check if any parent directory was explicitly excluded
  const parts = norm.split('/').filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    const parentPath = parts.slice(0, i).join('/');
    if (excludedPaths.has(parentPath)) return true;
  }

  return false;
}

/**
 * Removes nodes and dangling edges whose `source_file` matches a user-excluded path,
 * so excluded files/folders never leak into the AI project digest or feature graphs.
 */
export function filterGraphByExcludedPaths(
  graph: ParsedGraph,
  excludedPaths: Set<string>
): ParsedGraph {
  if (excludedPaths.size === 0) return graph;

  const keptNodes = graph.nodes.filter((node) => {
    if (!node.source_file) return true;
    const normSource = normalizePathSlashes(node.source_file).replace(/^\.\//, '');
    if (isPathExcludedBySelection(normSource, excludedPaths)) {
      return false;
    }
    // Also handle cases where Graphify omits or adds a leading prefix
    for (const ex of excludedPaths) {
      if (normSource.endsWith(`/${ex}`) || ex.endsWith(`/${normSource}`)) {
        return false;
      }
    }
    return true;
  });

  const validIds = new Set(keptNodes.map((n) => n.id));
  const keptEdges = graph.edges.filter((edge) => validIds.has(edge.from) && validIds.has(edge.to));

  return {
    ...graph,
    nodes: keptNodes,
    edges: keptEdges,
  };
}
