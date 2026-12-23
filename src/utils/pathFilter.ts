export const IGNORED_DIRS = new Set([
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
  '.pnpm-store',
  '.yarn',
]);

const IGNORED_DIRS_LOWER = new Set(Array.from(IGNORED_DIRS, (d) => d.toLowerCase()));

const IGNORED_LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  'composer.lock',
  'poetry.lock',
  'pipfile.lock',
  'cargo.lock',
  'gemfile.lock',
  'go.sum',
]);

const LOW_PRIORITY_NOISE_DIR_RE =
  /(?:^|\/)(?:__tests__|__mocks__|__snapshots__|tests?|specs?|fixtures?|mocks?|seeds?|migrations?|locales?|i18n|translations?|storybook-static|docs?)\//i;

const LOW_PRIORITY_NOISE_FILE_RE =
  /(?:\.(?:test|spec|stories|story|mock|fixture|min|map|d|generated|gen|pb|g)\.[^/]+$|\.(?:snap|lock)$|_test\.go$)/i;

export function normalizePathSlashes(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function isIgnoredDirName(dirName: string): boolean {
  if (!dirName) return false;
  return IGNORED_DIRS_LOWER.has(dirName.toLowerCase());
}

export function hasIgnoredDirSegment(rawPath: string): boolean {
  if (!rawPath) return false;
  const parts = normalizePathSlashes(rawPath).split('/').filter(Boolean);
  for (const part of parts) {
    if (IGNORED_DIRS_LOWER.has(part.toLowerCase())) return true;
  }
  return false;
}

export function shouldIgnorePath(relativePath: string): boolean {
  if (!relativePath) return true;
  if (hasIgnoredDirSegment(relativePath)) return true;
  const parts = normalizePathSlashes(relativePath).split('/').filter(Boolean);
  const fileName = (parts[parts.length - 1] ?? '').toLowerCase();
  return IGNORED_LOCKFILES.has(fileName);
}

/**
 * Flags test, mock, fixture, migration, i18n, and generated files so large-project
 * digests and lazy file indexes prioritize real application logic first without
 * hiding these files from the user's file tree.
 */
export function isLowPriorityNoiseFile(rawPath: string): boolean {
  if (!rawPath) return false;
  const norm = normalizePathSlashes(rawPath).replace(/^\.\//, '');
  return LOW_PRIORITY_NOISE_DIR_RE.test(norm) || LOW_PRIORITY_NOISE_FILE_RE.test(norm);
}
