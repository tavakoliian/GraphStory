import type { GraphNode, LoadedProjectBundle, ProjectFeature } from '../types/graphify';
import { parseGraphifyFiles } from './graphifyParser';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  '.turbo',
  '.cache',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'vendor',
  '.idea',
  '.vscode',
]);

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

function shouldIgnorePath(relativePath: string): boolean {
  const parts = relativePath.split('/').filter(Boolean);
  for (let i = 0; i < parts.length - 1; i++) {
    if (IGNORED_DIRS.has(parts[i])) return true;
  }
  const fileName = parts[parts.length - 1] ?? '';
  if (
    fileName === 'package-lock.json' ||
    fileName === 'pnpm-lock.yaml' ||
    fileName === 'yarn.lock' ||
    fileName === 'bun.lockb'
  ) {
    return true;
  }
  return false;
}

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
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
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

export async function loadProjectFromFileList(fileList: FileList | File[]): Promise<LoadedProjectBundle> {
  const rawList = Array.from(fileList).map((file) => ({
    path: file.webkitRelativePath || file.name,
    file,
  }));

  return buildBundleFromEntries(rawList);
}

async function traverseDropEntry(
  entry: FileSystemEntry,
  prefix: string,
  out: Array<{ path: string; file: File }>
): Promise<void> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) =>
      fileEntry.file(resolve, reject)
    );
    const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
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
  dataTransfer: DataTransfer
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
    return loadProjectFromFileList(dataTransfer.files);
  }

  return buildBundleFromEntries(collected);
}

async function buildBundleFromEntries(
  rawEntries: Array<{ path: string; file: File }>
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

  await Promise.all(
    codeCandidates.map(async (entry) => {
      try {
        const text = await entry.file.text();
        sourceFiles.set(entry.relPath, text);
      } catch {
        // Skip unreadable files quietly
      }
    })
  );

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

export async function loadSamplePreviewBundle(): Promise<LoadedProjectBundle> {
  const [htmlRes, mdRes] = await Promise.all([
    fetch('/assets/aistudio/graph_09132db0.html'),
    fetch('/assets/aistudio/GRAPH_REPORT_7f77b3e2.md'),
  ]);

  if (!htmlRes.ok || !mdRes.ok) {
    throw new Error('امکان بارگذاری فایل‌های نمونه وجود ندارد.');
  }

  const [graphHtmlText, graphReportText] = await Promise.all([
    htmlRes.text(),
    mdRes.text(),
  ]);

  const graph = parseGraphifyFiles(graphHtmlText, graphReportText);

  return {
    projectFolderName: graph.report.projectName || 'cohort-004-project',
    hasGraphHtml: true,
    hasGraphReport: true,
    hasSourceCode: false,
    isSamplePreview: true,
    graph,
    sourceFiles: new Map(),
    totalIndexedFiles: 0,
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
  sourceFiles: Map<string, string>
): Record<string, string> {
  const candidateFiles = new Set<string>();

  if (feature.entryFile) candidateFiles.add(feature.entryFile);
  for (const f of feature.involvedFiles) candidateFiles.add(f);
  for (const node of subgraphNodes) {
    if (node.source_file && !node.source_file.endsWith('package.json')) {
      candidateFiles.add(node.source_file);
    }
  }

  const result: Record<string, string> = {};
  let totalChars = 0;
  const MAX_TOTAL_CHARS = 58_000;

  for (const fileCandidate of candidateFiles) {
    if (Object.keys(result).length >= 10 || totalChars >= MAX_TOTAL_CHARS) break;
    const resolved = resolveSourceFileContent(fileCandidate, sourceFiles);
    if (!resolved) continue;

    // Limit very long files to first 260 lines cleanly
    const lines = resolved.content.split(/\r?\n/).slice(0, 260);
    const numbered = lines
      .map((line, idx) => `${idx + 1}: ${line}`)
      .join('\n');

    if (totalChars + numbered.length <= MAX_TOTAL_CHARS) {
      result[resolved.path] = numbered;
      totalChars += numbered.length;
    } else if (Object.keys(result).length === 0) {
      const sliced = numbered.slice(0, MAX_TOTAL_CHARS);
      result[resolved.path] = sliced;
      break;
    }
  }

  return result;
}
