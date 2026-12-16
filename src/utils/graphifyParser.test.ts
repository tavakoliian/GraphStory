import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildProjectDigestForAI,
  extractFeatureSubgraph,
  parseGraphifyFiles,
} from './graphifyParser';

const SAMPLE_HTML = `
<script>
const RAW_NODES = [
  { "id": "src_main", "label": "main", "source_file": "src/main.ts", "degree": 5 },
  { "id": "src_auth", "label": "loginHandler", "source_file": "src/auth.ts", "degree": 4 },
  { "id": "nm_express", "label": "Router", "source_file": "node_modules/express/lib/router/index.js", "degree": 50 },
  { "id": "nm_win", "label": "Helper", "source_file": "apps\\\\web\\\\node_modules\\\\pkg\\\\index.js", "degree": 20 }
];
const RAW_EDGES = [
  { "from": "src_main", "to": "src_auth", "label": "calls" },
  { "from": "src_auth", "to": "nm_express", "label": "imports" },
  { "from": "nm_express", "to": "nm_win", "label": "calls" }
];
const LEGEND = [];
</script>
`;

const SAMPLE_MD = `# Graph Report - demo-app (2026-12-16)
## Summary
- Core TypeScript service.

## God Nodes
1. \`node_modules/express/lib/router/index.js\` - 50 edges
2. \`src/main.ts\` - 5 edges

## Surprising Connections
- \`node_modules/express/lib/router/index.js\` -> \`src/auth.ts\`
- \`src/main.ts\` -> \`src/auth.ts\`

## Communities
### Community 0 - "App"
Cohesion: 0.9
Nodes (2): src/main.ts, node_modules/express/lib/router/index.js
`;

test('parseGraphifyFiles drops node_modules nodes and dangling edges', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  assert.deepEqual(
    parsed.nodes.map((n) => n.id),
    ['src_main', 'src_auth']
  );
  assert.deepEqual(parsed.edges, [{ from: 'src_main', to: 'src_auth', label: 'calls' }]);
});

test('buildProjectDigestForAI excludes node_modules from indexed paths and report summaries', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  const digest = buildProjectDigestForAI(parsed, [
    'src/main.ts',
    'src/auth.ts',
    'node_modules/express/index.js',
    'packages/ui/node_modules/react/index.js',
  ]);

  assert.equal(digest.totalSourceFilesIndexed, 2);
  assert.deepEqual(digest.sampleIndexedPaths, ['src/main.ts', 'src/auth.ts']);
  assert.deepEqual(
    digest.rankedFiles.map((f) => f.file),
    ['src/main.ts', 'src/auth.ts']
  );
  assert.deepEqual(digest.godNodes, [{ label: 'src/main.ts', edges: 5 }]);
  assert.deepEqual(digest.surprisingConnections, ['`src/main.ts` -> `src/auth.ts`']);
  assert.deepEqual(digest.communities[0].sampleNodes, ['src/main.ts']);
});

test('extractFeatureSubgraph never includes node_modules nodes even if referenced by feature', () => {
  const parsed = parseGraphifyFiles(SAMPLE_HTML, SAMPLE_MD);
  const sub = extractFeatureSubgraph(parsed, {
    id: 'auth',
    title: 'ورود کاربر',
    summary: 'بررسی نشست',
    category: 'احراز هویت',
    entryNodeId: 'src_main',
    entryFile: 'src/main.ts',
    involvedNodeIds: ['src_main', 'nm_express'],
    involvedFiles: ['src/auth.ts', 'node_modules/express/lib/router/index.js'],
    outcomeSummary: 'موفق',
  });

  assert.deepEqual(
    sub.nodes.map((n) => n.id),
    ['src_main', 'src_auth']
  );
  assert.deepEqual(sub.edges, [{ from: 'src_main', to: 'src_auth', label: 'calls' }]);
});
