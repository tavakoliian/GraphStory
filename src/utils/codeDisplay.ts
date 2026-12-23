import type { WalkthroughStep } from '../types/graphify';
import { normalizePathSlashes } from './pathFilter';

export interface ResolvedStepCodeDisplay {
  startLine: number;
  endLine: number;
  lines: string[];
  usedRealFile: boolean;
}

function findMatchingSourceContent(
  filePath: string,
  sourceFiles?: Map<string, string>
): string | null {
  if (!filePath || !sourceFiles || sourceFiles.size === 0) return null;
  const norm = normalizePathSlashes(filePath).replace(/^\.\//, '');
  const exact = sourceFiles.get(norm);
  if (exact !== undefined) return exact;

  const lowerNorm = norm.toLowerCase();
  const baseName = norm.split('/').pop()?.toLowerCase() ?? '';
  let suffixMatch: string | null = null;
  let baseMatch: string | null = null;

  for (const [key, content] of sourceFiles.entries()) {
    const kNorm = normalizePathSlashes(key).replace(/^\.\//, '');
    const kLower = kNorm.toLowerCase();
    if (kLower === lowerNorm) return content;
    if (kLower.endsWith(`/${lowerNorm}`) || lowerNorm.endsWith(`/${kLower}`)) {
      if (suffixMatch === null) suffixMatch = content;
    }
    if (baseName && kLower.split('/').pop() === baseName && baseMatch === null) {
      baseMatch = content;
    }
  }

  return suffixMatch ?? baseMatch;
}

function stripLeadingLinePrefix(line: string, lineNumber: number): string {
  const re = new RegExp(`^\\s*${lineNumber}\\s*[:|]\\s?`);
  return re.test(line) ? line.replace(re, '') : line;
}

function unescapeLiteralNewlines(raw: string): string {
  if (!raw.includes('\\n') && !raw.includes('\\r')) return raw;
  if (raw.includes('\n')) return raw;
  return raw.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
}

function expandFlattenedSingleLineSnippet(
  singleLine: string,
  startLine: number,
  endLine: number,
  lineExplanations: WalkthroughStep['lineExplanations']
): ResolvedStepCodeDisplay {
  // Prefer the real individual codeLine entries if they align cleanly
  const validExps = lineExplanations
    .filter((le) => Number.isFinite(le.lineNumber) && le.codeLine && le.codeLine.trim().length > 0)
    .sort((a, b) => a.lineNumber - b.lineNumber);

  if (validExps.length >= 2) {
    const minExp = Math.min(startLine, validExps[0].lineNumber);
    const maxExp = Math.max(endLine, validExps[validExps.length - 1].lineNumber);
    const span = maxExp - minExp + 1;
    if (span >= validExps.length && span <= 40) {
      const expByLine = new Map(validExps.map((le) => [le.lineNumber, le.codeLine]));
      const lines: string[] = [];
      for (let ln = minExp; ln <= maxExp; ln++) {
        const expLine = expByLine.get(ln);
        if (expLine !== undefined) {
          lines.push(expLine);
        } else if (ln === minExp) {
          const firstIdx = singleLine.indexOf(validExps[0].codeLine.trim().slice(0, 18));
          lines.push(firstIdx > 0 ? singleLine.slice(0, firstIdx).trim() : singleLine.trim());
        } else {
          lines.push('');
        }
      }
      return {
        startLine: minExp,
        endLine: maxExp,
        lines,
        usedRealFile: false,
      };
    }
  }

  // Generic safe fallback: break flattened statements on `{ `, `; `, ` }` outside quotes
  const expanded: string[] = [];
  let current = '';
  let indent = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let escaped = false;

  const pushCurrent = () => {
    const trimmed = current.trim();
    if (trimmed) {
      expanded.push(`${'  '.repeat(Math.max(0, indent))}${trimmed}`);
    }
    current = '';
  };

  for (let i = 0; i < singleLine.length; i++) {
    const ch = singleLine[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inBacktick)) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble && !inBacktick) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inBacktick) inDouble = !inDouble;
    else if (ch === '`' && !inSingle && !inDouble) inBacktick = !inBacktick;

    const inString = inSingle || inDouble || inBacktick;
    if (!inString && ch === ';') {
      current += ch;
      pushCurrent();
      continue;
    }
    if (!inString && ch === '{') {
      current += ch;
      pushCurrent();
      indent = Math.min(6, indent + 1);
      continue;
    }
    if (!inString && ch === '}') {
      pushCurrent();
      indent = Math.max(0, indent - 1);
      current += ch;
      const nextNonSpace = singleLine.slice(i + 1).trimStart()[0];
      if (!nextNonSpace || nextNonSpace === '}' || nextNonSpace === ';') {
        continue;
      }
      pushCurrent();
      continue;
    }
    current += ch;
  }
  pushCurrent();

  const finalLines = expanded.length > 0 ? expanded : [singleLine];
  return {
    startLine,
    endLine: startLine + finalLines.length - 1,
    lines: finalLines,
    usedRealFile: false,
  };
}

/**
 * Resolves a clean multi-line code block for a walkthrough step.
 * Always prefers slicing the exact real source file lines when available so
 * line-by-line highlights align accurately even if the AI flattened codeSnippet onto 1 line.
 */
export function resolveStepCodeDisplay(
  step: WalkthroughStep,
  sourceFiles?: Map<string, string>
): ResolvedStepCodeDisplay {
  const safeStart = Math.max(1, Math.floor(step.startLine || 1));
  const safeEnd = Math.max(safeStart, Math.floor(step.endLine || safeStart));

  const expLines = (step.lineExplanations ?? [])
    .map((le) => le.lineNumber)
    .filter((n) => Number.isFinite(n) && n >= 1);
  const desiredStart = expLines.length > 0 ? Math.min(safeStart, ...expLines) : safeStart;
  const desiredEnd = expLines.length > 0 ? Math.max(safeEnd, ...expLines) : safeEnd;

  const realFileContent = findMatchingSourceContent(step.filePath, sourceFiles);
  if (realFileContent !== null) {
    const fileLines = realFileContent.split(/\r?\n/);
    if (fileLines.length > 0) {
      const clampedStart = Math.max(1, Math.min(desiredStart, fileLines.length));
      // Cap accidental huge spans to 45 lines to keep the code pane crisp and scannable
      const clampedEnd = Math.min(
        fileLines.length,
        Math.max(clampedStart, Math.min(desiredEnd, clampedStart + 44))
      );
      const sliced = fileLines.slice(clampedStart - 1, clampedEnd);
      if (sliced.length > 0) {
        return {
          startLine: clampedStart,
          endLine: clampedEnd,
          lines: sliced,
          usedRealFile: true,
        };
      }
    }
  }

  const rawSnippet = unescapeLiteralNewlines(step.codeSnippet ?? '');
  const splitLines = rawSnippet
    .split(/\r?\n/)
    .map((line, idx) => stripLeadingLinePrefix(line, safeStart + idx));

  // If the AI returned only 1 flattened line while claiming multiple lines or explanations, expand cleanly
  const isFlattenedSingleLine =
    splitLines.length <= 1 &&
    (rawSnippet.length > 90 || step.lineExplanations.length >= 2 || safeEnd > safeStart);

  if (isFlattenedSingleLine && splitLines[0]?.trim()) {
    return expandFlattenedSingleLineSnippet(
      splitLines[0],
      safeStart,
      safeEnd,
      step.lineExplanations ?? []
    );
  }

  // If multi-line snippet already exists, expand empty padding ONLY if safe and small
  return {
    startLine: safeStart,
    endLine: safeStart + Math.max(0, splitLines.length - 1),
    lines: splitLines.length > 0 ? splitLines : [''],
    usedRealFile: false,
  };
}
