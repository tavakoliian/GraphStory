import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanSymbolName,
  extractCalleesFromStep,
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
