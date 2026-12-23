import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSymbolName,
  extractCalleesFromStep,
  extractLineCalleesMap,
  findFunctionDefinitionInText,
  resolveCalleeDefinitionAsync,
} from './functionLookup';

test('cleanSymbolName strips parentheses, Go pointer receivers, and package paths', () => {
  assert.equal(cleanSymbolName('create()'), 'create');
  assert.equal(cleanSymbolName('(*composeService).create'), 'create');
  assert.equal(cleanSymbolName('(s *Service) RegisterScheduleJobs(ctx)'), 'RegisterScheduleJobs');
  assert.equal(cleanSymbolName('pkg/compose.ensureNetwork'), 'ensureNetwork');
  assert.equal(cleanSymbolName('this.handleSubmit()'), 'handleSubmit');
  assert.equal(cleanSymbolName(''), '');
});

test('findFunctionDefinitionInText extracts balanced Go function body with receivers and skips braces in strings/comments', () => {
  const goSource = `package compose

import "context"

// create builds containers for the project.
func (s *composeService) create(ctx context.Context, project *types.Project) error {
	label := "brace { inside string }"
	// comment with } brace
	if project == nil {
		return ErrMissingProject
	}
	return s.ensureNetworks(ctx, project)
}

func other() {}
`;
  const body = findFunctionDefinitionInText(goSource, 'create', 'pkg/compose/create.go');
  assert.ok(body);
  assert.equal(body.symbolName, 'create');
  assert.equal(body.startLine, 5);
  assert.equal(body.endLine, 13);
  assert.equal(body.truncated, false);
  assert.match(body.codeWithLineNumbers, /12: \treturn s\.ensureNetworks\(ctx, project\)/);
  assert.doesNotMatch(body.codeWithLineNumbers, /func other/);
});

test('findFunctionDefinitionInText extracts Python indented function body accurately', () => {
  const pySource = `class Scheduler:
    def register_schedule_jobs(self, jobs):
        """Register recurring jobs."""
        for job in jobs:
            self.enqueue(job)
        return len(jobs)

    def stop(self):
        pass
`;
  const body = findFunctionDefinitionInText(pySource, 'register_schedule_jobs', 'scheduler.py');
  assert.ok(body);
  assert.equal(body.startLine, 2);
  assert.equal(body.endLine, 6);
  assert.doesNotMatch(body.codeWithLineNumbers, /def stop/);
});

test('findFunctionDefinitionInText extracts TypeScript async arrow function', () => {
  const tsSource = `export const createOrder = async (input: OrderInput) => {
  const valid = validateOrder(input);
  if (!valid) {
    throw new Error("bad");
  }
  return saveOrder(valid);
};
export const other = () => 1;
`;
  const body = findFunctionDefinitionInText(tsSource, 'createOrder', 'src/orders.ts');
  assert.ok(body);
  assert.equal(body.startLine, 1);
  assert.equal(body.endLine, 7);
  assert.doesNotMatch(body.codeWithLineNumbers, /other/);
});

test('extractCalleesFromStep prioritizes Graphify edges and ignores stdlib noise', () => {
  const callees = extractCalleesFromStep({
    step: {
      stepIndex: 1,
      phase: 'entry',
      title: 'شروع',
      nodeId: 'n1',
      filePath: 'pkg/compose/up.go',
      symbolName: 'Up',
      startLine: 10,
      endLine: 15,
      codeSnippet: `func Up(ctx context.Context) error {
  fmt.Println("hi")
  if err := s.create(ctx, project); err != nil {
    return err
  }
  return registerScheduleJobs(ctx)
}`,
      lineExplanations: [],
      narration: 'test',
    },
    subgraphNodes: [
      { id: 'n1', label: 'Up()', source_file: 'pkg/compose/up.go', community: 0 },
      { id: 'n2', label: '(*composeService).create', source_file: 'pkg/compose/create.go', community: 0 },
    ],
    subgraphEdges: [{ from: 'n1', to: 'n2', label: 'calls' }],
    stackKeys: new Set(['pkg/compose/create.go::create']),
  });

  assert.equal(callees[0].name, 'create');
  assert.equal(callees[0].source, 'graph');
  assert.equal(callees[0].sourceFile, 'pkg/compose/create.go');
  assert.equal(callees[0].alreadyOnStack, true);
  assert.ok(callees.some((c) => c.name === 'registerScheduleJobs'));
  assert.ok(!callees.some((c) => c.name.toLowerCase() === 'println'));
});

test('resolveCalleeDefinitionAsync finds sibling Go package file definitions lazily', async () => {
  const sourceFiles = new Map<string, string>([
    ['pkg/compose/up.go', 'package compose\nfunc Up() { registerScheduleJobs() }\n'],
    [
      'pkg/compose/scheduler.go',
      'package compose\nfunc registerScheduleJobs() {\n  startTicker()\n}\n',
    ],
  ]);

  const body = await resolveCalleeDefinitionAsync({
    callee: {
      id: 'code:1:registerScheduleJobs',
      name: 'registerScheduleJobs',
      displayName: 'registerScheduleJobs()',
      source: 'code',
    },
    callerFilePath: 'pkg/compose/up.go',
    feature: {
      id: 'f1',
      title: 'up',
      summary: 'up',
      category: 'core',
      entryNodeId: 'n1',
      entryFile: 'pkg/compose/up.go',
      involvedNodeIds: ['n1'],
      involvedFiles: ['pkg/compose/up.go'],
      outcomeSummary: 'done',
    },
    subgraphNodes: [{ id: 'n1', label: 'Up()', source_file: 'pkg/compose/up.go', community: 0 }],
    sourceFiles,
  });

  assert.ok(body);
  assert.equal(body.filePath, 'pkg/compose/scheduler.go');
  assert.equal(body.startLine, 2);
  assert.match(body.codeWithLineNumbers, /startTicker/);
});

test('extractLineCalleesMap maps exact displayed line numbers, enriches graph targets, and captures multiple calls per line', () => {
  const displayedLines = [
    '// Execute coordinates startup.',
    'func (s *composeService) Execute(ctx context.Context) error {',
    '  fmt.Println("starting create()")',
    '  if err := s.create(ctx, buildPlan(ctx)); err != nil {',
    '    return err',
    '  }',
    '  return registerJobs(ctx)',
    '}',
  ];

  const lineMap = extractLineCalleesMap({
    step: {
      stepIndex: 0,
      phase: 'entry',
      nodeId: 'n1',
      title: 'Execute',
      symbolName: '(*composeService).Execute',
      filePath: 'pkg/compose/executor.go',
      startLine: 11,
      endLine: 18,
      codeSnippet: displayedLines.join('\n'),
      lineExplanations: [],
      narration: 'test',
    },
    subgraphNodes: [
      { id: 'n1', label: '(*composeService).Execute', source_file: 'pkg/compose/executor.go', community: 0 },
      { id: 'n2', label: '(*composeService).create', source_file: 'pkg/compose/create.go', community: 0 },
    ],
    subgraphEdges: [{ from: 'n1', to: 'n2', label: 'calls' }],
    displayedLines,
    displayStartLine: 10,
    stackKeys: new Set(['pkg/compose/create.go::create']),
  });

  // Comment, declaration, and fmt.Println/string-literal lines must not produce callees
  assert.equal(lineMap.has(10), false);
  assert.equal(lineMap.has(11), false);
  assert.equal(lineMap.has(12), false);

  // Line 13 has both s.create(...) and buildPlan(...)
  const line13 = lineMap.get(13);
  assert.ok(line13);
  assert.equal(line13.length, 2);
  assert.equal(line13[0].name, 'create');
  assert.equal(line13[0].source, 'graph');
  assert.equal(line13[0].sourceFile, 'pkg/compose/create.go');
  assert.equal(line13[0].alreadyOnStack, true);
  assert.equal(line13[0].callLine, 13);
  assert.equal(line13[1].name, 'buildPlan');
  assert.equal(line13[1].source, 'code');
  assert.equal(line13[1].callLine, 13);

  // Line 16 has registerJobs(...)
  const line16 = lineMap.get(16);
  assert.ok(line16);
  assert.equal(line16.length, 1);
  assert.equal(line16[0].name, 'registerJobs');
  assert.equal(line16[0].callLine, 16);
});
