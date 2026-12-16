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

const IGNORED_LOCKFILES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
]);

export function normalizePathSlashes(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

export function hasIgnoredDirSegment(rawPath: string): boolean {
  if (!rawPath) return false;
  const parts = normalizePathSlashes(rawPath).split('/').filter(Boolean);
  for (const part of parts) {
    if (IGNORED_DIRS.has(part)) return true;
  }
  return false;
}

export function shouldIgnorePath(relativePath: string): boolean {
  if (!relativePath) return true;
  if (hasIgnoredDirSegment(relativePath)) return true;
  const parts = normalizePathSlashes(relativePath).split('/').filter(Boolean);
  const fileName = parts[parts.length - 1] ?? '';
  return IGNORED_LOCKFILES.has(fileName);
}
