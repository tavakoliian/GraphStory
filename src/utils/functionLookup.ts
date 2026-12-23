import type { GraphEdge, GraphNode, ProjectFeature, WalkthroughStep } from '../types/graphify';

const MAX_FILE_SIZE_BYTES = 512 * 1024;

export interface CalleeTarget {
  id: string;
  /** Clean identifier used for matching function definitions (e.g. `create`). */
  name: string;
  /** Human-readable display label (e.g. `create()` or `s.create()`). */
  displayName: string;
  sourceFile?: string;
  nodeId?: string;
  callLine?: number;
  source: 'graph' | 'code';
  alreadyOnStack?: boolean;
}

export interface ExtractedFunctionBody {
  symbolName: string;
  filePath: string;
  startLine: number;
  endLine: number;
  lines: string[];
  codeWithLineNumbers: string;
  truncated: boolean;
  totalLines: number;
}

const NOISE_IDENTIFIERS = new Set([
  // Control flow & keywords
  'if', 'else', 'for', 'while', 'switch', 'case', 'return', 'defer', 'go', 'select',
  'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof', 'await', 'async',
  'yield', 'import', 'from', 'export', 'default', 'function', 'class', 'struct',
  'interface', 'type', 'const', 'let', 'var', 'func', 'def', 'fn', 'pub', 'impl',
  'enum', 'match', 'with', 'elif', 'except', 'lambda', 'super', 'this', 'self',
  'range', 'nil', 'null', 'true', 'false', 'undefined', 'void', 'break', 'continue',
  // Common Go / JS / TS / Python builtins & logging noise
  'len', 'cap', 'make', 'append', 'copy', 'delete', 'close', 'panic', 'recover',
  'print', 'println', 'printf', 'sprintf', 'fprintf', 'errorf', 'string', 'int',
  'int64', 'uint', 'float64', 'bool', 'byte', 'rune', 'error', 'any',
  'log', 'warn', 'info', 'debug', 'trace', 'fatal', 'panicf', 'infof', 'warnf', 'debugf',
  'console', 'json', 'math', 'date', 'array', 'object', 'map', 'set', 'promise',
  'number', 'boolean', 'symbol', 'bigint', 'regexp', 'buffer', 'process',
  'parse', 'stringify', 'tostring', 'valueof', 'includes', 'indexof', 'slice',
  'splice', 'push', 'pop', 'shift', 'unshift', 'filter', 'reduce', 'foreach',
  'some', 'every', 'find', 'findindex', 'keys', 'values', 'entries', 'assign',
  'trim', 'trimstart', 'trimend', 'split', 'join', 'replace', 'replaceall',
  'tolowercase', 'touppercase', 'startswith', 'endswith', 'padstart', 'padend',
  'settimeout', 'setinterval', 'cleartimeout', 'clearinterval', 'fetch',
  'str', 'list', 'dict', 'tuple', 'range', 'enumerate', 'zip', 'sum', 'min', 'max',
  'abs', 'sorted', 'reversed', 'isinstance', 'hasattr', 'getattr', 'setattr',
  'format', 'encode', 'decode', 'strip', 'lower', 'upper', 'append', 'extend',
  'background', 'todo', 'withcancel', 'withtimeout', 'withdeadline', 'withvalue',
  'as', 'is', 'unwrap', 'wrap', 'wrapf', 'cause', 'newerror',
  'usestate', 'useeffect', 'usememo', 'usecallback', 'useref', 'usecontext',
  'get', 'has', 'put', 'post', 'head', 'options',
]);

const GENERIC_SHORT_METHODS = new Set([
  'run', 'init', 'open', 'read', 'write', 'send', 'call', 'load', 'save',
  'add', 'set', 'get', 'del', 'pop', 'end', 'do', 'ok', 'err', 'id',
]);

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

function getDirname(p: string): string {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

function getBasename(p: string): string {
  const norm = normalizePath(p);
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? norm : norm.slice(idx + 1);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips Graphify decorators such as trailing `()`, Go pointer receivers `(*Service).create`,
 * package prefixes `pkg/compose.Create`, or JS/TS method dots `this.create`.
 */
export function cleanSymbolName(raw: string | undefined | null): string {
  if (!raw) return '';
  let text = raw.trim();
  // Strip trailing parentheses and any parameter list
  text = text.replace(/\([^)]*\)\s*$/, '').replace(/\(\s*$/, '').trim();
  // Strip leading Go receiver syntax e.g. `(*composeService).create` or `(s *Service) create`
  text = text.replace(/^\([^)]*\)\.?\s*/, '');
  // Strip path prefix e.g. `pkg/compose.create` -> `create`
  if (text.includes('/')) {
    const afterSlash = text.slice(text.lastIndexOf('/') + 1);
    text = afterSlash;
  }
  // Take final dot segment e.g. `s.create` or `compose.Service.Create` -> `Create`
  if (text.includes('.')) {
    const parts = text.split('.').filter(Boolean);
    if (parts.length > 0) text = parts[parts.length - 1];
  }
  // Remove stray punctuation / generics
  text = text.replace(/<[^>]*>/g, '').replace(/[^A-Za-z0-9_$]/g, '');
  return text;
}

function isUsefulCalleeName(name: string, currentSymbolClean: string): boolean {
  if (!name || name.length < 3) return false;
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) return false;
  const lower = name.toLowerCase();
  if (NOISE_IDENTIFIERS.has(lower)) return false;
  if (currentSymbolClean && lower === currentSymbolClean.toLowerCase()) return false;
  return true;
}

/**
 * Extracts real, clickable inner function calls for a walkthrough step.
 * Prioritizes Graphify outgoing edges (exact symbol -> target file mapping),
 * then augments with direct function calls visible in the step's code lines.
 */
export function extractCalleesFromStep(params: {
  step: WalkthroughStep;
  subgraphNodes: GraphNode[];
  subgraphEdges: GraphEdge[];
  displayedLines?: string[];
  displayStartLine?: number;
  stackKeys?: Set<string>;
  maxResults?: number;
}): CalleeTarget[] {
  const {
    step,
    subgraphNodes,
    subgraphEdges,
    displayedLines = [],
    displayStartLine,
    stackKeys = new Set<string>(),
    maxResults = 8,
  } = params;

  const baseStartLine = displayStartLine ?? step.startLine ?? 1;
  const currentClean = cleanSymbolName(step.symbolName);
  const nodeMap = new Map(subgraphNodes.map((n) => [n.id, n]));
  const results: CalleeTarget[] = [];
  const seenNames = new Set<string>();

  const isOnStack = (name: string, filePath?: string) => {
    const lowerName = name.toLowerCase();
    if (stackKeys.has(lowerName)) return true;
    if (filePath) {
      const norm = normalizePath(filePath).toLowerCase();
      if (stackKeys.has(`${norm}::${lowerName}`)) return true;
    }
    return false;
  };

  const pushTarget = (target: CalleeTarget) => {
    const key = target.name.toLowerCase();
    if (seenNames.has(key)) return;
    seenNames.add(key);
    results.push({
      ...target,
      alreadyOnStack: isOnStack(target.name, target.sourceFile),
    });
  };

  // 1. High-confidence Graphify outgoing edges from this step's node
  for (const edge of subgraphEdges) {
    if (edge.from !== step.nodeId || edge.label === 'contains') continue;
    const toNode = nodeMap.get(edge.to);
    if (!toNode || toNode.id === step.nodeId) continue;
    const clean = cleanSymbolName(toNode.label);
    if (!isUsefulCalleeName(clean, currentClean)) continue;
    // Skip file/package nodes (labels ending with extensions)
    if (/\.(?:go|ts|tsx|js|jsx|py|rs|java|md|json|yaml|yml)$/i.test(toNode.label ?? '')) continue;
    pushTarget({
      id: `graph:${toNode.id}`,
      name: clean,
      displayName: `${clean}()`,
      sourceFile: toNode.source_file ? normalizePath(toNode.source_file) : undefined,
      nodeId: toNode.id,
      source: 'graph',
    });
    if (results.length >= maxResults) return results;
  }

  // 2. Direct calls visible inside the real displayed code lines
  const linesToScan =
    displayedLines.length > 0
      ? displayedLines
      : (step.codeSnippet ?? '').split(/\r?\n/);

  const callRegex = /(?:([A-Za-z_][A-Za-z0-9_]*)\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  const DECL_LINE_RE =
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:func\b|function\b|def\b|fn\b|class\b|interface\b|type\b)/;

  // Map subgraph nodes by lowercase clean name so code calls inherit real target files when known
  const graphNodesByName = new Map<string, GraphNode>();
  for (const n of subgraphNodes) {
    const clean = cleanSymbolName(n.label);
    if (clean && n.source_file && !graphNodesByName.has(clean.toLowerCase())) {
      graphNodesByName.set(clean.toLowerCase(), n);
    }
  }

  for (let i = 0; i < linesToScan.length; i++) {
    const rawLine = linesToScan[i];
    if (!rawLine) continue;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      continue;
    }
    // Skip the function signature line itself
    if (DECL_LINE_RE.test(rawLine)) continue;

    // Strip string literals and inline comments before matching calls
    const codeOnly = rawLine
      .replace(/\/\/.*$/, '')
      .replace(/#.*$/, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/`(?:\\.|[^`\\])*`/g, '``');

    let match: RegExpExecArray | null;
    callRegex.lastIndex = 0;
    while ((match = callRegex.exec(codeOnly)) !== null) {
      const qualifier = match[1];
      const callee = match[2];
      // Skip common stdlib package calls like fmt.Errorf, json.Marshal, os.Open, time.Now
      if (
        qualifier &&
        /^(?:fmt|os|io|log|logs|logrus|zap|time|math|json|yaml|http|net|url|path|filepath|strings|bytes|strconv|errors|context|sync|atomic|reflect|regexp|sort|slices|maps|console|JSON|Math|Object|Array|String|Number|Promise|Date|re|sys|typing|asyncio|logging|datetime)$/i.test(
          qualifier
        )
      ) {
        continue;
      }
      if (!isUsefulCalleeName(callee, currentClean)) continue;
      if (GENERIC_SHORT_METHODS.has(callee.toLowerCase()) && !qualifier && !graphNodesByName.has(callee.toLowerCase())) {
        continue;
      }
      const linkedNode = graphNodesByName.get(callee.toLowerCase());
      pushTarget({
        id: linkedNode ? `graph:${linkedNode.id}` : `code:${i}:${callee}`,
        name: callee,
        displayName: qualifier ? `${qualifier}.${callee}()` : `${callee}()`,
        sourceFile: linkedNode?.source_file ? normalizePath(linkedNode.source_file) : undefined,
        nodeId: linkedNode?.id,
        callLine: baseStartLine + i,
        source: linkedNode ? 'graph' : 'code',
      });
      if (results.length >= maxResults) return results;
    }
  }

  return results;
}

/**
 * Maps each displayed 1-based line number to the callable functions/methods invoked on that line.
 * Enriches calls with exact Graphify target metadata when available so inline red-arrow controls
 * jump straight to the right file and symbol definition.
 */
export function extractLineCalleesMap(params: {
  step: WalkthroughStep;
  subgraphNodes: GraphNode[];
  subgraphEdges: GraphEdge[];
  displayedLines: string[];
  displayStartLine: number;
  stackKeys?: Set<string>;
  maxPerLine?: number;
}): Map<number, CalleeTarget[]> {
  const {
    step,
    subgraphNodes,
    subgraphEdges,
    displayedLines,
    displayStartLine,
    stackKeys = new Set<string>(),
    maxPerLine = 4,
  } = params;

  const lineMap = new Map<number, CalleeTarget[]>();
  if (displayedLines.length === 0) return lineMap;

  const currentClean = cleanSymbolName(step.symbolName);
  const nodeMap = new Map(subgraphNodes.map((n) => [n.id, n]));
  const graphTargetsByName = new Map<string, GraphNode>();

  // Prioritize direct outgoing Graphify edges from this step's node
  for (const edge of subgraphEdges) {
    if (edge.from !== step.nodeId || edge.label === 'contains') continue;
    const toNode = nodeMap.get(edge.to);
    if (!toNode || toNode.id === step.nodeId) continue;
    const clean = cleanSymbolName(toNode.label);
    if (!clean || /\.(?:go|ts|tsx|js|jsx|py|rs|java|md|json|yaml|yml)$/i.test(toNode.label ?? '')) {
      continue;
    }
    graphTargetsByName.set(clean.toLowerCase(), toNode);
  }
  // Fall back to other subgraph nodes carrying explicit source files
  for (const n of subgraphNodes) {
    if (n.id === step.nodeId || !n.source_file) continue;
    const clean = cleanSymbolName(n.label);
    if (!clean || graphTargetsByName.has(clean.toLowerCase())) continue;
    if (/\.(?:go|ts|tsx|js|jsx|py|rs|java|md|json|yaml|yml)$/i.test(n.label ?? '')) continue;
    graphTargetsByName.set(clean.toLowerCase(), n);
  }

  const isOnStack = (name: string, filePath?: string) => {
    const lowerName = name.toLowerCase();
    if (stackKeys.has(lowerName)) return true;
    if (filePath) {
      const norm = normalizePath(filePath).toLowerCase();
      if (stackKeys.has(`${norm}::${lowerName}`)) return true;
    }
    return false;
  };

  const callRegex = /(?:([A-Za-z_][A-Za-z0-9_]*)\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
  const DECL_LINE_RE =
    /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:func\b|function\b|def\b|fn\b|class\b|interface\b|type\b)/;

  for (let i = 0; i < displayedLines.length; i++) {
    const rawLine = displayedLines[i];
    if (!rawLine) continue;
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      continue;
    }
    if (DECL_LINE_RE.test(rawLine)) continue;

    const codeOnly = rawLine
      .replace(/\/\/.*$/, '')
      .replace(/#.*$/, '')
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/`(?:\\.|[^`\\])*`/g, '``');

    const lineNum = displayStartLine + i;
    const targets: CalleeTarget[] = [];
    const seenOnLine = new Set<string>();
    let match: RegExpExecArray | null;
    callRegex.lastIndex = 0;

    while ((match = callRegex.exec(codeOnly)) !== null) {
      const qualifier = match[1];
      const callee = match[2];
      if (
        qualifier &&
        /^(?:fmt|os|io|log|logs|logrus|zap|time|math|json|yaml|http|net|url|path|filepath|strings|bytes|strconv|errors|context|sync|atomic|reflect|regexp|sort|slices|maps|console|JSON|Math|Object|Array|String|Number|Promise|Date|re|sys|typing|asyncio|logging|datetime)$/i.test(
          qualifier
        )
      ) {
        continue;
      }
      if (!isUsefulCalleeName(callee, currentClean)) continue;
      const lower = callee.toLowerCase();
      if (seenOnLine.has(lower)) continue;

      const linkedNode = graphTargetsByName.get(lower);
      if (GENERIC_SHORT_METHODS.has(lower) && !qualifier && !linkedNode) {
        continue;
      }
      seenOnLine.add(lower);

      const sourceFile = linkedNode?.source_file ? normalizePath(linkedNode.source_file) : undefined;
      targets.push({
        id: linkedNode ? `graph:${linkedNode.id}:${lineNum}` : `code:${lineNum}:${callee}`,
        name: callee,
        displayName: qualifier ? `${qualifier}.${callee}()` : `${callee}()`,
        sourceFile,
        nodeId: linkedNode?.id,
        callLine: lineNum,
        source: linkedNode ? 'graph' : 'code',
        alreadyOnStack: isOnStack(callee, sourceFile),
      });

      if (targets.length >= maxPerLine) break;
    }

    if (targets.length > 0) {
      lineMap.set(lineNum, targets);
    }
  }

  return lineMap;
}

function isPythonFile(filePath: string): boolean {
  return /\.py$/i.test(filePath);
}

function buildDeclarationRegexes(symbolName: string, filePath: string): RegExp[] {
  const esc = escapeRegExp(symbolName);
  if (isPythonFile(filePath)) {
    return [new RegExp(`^\\s*(?:async\\s+)?def\\s+${esc}\\s*\\(`)];
  }
  return [
    // Go: func Name(  or  func (s *Type) Name(
    new RegExp(`^\\s*func\\s+(?:\\([^)]*\\)\\s*)?${esc}\\s*(?:\\[[^\\]]*\\])?\\s*\\(`),
    // JS/TS: export/async function Name(
    new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${esc}\\s*(?:<[^>]*>)?\\s*\\(`),
    // JS/TS: const/let/var Name = (async) (...) =>  or  function
    new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${esc}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:function\\b|\\(|[A-Za-z0-9_$]+\\s*=>)`),
    // Rust: pub (crate) async fn Name(
    new RegExp(`^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?fn\\s+${esc}\\s*(?:<[^>]*>)?\\s*\\(`),
    // Class/object method: (public/private/protected/static/async/override) Name(...) {
    new RegExp(`^\\s*(?:(?:public|private|protected|static|async|override|readonly|virtual|final)\\s+)*${esc}\\s*(?:<[^>]*>)?\\s*\\([^;]*\\)\\s*(?::\\s*[^{;=]+)?\\{\\s*$`),
    // Multi-line signature start for Go/TS/Java/C# methods
    new RegExp(`^\\s*(?:(?:public|private|protected|static|async|override|virtual|final)\\s+)+${esc}\\s*(?:<[^>]*>)?\\s*\\(`),
  ];
}

function extractBalancedBraceBody(
  allLines: string[],
  startIdx: number,
  maxLines: number
): { endIdx: number; truncated: boolean } {
  let depth = 0;
  let sawOpenBrace = false;
  let inBlockComment = false;
  const hardLimit = Math.min(allLines.length, startIdx + maxLines);

  for (let i = startIdx; i < hardLimit; i++) {
    const line = allLines[i];
    let inSingle = false;
    let inDouble = false;
    let inBacktick = false;
    let escaped = false;

    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      const next = line[j + 1];

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          j++;
        }
        continue;
      }

      if (inSingle || inDouble || inBacktick) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (inSingle && ch === "'") {
          inSingle = false;
        } else if (inDouble && ch === '"') {
          inDouble = false;
        } else if (inBacktick && ch === '`') {
          inBacktick = false;
        }
        continue;
      }

      if (ch === '/' && next === '/') break;
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        j++;
        continue;
      }

      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inBacktick = true;
      else if (ch === '{') {
        depth++;
        sawOpenBrace = true;
      } else if (ch === '}') {
        depth--;
        if (sawOpenBrace && depth <= 0) {
          return { endIdx: i, truncated: false };
        }
      }
    }

    // If arrow function without braces (`const foo = (x) => x + 1;`)
    if (!sawOpenBrace && i > startIdx + 3) {
      return { endIdx: Math.min(allLines.length - 1, startIdx + 5), truncated: false };
    }
    if (!sawOpenBrace && line.includes('=>') && !line.trimEnd().endsWith('{') && line.trimEnd().endsWith(';')) {
      return { endIdx: i, truncated: false };
    }
  }

  return {
    endIdx: Math.max(startIdx, hardLimit - 1),
    truncated: sawOpenBrace && hardLimit < allLines.length,
  };
}

function extractPythonBody(
  allLines: string[],
  startIdx: number,
  maxLines: number
): { endIdx: number; truncated: boolean } {
  const baseIndent = allLines[startIdx].match(/^\s*/)?.[0].length ?? 0;
  const hardLimit = Math.min(allLines.length, startIdx + maxLines);
  let lastContentIdx = startIdx;
  let sawBody = false;

  for (let i = startIdx + 1; i < hardLimit; i++) {
    const line = allLines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= baseIndent && sawBody) {
      return { endIdx: lastContentIdx, truncated: false };
    }
    if (indent > baseIndent) {
      sawBody = true;
      lastContentIdx = i;
    } else if (!sawBody && trimmed.endsWith(':')) {
      lastContentIdx = i;
    } else {
      break;
    }
  }

  return {
    endIdx: Math.max(startIdx, lastContentIdx),
    truncated: hardLimit < allLines.length && sawBody,
  };
}

/**
 * Finds the exact definition of `symbolName` inside `content` and extracts its full balanced body
 * with 1-based line numbers (capped safely at `maxLines`).
 */
export function findFunctionDefinitionInText(
  content: string,
  symbolName: string,
  filePath: string,
  maxLines = 180
): ExtractedFunctionBody | null {
  const clean = cleanSymbolName(symbolName);
  if (!clean) return null;

  const allLines = content.split(/\r?\n/);
  const regexes = buildDeclarationRegexes(clean, filePath);

  let foundIdx = -1;
  for (let i = 0; i < allLines.length; i++) {
    const line = allLines[i];
    if (regexes.some((re) => re.test(line))) {
      // Avoid matching Go interface declarations (e.g., `Create(ctx ...) error` has no `func` or `{`)
      foundIdx = i;
      break;
    }
  }
  if (foundIdx === -1) return null;

  // Include a brief doc-comment immediately above the declaration (up to 4 lines)
  let headerIdx = foundIdx;
  for (let i = foundIdx - 1; i >= Math.max(0, foundIdx - 4); i--) {
    const trimmed = allLines[i].trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      headerIdx = i;
    } else {
      break;
    }
  }

  const { endIdx, truncated } = isPythonFile(filePath)
    ? extractPythonBody(allLines, foundIdx, maxLines)
    : extractBalancedBraceBody(allLines, foundIdx, maxLines);

  const lines = allLines.slice(headerIdx, endIdx + 1);
  const startLine = headerIdx + 1;
  const endLine = endIdx + 1;
  const formattedLines = lines.map((l, idx) => `${startLine + idx}: ${l}`);
  if (truncated) {
    formattedLines.push(`... (ادامه تابع برای خوانایی خلاصه شده است؛ بیش از ${maxLines} خط) ...`);
  }

  return {
    symbolName: clean,
    filePath: normalizePath(filePath),
    startLine,
    endLine,
    lines,
    codeWithLineNumbers: formattedLines.join('\n'),
    truncated,
    totalLines: endLine - startLine + 1,
  };
}

async function readCandidateText(
  filePath: string,
  sourceFiles: Map<string, string>,
  sourceFileHandles?: Map<string, File>
): Promise<{ path: string; content: string } | null> {
  const norm = normalizePath(filePath);
  const exact = sourceFiles.get(norm);
  if (exact !== undefined) return { path: norm, content: exact };

  const targetBase = getBasename(norm).toLowerCase();
  for (const [k, v] of sourceFiles.entries()) {
    const kn = normalizePath(k);
    if (kn === norm || kn.endsWith(`/${norm}`) || norm.endsWith(`/${kn}`)) {
      return { path: kn, content: v };
    }
  }

  if (sourceFileHandles && sourceFileHandles.size > 0) {
    let matchedKey: string | null = sourceFileHandles.has(norm) ? norm : null;
    if (!matchedKey) {
      for (const k of sourceFileHandles.keys()) {
        const kn = normalizePath(k);
        if (kn === norm || kn.endsWith(`/${norm}`) || norm.endsWith(`/${kn}`)) {
          matchedKey = k;
          break;
        }
        if (getBasename(kn).toLowerCase() === targetBase && !norm.includes('/')) {
          matchedKey = k;
          break;
        }
      }
    }
    if (matchedKey) {
      const handle = sourceFileHandles.get(matchedKey);
      if (handle && (typeof handle.size !== 'number' || (handle.size > 0 && handle.size <= MAX_FILE_SIZE_BYTES))) {
        try {
          const text = await handle.text();
          sourceFiles.set(normalizePath(matchedKey), text);
          return { path: normalizePath(matchedKey), content: text };
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Resolves the real full body of a clicked callee lazily without scanning massive repos.
 * Search priority:
 * 1. Exact Graphify target `sourceFile` (if known)
 * 2. Caller file itself
 * 3. Files in the same directory/package (critical for Go!)
 * 4. Feature `involvedFiles` & subgraph node files
 * 5. Other already-loaded `sourceFiles` (only for distinctive names >= 4 chars)
 */
export async function resolveCalleeDefinitionAsync(params: {
  callee: CalleeTarget;
  callerFilePath: string;
  feature: ProjectFeature;
  subgraphNodes: GraphNode[];
  sourceFiles: Map<string, string>;
  sourceFileHandles?: Map<string, File>;
  indexedFilePaths?: string[];
  maxLines?: number;
}): Promise<ExtractedFunctionBody | null> {
  const {
    callee,
    callerFilePath,
    feature,
    subgraphNodes,
    sourceFiles,
    sourceFileHandles,
    indexedFilePaths = [],
    maxLines = 180,
  } = params;

  const clean = cleanSymbolName(callee.name);
  if (!clean) return null;

  const candidatePaths: string[] = [];
  const seen = new Set<string>();
  const addPath = (p?: string) => {
    if (!p) return;
    const norm = normalizePath(p);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    candidatePaths.push(norm);
  };

  // 1. Exact Graphify target file
  addPath(callee.sourceFile);
  // 2. Caller file
  addPath(callerFilePath);
  // 3. Same directory/package (cap at 24 siblings so huge dirs stay fast)
  const callerDir = getDirname(callerFilePath);
  if (callerDir) {
    let dirCount = 0;
    const allKnown = [
      ...Array.from(sourceFiles.keys()),
      ...(sourceFileHandles ? Array.from(sourceFileHandles.keys()) : []),
      ...indexedFilePaths,
    ];
    for (const p of allKnown) {
      if (getDirname(p) === callerDir) {
        addPath(p);
        dirCount++;
        if (dirCount >= 24) break;
      }
    }
  }
  // 4. Feature & subgraph files
  addPath(feature.entryFile);
  for (const f of feature.involvedFiles) addPath(f);
  for (const n of subgraphNodes) addPath(n.source_file);

  // 5. Fallback to already-loaded files for distinctive names
  if (clean.length >= 4 && !GENERIC_SHORT_METHODS.has(clean.toLowerCase())) {
    for (const p of sourceFiles.keys()) addPath(p);
  }

  for (const path of candidatePaths) {
    const resolved = await readCandidateText(path, sourceFiles, sourceFileHandles);
    if (!resolved) continue;
    const body = findFunctionDefinitionInText(resolved.content, clean, resolved.path, maxLines);
    if (body) return body;
  }

  return null;
}
