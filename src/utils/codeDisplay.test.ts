import test from 'node:test';
import assert from 'node:assert/strict';
import type { WalkthroughStep } from '../types/graphify';
import { resolveStepCodeDisplay } from './codeDisplay';

function makeStep(overrides: Partial<WalkthroughStep>): WalkthroughStep {
  return {
    stepIndex: 1,
    phase: 'entry',
    title: 'شروع برنامه',
    nodeId: 'n1',
    filePath: 'cmd/main.go',
    symbolName: 'main',
    startLine: 19,
    endLine: 23,
    codeSnippet: 'func main() { path := flag.String("config", "config.yaml", "path"); flag.Parse(); }',
    lineExplanations: [
      { lineNumber: 20, codeLine: '  path := flag.String("config", "config.yaml", "path")', explanation: 'پرچم را تعریف می‌کند.' },
      { lineNumber: 21, codeLine: '  flag.Parse()', explanation: 'ورودی را می‌خواند.' },
    ],
    narration: 'توضیح',
    ...overrides,
  };
}

test('resolveStepCodeDisplay prefers exact multi-line slices from real sourceFiles', () => {
  const realGo = Array.from({ length: 30 }, (_, i) => {
    const ln = i + 1;
    if (ln === 19) return 'func main() {';
    if (ln === 20) return '\tpath := flag.String("config", "config.yaml", "path")';
    if (ln === 21) return '\tflag.Parse()';
    if (ln === 22) return '\tcfg := loadConfig(*path)';
    if (ln === 23) return '\t_ = cfg';
    return `// line ${ln}`;
  }).join('\n');

  const sourceFiles = new Map([['cmd/main.go', realGo]]);
  const resolved = resolveStepCodeDisplay(makeStep({}), sourceFiles);

  assert.equal(resolved.usedRealFile, true);
  assert.equal(resolved.startLine, 19);
  assert.equal(resolved.endLine, 23);
  assert.equal(resolved.lines.length, 5);
  assert.equal(resolved.lines[0], 'func main() {');
  assert.equal(resolved.lines[1], '\tpath := flag.String("config", "config.yaml", "path")');
  assert.equal(resolved.lines[2], '\tflag.Parse()');
});

test('resolveStepCodeDisplay expands flattened single-line snippets when real file is absent', () => {
  const resolved = resolveStepCodeDisplay(makeStep({}));
  assert.equal(resolved.usedRealFile, false);
  assert.ok(resolved.lines.length >= 3, `Expected multi-line expansion, got ${resolved.lines.length}`);
  assert.equal(resolved.startLine, 19);
  assert.match(resolved.lines[1], /flag\.String/);
  assert.match(resolved.lines[2], /flag\.Parse/);
});

test('resolveStepCodeDisplay unescapes literal \\n sequences cleanly', () => {
  const resolved = resolveStepCodeDisplay(
    makeStep({
      startLine: 1,
      endLine: 3,
      codeSnippet: 'const a = 1;\\nconst b = 2;\\nreturn a + b;',
      lineExplanations: [],
    })
  );
  assert.equal(resolved.lines.length, 3);
  assert.equal(resolved.lines[0], 'const a = 1;');
  assert.equal(resolved.lines[1], 'const b = 2;');
  assert.equal(resolved.lines[2], 'return a + b;');
});
