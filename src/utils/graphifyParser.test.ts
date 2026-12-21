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

test('buildProjectDigestForAI deprioritizes test/generated noise files and caps oversized report sections', () => {
  const nodes = [
    { id: 'route_login', label: 'login', source_file: 'src/routes/auth.ts', community: 0, degree: 6 },
    { id: 'util_page', label: 'paginate', source_file: 'src/utils/pagination.ts', community: 0, degree: 4 },
    { id: 'test_auth', label: 'testLogin', source_file: 'src/routes/__tests__/auth.test.ts', community: 0, degree: 80 },
    { id: 'gen_types', label: 'Generated', source_file: 'src/api/schema.generated.ts', community: 0, degree: 90 },
  ];
  const hugeReport = {
    projectName: 'big-app',
    date: '2026-12-21',
    summaryLines: Array.from({ length: 20 }, (_, i) => `Summary line ${i}`),
    godNodes: [],
    communities: Array.from({ length: 30 }, (_, i) => ({
      cid: i,
      title: `Comm ${i}`,
      nodeCount: 50,
      sampleNodes: Array.from({ length: 25 }, (__, j) => `sym_${i}_${j}`),
    })),
    surprisingConnections: [],
    rawMarkdown: '',
  };

  const digest = buildProjectDigestForAI(
    { nodes, edges: [], legend: [], report: hugeReport },
    ['src/routes/auth.ts', 'src/utils/pagination.ts', 'src/routes/__tests__/auth.test.ts'],
    'low'
  );

  // Real route must outrank pagination (no false 'page' substring boost) AND outrank high-degree test/generated files
  assert.equal(digest.rankedFiles[0].file, 'src/routes/auth.ts');
  assert.equal(digest.rankedFiles[1].file, 'src/utils/pagination.ts');
  assert.ok(digest.summaryLines.length <= 6);
  assert.ok(digest.communities.length <= 12);
  assert.ok(digest.communities.every((c) => c.sampleNodes.length <= 6));
  assert.ok(JSON.stringify(digest).length <= 16_000);
});
